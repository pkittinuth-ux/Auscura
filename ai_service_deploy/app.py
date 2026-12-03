"""
AI Service - FastAPI Server
Exposes:
  - GET  /health
  - POST /analyze
  - POST /export-session  (creates final filtered WAV + Auscura PDF + shareable URLs)
  - GET  /session/{session_id}
  - GET  /downloads/reference/Auscura_Normal_Reference_Filtered.wav
  - GET  /downloads/{session_id}/{filename}
"""
from contextlib import asynccontextmanager
from datetime import datetime
import json
import os
import re
import shutil
import socket
import tempfile
from typing import List
import uuid

from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool
import numpy as np
import soundfile as sf
import uvicorn

from inference import predict_lung_sound
from model import load_model_file
from preprocessing import bandpass_filter, load_and_normalize
from report_generator import generate_auscura_pdf

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
DOWNLOADS_DIR = os.path.join(SCRIPT_DIR, "downloads")
ASSETS_DIR = os.path.join(SCRIPT_DIR, "assets")
REFERENCE_WAV_NAME = "Auscura_Normal_Reference_Filtered.wav"
REFERENCE_WAV_PATH = os.path.join(ASSETS_DIR, REFERENCE_WAV_NAME)


def _ensure_reference_wav() -> str:
    """Ensure the filtered normal lung sound reference WAV exists."""
    if os.path.exists(REFERENCE_WAV_PATH):
        return REFERENCE_WAV_PATH
    fallback_raw = os.path.abspath(
        os.path.join(SCRIPT_DIR, "..", "project", "Web", "public", "audio", "vesicular breath.wav")
    )
    if not os.path.exists(fallback_raw):
        raise FileNotFoundError("Reference normal lung audio file not found.")
    os.makedirs(ASSETS_DIR, exist_ok=True)
    _filter_files_to_wav([fallback_raw], REFERENCE_WAV_PATH)
    return REFERENCE_WAV_PATH


def _filter_files_to_wav(input_paths: List[str], output_wav_path: str, sr: int = 16000) -> str:
    """Load audio files, apply Auscura bandpass filter (500-2000 Hz), normalize, and write final WAV."""
    filtered_chunks = []
    for path in input_paths:
        y = load_and_normalize(path, sr=sr)
        y_filt = bandpass_filter(y, lowcut=500, highcut=2000, sr=sr, order=5)
        filtered_chunks.append(y_filt)

    if not filtered_chunks:
        raise ValueError("No valid audio chunks to filter.")

    combined = np.concatenate(filtered_chunks) if len(filtered_chunks) > 1 else filtered_chunks[0]
    peak = float(np.max(np.abs(combined)))
    if peak > 0:
        combined = combined / peak * 0.95

    pcm16 = (np.clip(combined, -1.0, 1.0) * 32767.0).astype(np.int16)
    os.makedirs(os.path.dirname(os.path.abspath(output_wav_path)), exist_ok=True)
    sf.write(output_wav_path, pcm16, sr, subtype="PCM_16")
    return output_wav_path


def _detect_lan_ip() -> str:
    """Return active LAN IPv4 address if available so QR codes work from phones on the same Wi-Fi."""
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        sock.close()
        if ip and not ip.startswith("127.") and not ip.startswith("169.254."):
            return ip
    except Exception:
        pass
    return ""


def _resolve_share_base_url(request: Request) -> str:
    base = str(request.base_url).rstrip("/")
    hostname = request.url.hostname or ""
    if hostname in ("localhost", "127.0.0.1", "0.0.0.0"):
        lan_ip = _detect_lan_ip()
        if lan_ip:
            port = request.url.port or 8000
            return f"{request.url.scheme}://{lan_ip}:{port}"
    return base


def _safe_remove(path: str) -> None:
    """Delete a temp file without failing the request (Windows may still hold a lock after a decode error)."""
    try:
        if os.path.exists(path):
            os.remove(path)
    except OSError as exc:
        print(f"[Cleanup Warning] Could not remove {path}: {exc}")


def _validate_token(value: str, pattern: str = r"^[A-Za-z0-9._-]+$") -> None:
    if not re.match(pattern, value) or ".." in value:
        raise HTTPException(status_code=400, detail="Invalid identifier.")


@asynccontextmanager
async def lifespan(app: FastAPI):
    os.makedirs(DOWNLOADS_DIR, exist_ok=True)
    load_model_file()
    try:
        _ensure_reference_wav()
    except Exception as exc:
        print(f"[Startup Warning] Reference WAV not ready: {exc}")
    yield


app = FastAPI(
    title="Auscura AI Service",
    description="Lung sound classification API",
    version="1.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/")
@app.get("/health")
def health_check():
    return {"status": "ok", "service": "Auscura AI Service", "lan_ip": _detect_lan_ip() or None}


@app.post("/analyze")
async def analyze_audio(file: UploadFile = File(...)):
    """Accepts a WAV audio file, runs lung sound inference, and returns the prediction result as JSON."""
    if not file.filename or not file.filename.lower().endswith(".wav"):
        raise HTTPException(status_code=400, detail="Only WAV files are supported.")

    with tempfile.NamedTemporaryFile(delete=False, suffix=".wav") as tmp:
        tmp_path = tmp.name
        content = await file.read()
        tmp.write(content)

    try:
        result = predict_lung_sound(tmp_path)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Inference error: {str(e)}")
    finally:
        _safe_remove(tmp_path)

    if "error" in result:
        raise HTTPException(status_code=422, detail=result["error"])

    return result


@app.post("/export-session")
async def export_session(
    request: Request,
    metadata: str = Form(...),
    files: List[UploadFile] = File(...),
):
    """
    Create final downloadable artifacts for a completed analysis session:
      1. Final filtered analyzed WAV (bandpass 500-2000 Hz, normalized, NOT raw)
      2. Auscura-format A4 PDF report
      3. Filtered normal lung sound reference WAV
    """
    try:
        meta = json.loads(metadata)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=400, detail=f"Invalid metadata JSON: {exc}")
    if not isinstance(meta, dict):
        raise HTTPException(status_code=400, detail="Metadata must be a JSON object.")

    if not files:
        raise HTTPException(status_code=400, detail="At least one audio file is required.")

    now = datetime.now()
    session_id = f"ASC-{now.strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:4].upper()}"
    session_dir = os.path.join(DOWNLOADS_DIR, session_id)
    os.makedirs(session_dir, exist_ok=True)

    temp_inputs: List[str] = []
    try:
        for upload in files:
            with tempfile.NamedTemporaryFile(delete=False, suffix=".wav") as tmp:
                tmp.write(await upload.read())
                temp_inputs.append(tmp.name)

        analyzed_filename = f"Auscura_Analyzed_Filtered_{session_id}.wav"
        analyzed_path = os.path.join(session_dir, analyzed_filename)
        # CPU-heavy work runs in a worker thread so other requests are not blocked.
        try:
            await run_in_threadpool(_filter_files_to_wav, temp_inputs, analyzed_path)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Could not read the uploaded audio: {exc}")

        pdf_filename = f"Auscura_Report_{session_id}.pdf"
        pdf_path = os.path.join(session_dir, pdf_filename)
        created_at = meta.get("created_at") or now.strftime("%Y-%m-%d %H:%M:%S")

        await run_in_threadpool(
            generate_auscura_pdf,
            output_path=pdf_path,
            session_id=session_id,
            patient=meta.get("patient") or {},
            overall=meta.get("overall") or {},
            steps=meta.get("steps") or [],
            created_at=created_at,
        )

        _ensure_reference_wav()
    except HTTPException:
        shutil.rmtree(session_dir, ignore_errors=True)
        raise
    except Exception as exc:
        shutil.rmtree(session_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"Failed to generate export bundle: {exc}")
    finally:
        for tmp_path in temp_inputs:
            _safe_remove(tmp_path)

    file_paths = {
        "analyzed_audio": f"/downloads/{session_id}/{analyzed_filename}",
        "report_pdf": f"/downloads/{session_id}/{pdf_filename}",
        "reference_normal": f"/downloads/reference/{REFERENCE_WAV_NAME}",
    }

    session_record = {
        "session_id": session_id,
        "created_at": created_at,
        "patient": meta.get("patient") or {},
        "overall": meta.get("overall") or {},
        "steps": meta.get("steps") or [],
        "files": file_paths,
    }
    with open(os.path.join(session_dir, "session.json"), "w", encoding="utf-8") as fp:
        json.dump(session_record, fp, ensure_ascii=False, indent=2)

    return {
        **session_record,
        "share_base_url": _resolve_share_base_url(request),
    }


@app.get("/session/{session_id}")
def get_session(session_id: str, request: Request):
    _validate_token(session_id)
    session_file = os.path.join(DOWNLOADS_DIR, session_id, "session.json")
    if not os.path.exists(session_file):
        raise HTTPException(status_code=404, detail="Session not found.")
    with open(session_file, "r", encoding="utf-8") as fp:
        record = json.load(fp)
    return {
        **record,
        "share_base_url": _resolve_share_base_url(request),
    }


@app.get("/downloads/reference/Auscura_Normal_Reference_Filtered.wav")
def download_reference_normal(download: int = Query(0)):
    ref_path = _ensure_reference_wav()
    headers = (
        {"Content-Disposition": f'attachment; filename="{REFERENCE_WAV_NAME}"'}
        if download
        else {}
    )
    return FileResponse(ref_path, media_type="audio/wav", headers=headers)


@app.get("/downloads/{session_id}/{filename}")
def download_session_file(session_id: str, filename: str, download: int = Query(0)):
    _validate_token(session_id)
    _validate_token(filename)
    file_path = os.path.join(DOWNLOADS_DIR, session_id, filename)
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="File not found.")

    if filename.lower().endswith(".pdf"):
        media_type = "application/pdf"
    elif filename.lower().endswith(".wav"):
        media_type = "audio/wav"
    else:
        raise HTTPException(status_code=400, detail="Unsupported file type.")

    headers = (
        {"Content-Disposition": f'attachment; filename="{filename}"'}
        if download
        else {}
    )
    return FileResponse(file_path, media_type=media_type, headers=headers)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8000))
    reload_mode = os.environ.get("RELOAD", "false").lower() == "true"
    uvicorn.run("app:app", host="0.0.0.0", port=port, reload=reload_mode)
