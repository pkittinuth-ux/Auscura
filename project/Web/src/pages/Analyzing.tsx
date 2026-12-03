import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import Layout from "@/components/Layout";
import { Search, Loader2, CheckCircle, XCircle, AlertTriangle, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  analyzeWav,
  exportDownloadSession,
  getAiServiceUrl,
  loadPatientInfo,
  saveLastResultRoute,
  saveResults,
  setAiServiceUrl,
  type StepResult,
} from "@/lib/aiService";

const STEP_LABELS = ["อก ขวา บน", "อก ซ้าย บน", "อก ขวา ล่าง", "อก ซ้าย ล่าง"];

const SEGMENT_SEC = 5;       // seconds per position
const TRANSITION_SEC = 2;    // gap between positions
const TOTAL_POSITIONS = 4;

/**
 * Split a WAV Blob into multiple time-sliced WAV Blobs.
 * Each segment: {startSec, durationSec}
 */
async function splitWavIntoSegments(
  blob: Blob,
  segments: { startSec: number; durationSec: number }[]
): Promise<Blob[]> {
  const buffer = await blob.arrayBuffer();
  const view = new DataView(buffer);

  // Parse WAV header fields
  const channels = view.getUint16(22, true);
  const sampleRate = view.getUint32(24, true);
  const bitsPerSample = view.getUint16(34, true);
  const bytesPerSample = bitsPerSample / 8;
  const bytesPerFrame = channels * bytesPerSample;

  // Find "data" chunk offset (handles non-standard headers)
  let dataOffset = 12;
  let dataSize = buffer.byteLength - 44;
  while (dataOffset < buffer.byteLength - 8) {
    const id = String.fromCharCode(
      view.getUint8(dataOffset),
      view.getUint8(dataOffset + 1),
      view.getUint8(dataOffset + 2),
      view.getUint8(dataOffset + 3)
    );
    const chunkSize = view.getUint32(dataOffset + 4, true);
    if (id === "data") {
      dataSize = chunkSize;
      dataOffset += 8;
      break;
    }
    dataOffset += 8 + chunkSize;
  }

  const writeWavHeader = (out: DataView, dataBytes: number) => {
    const write = (o: number, s: string) => {
      for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i));
    };
    write(0, "RIFF");
    out.setUint32(4, 36 + dataBytes, true);
    write(8, "WAVE");
    write(12, "fmt ");
    out.setUint32(16, 16, true);
    out.setUint16(20, 1, true); // PCM
    out.setUint16(22, channels, true);
    out.setUint32(24, sampleRate, true);
    out.setUint32(28, sampleRate * bytesPerFrame, true);
    out.setUint16(32, bytesPerFrame, true);
    out.setUint16(34, bitsPerSample, true);
    write(36, "data");
    out.setUint32(40, dataBytes, true);
  };

  return segments.map(({ startSec, durationSec }) => {
    const startByte = Math.min(
      Math.floor(startSec * sampleRate) * bytesPerFrame,
      dataSize
    );
    const wantBytes = Math.floor(durationSec * sampleRate) * bytesPerFrame;
    const actualBytes = Math.min(wantBytes, dataSize - startByte);

    const header = new ArrayBuffer(44);
    writeWavHeader(new DataView(header), actualBytes);

    const pcm = new Uint8Array(buffer, dataOffset + startByte, actualBytes);
    return new Blob([header, pcm], { type: "audio/wav" });
  });
}

// ── Error state component ──────────────────────────────────────────────────
const ErrorState = ({ message, onRetry }: { message: string; onRetry: () => void }) => {
  const [aiUrlInput, setAiUrlInput] = useState(() => getAiServiceUrl());

  const handleSaveAndRetry = () => {
    setAiServiceUrl(aiUrlInput);
    onRetry();
  };

  return (
    <div className="flex flex-col items-center justify-center py-16 animate-fade-up">
      <div className="w-24 h-24 rounded-full bg-destructive/10 flex items-center justify-center mb-6">
        <AlertTriangle className="w-12 h-12 text-destructive" />
      </div>
      <h1 className="text-3xl font-bold mb-3 text-foreground">วิเคราะห์ไม่สำเร็จ</h1>
      <p className="text-muted-foreground text-center max-w-md mb-2">
        ไม่สามารถเชื่อมต่อ AI Service ได้
      </p>
      <p className="text-sm text-destructive/80 bg-destructive/10 rounded-xl px-4 py-2 mb-6 max-w-md text-center font-mono">
        {message}
      </p>

      <div className="w-full max-w-md bg-card rounded-2xl border border-border p-4 mb-6 space-y-2">
        <label className="block text-xs font-medium text-muted-foreground">
          URL ของ AI Service (เช่น https://xxx.onrender.com หรือ https://xxx.trycloudflare.com)
        </label>
        <div className="flex gap-2">
          <input
            type="url"
            value={aiUrlInput}
            onChange={(e) => setAiUrlInput(e.target.value)}
            placeholder="https://your-ai-service.onrender.com"
            className="flex-1 px-3 py-2 text-sm rounded-lg border border-input bg-background text-foreground font-mono"
          />
          <Button onClick={handleSaveAndRetry} size="sm">
            บันทึกและลองใหม่
          </Button>
        </div>
      </div>

      <div className="flex gap-3">
        <Button variant="outline" onClick={onRetry} className="gap-2">
          <RotateCcw className="w-4 h-4" /> ลองใหม่
        </Button>
        <Button variant="ghost" onClick={() => window.history.back()}>
          ย้อนกลับ
        </Button>
      </div>
      <p className="mt-6 text-xs text-muted-foreground text-center max-w-md">
        ตั้งค่า <span className="font-mono">VITE_AI_URL</span> ใน Vercel Environment Variables หรือระบุ URL ด้านบนเพื่อทดสอบได้ทันที
      </p>
    </div>
  );
};

const Analyzing = () => {
  const navigate = useNavigate();
  const [status, setStatus] = useState<string[]>([]);
  const [progressPct, setProgressPct] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    let cancelled = false;

    async function runAnalysis() {
      setStatus([]);
      setProgressPct(0);
      setErrorMsg(null);

      const SESSION_KEY = "auscura_session";
      const raw = sessionStorage.getItem(SESSION_KEY);
      let session: Record<number, { url: string; name: string }> = raw
        ? JSON.parse(raw)
        : {};

      const results: StepResult[] = [];
      let steps = Object.keys(session).map(Number).sort();

      if (steps.length === 0) {
        navigate("/result/error");
        return;
      }

      // ── Keep reference to original uploaded/combined audio before splitting ──
      const audioFilesForExport: { blob: Blob; filename: string }[] = [];
      const isCombinedMode = steps.length === 1 && session[steps[0]].name === "lung_sound.wav";
      if (isCombinedMode) {
        try {
          const combinedRes = await fetch(session[steps[0]].url);
          audioFilesForExport.push({ blob: await combinedRes.blob(), filename: session[steps[0]].name });
        } catch (err) {
          console.warn("[Export] Failed to read combined audio:", err);
        }
      }
      // ── 1-file ESP32 mode: split lung_sound.wav into 4 × 5s segments ──
      if (steps.length === 1 && session[steps[0]].name === "lung_sound.wav") {
        setStatus(["กำลังแบ่งไฟล์เสียงเป็น 4 ตำแหน่ง (5วิ ต่อตำแหน่ง)..."]);

        try {
          const { url } = session[steps[0]];

          // ── Save combined URL so Result.tsx can show 1 full-recording player ──
          sessionStorage.setItem("lung_sound_combined", url);

          const blobRes = await fetch(url);
          const combinedBlob = await blobRes.blob();

          // Build segment map: pos0=0–5s, pos1=5–10s, pos2=10–15s, pos3=15–20s
          // No transition gap — button-driven recording starts immediately each time.
          const segmentDefs = Array.from({ length: TOTAL_POSITIONS }, (_, i) => ({
            startSec: i * SEGMENT_SEC,
            durationSec: SEGMENT_SEC,
          }));

          const segmentBlobs = await splitWavIntoSegments(combinedBlob, segmentDefs);

          // Rebuild session with 4 separate object URLs
          const newSession: Record<number, { url: string; name: string }> = {};
          segmentBlobs.forEach((segBlob, i) => {
            const segUrl = URL.createObjectURL(segBlob);
            const segName = `lung_pos${i + 1}.wav`;
            newSession[i] = { url: segUrl, name: segName };
          });
          session = newSession;
          steps = [0, 1, 2, 3];

          // Persist split session so AI analysis works per-segment
          sessionStorage.setItem(SESSION_KEY, JSON.stringify(
            Object.fromEntries(
              Object.entries(newSession).map(([k, v]) => [k, { url: v.url, name: v.name }])
            )
          ));

          setStatus((s) => [...s, `✓ แบ่งไฟล์เสร็จแล้ว — ${TOTAL_POSITIONS} ตำแหน่ง`]);
          console.log("[Split] Combined WAV split into 4 segments:", segmentDefs);
        } catch (err) {
          console.error("[Split] Failed to split WAV:", err);
          setStatus((s) => [...s, "✗ แบ่งไฟล์ไม่สำเร็จ ใช้ไฟล์รวมแทน"]);
          // fall through — keep original 1-file session
        }
      }

      for (let i = 0; i < steps.length; i++) {
        if (cancelled) return;
        const step = steps[i];
        const { url, name } = session[step];

        const label = name === "lung_sound.wav"
          ? "เสียงปอด (รวมทุกตำแหน่ง)"
          : (STEP_LABELS[step] ?? `จุดที่ ${step + 1}`);

        setStatus((s) => [...s, `กำลังวิเคราะห์ ${label}...`]);

        try {
          const blobRes = await fetch(url);
          const blob = await blobRes.blob();
          if (!isCombinedMode) {
            audioFilesForExport.push({ blob, filename: name });
          }
          const file = new File([blob], name, { type: "audio/wav" });

          const prediction = await analyzeWav(file, name);
          results.push({ step, filename: name, prediction });
          setStatus((s) => [...s, `✓ ${label}`]);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`[AI Error] step ${step}: ${msg}`);

          // If it looks like a network/config failure (AI not reachable or URL missing), show error screen
          if (
            msg.includes("fetch") ||
            msg.includes("Failed to fetch") ||
            msg.includes("NetworkError") ||
            msg.includes("ERR_CONNECTION_REFUSED") ||
            msg.includes("VITE_AI_URL") ||
            msg.includes("ไม่สามารถเชื่อมต่อ") ||
            msg.includes("timed out") ||
            msg.includes("AbortError")
          ) {
            if (!cancelled) {
              setErrorMsg(msg);
            }
            return;
          }

          // If AI returned an application error (e.g., 422, 500), record it but continue
          results.push({ step, filename: name, prediction: null, error: msg });
          setStatus((s) => [...s, `✗ ${label}: ${msg}`]);
        }

        setProgressPct(Math.round(((i + 1) / steps.length) * 100));
      }

      if (cancelled) return;

      // If every step failed, show error
      const successCount = results.filter((r) => r.prediction !== null).length;
      if (successCount === 0) {
        setErrorMsg("AI วิเคราะห์ไม่สำเร็จในทุกตำแหน่ง กรุณาตรวจสอบไฟล์เสียงและ AI Service");
        return;
      }

      saveResults(results);

      // Determine overall severity from all predictions
      const ranks: Record<string, number> = { Good: 0, Warning: 1, Bad: 2 };
      let worstRank = -1;
      for (const r of results) {
        if (r.prediction) {
          const rank = ranks[r.prediction.severity] ?? 0;
          if (rank > worstRank) worstRank = rank;
        }
      }

      // Find the best label & prediction to represent the overall result (worst severity)
      let worstLabel = "A";
      let worstPrediction = results.find((r) => r.prediction !== null)?.prediction ?? null;
      for (const r of results) {
        if (r.prediction) {
          const rank = ranks[r.prediction.severity] ?? 0;
          if (rank === worstRank) {
            worstLabel = r.prediction.label;
            worstPrediction = r.prediction;
            break;
          }
        }
      }

      // Normalize label (e.g., "E+F" -> "E + F") to match Result.tsx config keys
      const route = worstRank >= 0 ? worstLabel.replace(/\+/g, " + ") : "error";
      saveLastResultRoute(route);

      // Generate final filtered WAV + Auscura PDF + Reference bundle on AI Service
      if (worstRank >= 0 && audioFilesForExport.length > 0 && worstPrediction) {
        setStatus((s) => [...s, "กำลังสร้างไฟล์ PDF และไฟล์เสียงที่ผ่านการกรองสำหรับดาวน์โหลด..."]);
        try {
          await exportDownloadSession({
            patient: loadPatientInfo(),
            overall: {
              label: route,
              type: worstPrediction.type,
              severity: worstPrediction.severity,
              result_message: worstPrediction.result_message,
              description: worstPrediction.description,
              clinical_note: worstPrediction.clinical_note,
            },
            steps: results,
            audioFiles: audioFilesForExport,
          });
          setStatus((s) => [...s, "✓ เตรียมหน้าดาวน์โหลด (QR Code / PDF / ไฟล์เสียง) เรียบร้อย"]);
        } catch (exportErr) {
          console.warn("[Export] Failed to create download bundle:", exportErr);
          setStatus((s) => [...s, "⚠ สร้างไฟล์ดาวน์โหลดไม่สำเร็จ (ผลวิเคราะห์ยังแสดงได้ตามปกติ)"]);
        }
      }

      setTimeout(() => {
        if (!cancelled) navigate(`/result/${route}`);
      }, 800);
    }

    runAnalysis();
    return () => { cancelled = true; };
  }, [navigate, retryKey]);

  if (errorMsg) {
    return (
      <Layout>
        <ErrorState message={errorMsg} onRetry={() => setRetryKey((k) => k + 1)} />
      </Layout>
    );
  }

  return (
    <Layout>
      <div className="flex flex-col items-center justify-center py-16 animate-fade-up">
        <div className="relative mb-10">
          <div className="absolute inset-0 gradient-hero blur-3xl opacity-30 rounded-full animate-pulse" />
          <div className="relative w-48 h-48 rounded-full gradient-card border border-border shadow-elegant flex items-center justify-center">
            <div className="absolute w-40 h-40 rounded-full border-4 border-primary/20 border-t-primary animate-spin-slow" />
            <div className="relative animate-spin-slow">
              <Search className="w-20 h-20 text-primary" strokeWidth={1.8} />
            </div>
          </div>
        </div>

        <h1 className="text-5xl font-bold tabular-nums bg-clip-text text-transparent bg-gradient-to-r from-primary to-yellow-800
         mb-2">
          กำลังวิเคราะห์
        </h1>
        <p className="text-lg text-muted-foreground mb-8">
          AI กำลังประมวลผลเสียงปอดของคุณ โปรดรอสักครู่...
        </p>

        <div className="flex items-center gap-2 text-sm text-muted-foreground mb-8">
          <Loader2 className="w-4 h-4 animate-spin" />
          วิเคราะห์รูปแบบเสียงด้วย Machine Learning
        </div>

        {/* Progress bar */}
        <div className="w-96 h-2 rounded-full bg-muted overflow-hidden mb-6">
          <div
            className="h-full gradient-hero transition-all duration-500"
            style={{ width: `${progressPct}%` }}
          />
        </div>
        <div className="text-xs text-muted-foreground mb-8">{progressPct}%</div>

        {/* Step log */}
        <div className="w-full max-w-md bg-card rounded-2xl border border-border/50 p-4 space-y-2">
          {status.map((line, i) => (
            <div key={i} className="flex items-start gap-2 text-sm">
              {line.startsWith("✓") ? (
                <CheckCircle className="w-4 h-4 text-success flex-shrink-0 mt-0.5" />
              ) : line.startsWith("✗") ? (
                <XCircle className="w-4 h-4 text-destructive flex-shrink-0 mt-0.5" />
              ) : (
                <Loader2 className="w-4 h-4 text-primary animate-spin flex-shrink-0 mt-0.5" />
              )}
              <span className={
                line.startsWith("✓") ? "text-success" :
                  line.startsWith("✗") ? "text-destructive" :
                    "text-muted-foreground"
              }>
                {line.replace(/^[✓✗] /, "")}
              </span>
            </div>
          ))}
          {status.length === 0 && (
            <div className="text-sm text-muted-foreground text-center py-2">กำลังเริ่มต้น...</div>
          )}
        </div>
      </div>
    </Layout>
  );
};

export default Analyzing;
