# 🫁 Auscura — System Setup & Full Flow Guide

This guide explains how to start every component of the Auscura lung sound analysis system and how data flows through the whole pipeline.

---

## System Architecture

```
┌─────────────────────────────────────────────────────────┐
│                    SAME Wi-Fi NETWORK                    │
│                                                          │
│  ┌──────────┐   WebSocket    ┌───────────────────────┐  │
│  │ ESP32-S3 │ ─────────────► │  Node Backend         │  │
│  │ (Mic)    │  PCM Audio     │  server.js  :8888     │  │
│  └──────────┘                │  + filter_audio.py    │  │
│                              └──────────┬────────────┘  │
│                                         │ HTTP GET       │
│                              ┌──────────▼────────────┐  │
│                              │  React Web App         │  │
│                              │  (Vite Dev)  :8080    │  │
│                              └──────────┬────────────┘  │
│                                         │ HTTP POST      │
│                              ┌──────────▼────────────┐  │
│                              │  Python AI Service     │  │
│                              │  (FastAPI)   :8000    │  │
│                              └───────────────────────┘  │
└─────────────────────────────────────────────────────────┘
```

---

## Prerequisites

Make sure the following are installed on the **server machine** (the laptop/PC running everything):

| Tool | Purpose | Check with |
|---|---|---|
| Node.js 18+ | Run the backend | `node --version` |
| Python 3.9+ | AI service & audio filter | `python --version` |
| pip packages | `librosa`, `soundfile`, `scipy`, `fastapi`, `uvicorn` | see below |
| Arduino IDE | Flash firmware to ESP32 | — |

### Install Python Dependencies

```bash
pip install librosa soundfile scipy fastapi uvicorn python-multipart
```

---

## Step 1 — Start the Node Backend

The Node backend bridges the ESP32 (via WebSocket) and the Web app (via HTTP).

```bash
cd project/realbackend
node server.js
```

You should see:
```
🚀 Backend Server & WebSocket running on port 8888
- Local Access:    http://localhost:8888
- External Access: http://[YOUR_IP]:8888
- WebSocket URL:   ws://[YOUR_IP]:8888
```

> **Keep this terminal open.** The backend must stay running the whole time.

**What it does:**
- Listens for WebSocket connections from the ESP32 on port `8888`
- Receives raw PCM audio data in binary chunks
- Saves it as `recording.wav`
- Runs `filter_audio.py` to bandpass-filter (50–2500 Hz) → `clean_recording.wav`
- Serves both `.wav` files over HTTP for the Web app to download

---

## Step 2 — Start the Python AI Service

The AI service receives WAV files and returns a lung sound classification.

```bash
# Navigate to wherever your AI FastAPI app is located
# (e.g. the model server directory)
uvicorn main:app --host 0.0.0.0 --port 8000
```

You should see:
```
INFO:     Uvicorn running on http://0.0.0.0:8000
INFO:     Application startup complete.
```

> **Keep this terminal open.**

**Endpoints used by the web app:**
- `GET  /health` — health check (used to verify AI is reachable)
- `POST /analyze` — accepts a `.wav` file, returns JSON prediction

---

## Step 3 — Start the Web App

```bash
cd project/Web
npm install       # only needed the first time
npm run dev
```

You should see:
```
  VITE v5.x.x  ready in xxx ms

  ➜  Local:   http://localhost:8080/
  ➜  Network: http://[YOUR_IP]:8080/
```

Open the **Network URL** (not localhost) in the browser of the device you want to use as the UI — this ensures the web app can reach the backend using the correct IP.

> The web app runs on port **8080**.

---

## Step 4 — Flash and Connect the ESP32

### Configure Wi-Fi & Server IP

Open `project/esp32s3_audio_recorder_last/esp32s3_audio_recorder_last.ino` in Arduino IDE.

Edit these lines near the top:

```cpp
const char* ssid     = "YourWiFiName";      // ← your Wi-Fi SSID
const char* password = "YourWiFiPassword";  // ← your Wi-Fi password

const char* WS_HOST = "10.96.47.96";        // ← IP of the machine running Node backend
const int   WS_PORT = 8888;
```

> To find your server machine's IP, run `ipconfig` (Windows) or `ip a` (Linux/Mac) in a terminal.

### Hardware Wiring (I2S Microphone MSM261)

| ESP32-S3 Pin | Microphone Pin |
|---|---|
| GPIO 41 | BCLK (SCK) |
| GPIO 42 | LRCLK (WS) |
| GPIO 2 | DATA (DIN) |
| GPIO 15 | L/R Select (set LOW = Left) |
| 3.3V | VDD |
| GND | GND |

### Flash & Monitor

1. Select board: **ESP32S3 Dev Module** (16MB Flash, 8MB PSRAM)
2. Upload the sketch
3. Open Serial Monitor at **115200 baud**
4. You should see:
   ```
   WiFi Connected! IP: 10.96.47.xx
   WebSocket → ws://10.96.47.96:8888/
   [WS] Connected to server
   System Ready — Waiting for WebSocket command...
   ```

---

## Full Recording Flow

```
User clicks "บันทึกจากอุปกรณ์ ESP32" in the Web App
        │
        ▼
Web App  →  GET http://[IP]:8888/start
        │
        ▼
Node Backend  →  WebSocket sends "start" to ESP32
        │
        ▼
ESP32 receives "start"
  → Starts reading I2S mic (16kHz, 16-bit Mono)
  → Streams PCM chunks via WebSocket to Node backend
        │
        ▼
Web App shows countdown (5s × 4 positions = 20s total)
  → After each 5s step, navigates to the next position
  → On the 4th (last) step:
        │
        ▼
Web App  →  GET http://[IP]:8888/stop
        │
        ▼
Node Backend  →  WebSocket sends "stop" to ESP32
        │
        ▼
ESP32 flushes remaining buffer  →  sends "end" text frame
        │
        ▼
Node Backend receives "end":
  1. Assembles all PCM chunks → recording.wav
  2. Runs: python filter_audio.py recording.wav clean_recording.wav
  3. Files are now available at http://[IP]:8888/clean_recording.wav
        │
        ▼
Web App polls GET http://[IP]:8888/clean_recording.wav (up to 15 retries × 1s)
  → Downloads the blob
  → Saves ASC_Sound_XXXX.wav  (raw download)
  → Saves ASC_CleanedSound_XXXX.wav  (cleaned download)
  → Stores blob in sessionStorage for the AI step
        │
        ▼
Web App navigates to /analyzing
  → Splits the 20s WAV into 4 × 5s segments (one per chest position)
  → Sends each segment to POST http://[IP]:8000/analyze
  → Receives JSON prediction for each position
        │
        ▼
Web App navigates to /result/[label]
  → Shows overall diagnosis + per-position breakdown
  → Audio players for each recorded segment
```

---

## Page Routes

| URL | Page | Purpose |
|---|---|---|
| `/` | Home | Start screen |
| `/recording/0` – `/recording/3` | Recording | 4 chest positions (RUL, LUL, RML, LLL) |
| `/analyzing` | Analyzing | AI analysis progress |
| `/result/:type` | Result | Diagnosis display (label A–J or combinations) |

---

## Diagnosis Labels

| Label | Type | Sound | Severity |
|---|---|---|---|
| A | Vesicular | Normal breath sounds | ✅ Good |
| B | Normal | Normal | ✅ Good |
| C | Bronchial | Atelectasis-like | ⚠️ Warning |
| D | Stridor | Airway obstruction | ❌ Bad |
| E | Wheeze | Bronchospasm | ⚠️ Warning |
| F | Rhonchi | Secretions/COPD | ⚠️ Warning |
| G | Fine Crackles | Pulmonary edema | ⚠️ Warning |
| H | Coarse Crackles | Infection | ❌ Bad |
| I | Pleural Friction Rub | Pleurisy | ❌ Bad |
| J | Squawks | Hypersensitivity | ⚠️ Warning |

Combinations (e.g. `E + F`, `D + G`) are also supported and shown in the result.

---

## Ports Summary

| Port | Service | Who connects |
|---|---|---|
| `8080` | React Web App (Vite) | Browser |
| `8888` | Node Backend + WebSocket | Web App + ESP32 |
| `8000` | Python AI Service (FastAPI) | Web App |

---

## Troubleshooting

### ESP32 won't connect to WebSocket
- Make sure the ESP32 and server machine are on the **same Wi-Fi network**
- Verify `WS_HOST` in the `.ino` file matches the server's IP (`ipconfig` on Windows)
- Check that Node backend is running and shows port 8888

### "ไม่สามารถเชื่อมต่อ Backend ได้ (port 8888)"
- The Node backend is not running, or there's a firewall blocking port 8888
- On Windows: allow Node.js through Windows Firewall, or run: `netsh advfirewall firewall add rule name="Node 8888" dir=in action=allow protocol=TCP localport=8888`

### "ไม่สามารถเชื่อมต่อ AI Service ได้ (port 8000)"
- The Python AI service is not running
- Make sure `uvicorn` is running on port 8000

### Audio file too small / retries exhausted
- The ESP32 stopped sending data early
- Check the Serial Monitor for errors
- Try re-uploading the firmware and reconnecting

### filter_audio.py fails
- Python dependencies may be missing: `pip install librosa soundfile scipy`
- The backend will fall back to serving `recording.wav` (unfiltered) if this happens

---

## File Outputs

After each successful recording session:

| File | Location | Description |
|---|---|---|
| `recording.wav` | `realbackend/` | Raw PCM from ESP32 |
| `clean_recording.wav` | `realbackend/` | Bandpass filtered (50–2500 Hz) |
| `ASC_Sound_XXXX.wav` | Browser Downloads | Raw download (numbered) |
| `ASC_CleanedSound_XXXX.wav` | Browser Downloads | Cleaned download (numbered) |

See `README_SAVE_FILES.md` for how to change the download destination.
