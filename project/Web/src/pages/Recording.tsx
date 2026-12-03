import { useEffect, useRef, useState, useCallback } from "react";
import { useNavigate, useParams } from "react-router-dom";
import Layout from "@/components/Layout";
import ChestDiagram from "@/components/ChestDiagram";
import { Mic, Upload, CheckCircle, Wifi, Loader2, Radio, ScanLine } from "lucide-react";
import { saveStepFile, clearSession, boostVolume } from "@/lib/aiService";

const positions = [
  { code: "RUL" as const, title: "ตำแหน่งที่ 1", desc: "อก ขวา บน" },
  { code: "LUL" as const, title: "ตำแหน่งที่ 2", desc: "อก ซ้าย บน" },
  { code: "RML" as const, title: "ตำแหน่งที่ 3", desc: "อก ขวา ล่าง" },
  { code: "LLL" as const, title: "ตำแหน่งที่ 4", desc: "อก ซ้าย ล่าง" },
];

const TOTAL_STEPS = 4;
const RECORD_SECONDS = 5;
const ENV_BACKEND_URL = ((import.meta.env.VITE_BACKEND_URL as string | undefined) ?? "").trim().replace(/\/+$/, "");
const BACKEND_URL = ENV_BACKEND_URL || `http://${window.location.hostname}:8888`;
const IS_HTTPS_HOSTED = window.location.protocol === "https:" && !ENV_BACKEND_URL;

// ── Remote access key ──────────────────────────────────────────────────────
// When the Node backend is reached through a public tunnel it requires a key.
// The key is NOT built into the site: the user enters it once and it is kept
// in this browser's localStorage. LAN access to the backend needs no key.
const BACKEND_KEY_STORAGE = "auscura_backend_key";

function getBackendKey(): string {
  try {
    return localStorage.getItem(BACKEND_KEY_STORAGE) ?? "";
  } catch {
    return "";
  }
}

function backendUrl(path: string): string {
  const u = new URL(BACKEND_URL + path);
  const key = getBackendKey();
  if (key) u.searchParams.set("key", key);
  return u.toString();
}

function backendWsUrl(): string {
  return backendUrl("/?client=browser").replace(/^http/, "ws");
}

/** fetch() to the backend; on 401 ask once for the access key, save it, and retry. */
async function backendFetch(path: string): Promise<Response> {
  const res = await fetch(backendUrl(path));
  if (res.status !== 401) return res;
  const entered = window.prompt(
    "Backend ต้องใช้รหัสเข้าถึง (Access key)\nดูรหัสได้ที่หน้าต่าง Node backend บนเครื่องเซิร์ฟเวอร์ (บรรทัด 🔑 Remote access key)"
  );
  if (!entered || !entered.trim()) return res;
  try {
    localStorage.setItem(BACKEND_KEY_STORAGE, entered.trim());
  } catch {
    // storage unavailable — key is used for this request only
  }
  return fetch(backendUrl(path));
}

const Recording = () => {
  const { step = "0" } = useParams();
  const idx = Math.max(0, Math.min(TOTAL_STEPS - 1, parseInt(step, 10) || 0));
  const navigate = useNavigate();
  const pos = positions[idx];

  const [count, setCount] = useState(RECORD_SECONDS);
  const [fileReady, setFileReady] = useState(false);
  const [fileName, setFileName] = useState("");
  const [mode, setMode] = useState<"idle" | "uploading" | "esp32">("idle");
  const [esp32Recording, setEsp32Recording] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [esp32Status, setEsp32Status] = useState<"idle" | "starting" | "waiting_ir" | "ready_to_start" | "recording" | "stopping" | "fetching">("idle");
  const [waitingIR, setWaitingIR] = useState(false);
  const [readyToStart, setReadyToStart] = useState(false);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stoppingRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);

  // Clear session only on the very first step
  useEffect(() => {
    if (idx === 0) clearSession();
  }, [idx]);

  // Reset when step changes
  useEffect(() => {
    // Close any lingering WebSocket from the previous step
    if (wsRef.current && wsRef.current.readyState !== WebSocket.CLOSED) {
      wsRef.current.close();
      wsRef.current = null;
    }

    setCount(RECORD_SECONDS);
    setFileReady(false);
    setFileName("");
    setMode("idle");
    setEsp32Recording(false);
    setEsp32Status("idle");
    setReadyToStart(false);
    stoppingRef.current = false;
    if (timerRef.current) clearInterval(timerRef.current);

    // If we already have a file for this step, move on
    const raw = sessionStorage.getItem("auscura_session");
    const session: Record<number, { url: string; name: string }> = raw ? JSON.parse(raw) : {};
    const isAuto = sessionStorage.getItem("esp32_auto_mode") === "true";

    if (session[idx] && !isAuto) {
      setTimeout(() => navigate("/analyzing"), 100);
    }
  }, [idx, navigate]);

  // Auto-start next step if in ESP32 auto mode
  useEffect(() => {
    const isAuto = sessionStorage.getItem("esp32_auto_mode") === "true";
    if (isAuto && !fileReady && mode === "idle") {
      if (idx === 0) {
        // Step 0: full init — open WS, wait for onopen, then send /start
        const t = setTimeout(() => handleEsp32Record(), 800);
        return () => clearTimeout(t);
      } else {
        // Steps 1–3: ESP32 is already recording (continuous stream).
        // Just open a fresh WS and wait for the next ir_detected signal.
        const t = setTimeout(() => waitForNextIR(), 800);
        return () => clearTimeout(t);
      }
    }
  }, [idx, fileReady, mode]);

  // Cleanup timer only
  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, []);

  /**
   * Poll /ready (lightweight JSON endpoint) until the backend confirms the
   * filtered WAV is fully written, then fetch clean_recording.wav.
   * Phase 1: /ready poll — up to 30 s (fast, no big download on each retry)
   * Phase 2: single file fetch once the backend says it's ready
   */
  const fetchRealAudio = async (stepIdx: number): Promise<boolean> => {
    const MAX_READY_RETRIES = 30;   // 30 × 1s = 30s window
    const RETRY_INTERVAL    = 1000;

    // ── Phase 1: wait for /ready ──────────────────────────────────────────
    console.log("[Audio] Waiting for backend to finish filtering...");
    let ready = false;
    for (let attempt = 1; attempt <= MAX_READY_RETRIES; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_INTERVAL));
      try {
        const r = await backendFetch(`/ready?t=${Date.now()}`);
        if (r.ok) {
          const json = await r.json();
          if (json.ready === true) { ready = true; break; }
        }
        console.log(`[Audio] Not ready yet (attempt ${attempt}/${MAX_READY_RETRIES})...`);
      } catch (err) {
        console.warn(`[Audio] /ready error attempt ${attempt}:`, err);
      }
    }

    if (!ready) {
      console.error("[Audio] Backend never became ready (timeout 30s).");
      return false;
    }

    // ── Phase 2: fetch the actual file ────────────────────────────────────
    try {
      console.log("[Audio] Backend ready — fetching clean_recording.wav...");
      const res = await backendFetch(`/clean_recording.wav?t=${Date.now()}`);
      if (!res.ok) {
        console.error(`[Audio] HTTP ${res.status} when fetching file.`);
        return false;
      }
      const blob = await res.blob();
      console.log(`[Audio] Got ${(blob.size / 1024).toFixed(1)} KB`);
      if (blob.size < 500) {
        console.error(`[Audio] File too small (${blob.size} B) — something went wrong.`);
        return false;
      }
      sessionStorage.removeItem("auscura_session");
      console.log("[Audio] Boosting volume to 500%...");
      const boostedBlob = await boostVolume(blob, 5.0);
      saveStepFile(stepIdx, boostedBlob, "lung_sound.wav");
      console.log("[Audio] Saved combined audio OK (500% volume).");
      setFileName("lung_sound.wav");
      return true;
    } catch (err) {
      console.error("[Audio] Fetch error:", err);
      return false;
    }
  };

  const handleStepTimeout = () => {
    if (mode === "uploading") {
      // Upload mode: skip all steps, go straight to analyzing
      navigate("/analyzing");
    } else if (idx < TOTAL_STEPS - 1) {
      // ESP32 mode: move to next step
      navigate(`/recording/${idx + 1}`);
    } else {
      // ESP32 final step: stop recording and fetch audio
      handleStopRecording();
    }
  };

  const handleStopRecording = async () => {
    if (stoppingRef.current) return;
    stoppingRef.current = true;
    setIsProcessing(true);
    setEsp32Status("stopping");

    try {
      console.log("[Stop] Sending stop command to ESP32 via backend...");
      await backendFetch("/stop");

      setEsp32Status("fetching");
      const ok = await fetchRealAudio(0);
      if (!ok) {
        setIsProcessing(false);
        stoppingRef.current = false;
        sessionStorage.removeItem("esp32_auto_mode");
        alert("ไม่ได้รับไฟล์เสียงจากอุปกรณ์ กรุณาตรวจสอบการเชื่อมต่อ ESP32 และ Backend แล้วลองใหม่");
        setMode("idle");
        setEsp32Recording(false);
        setFileReady(false);
        setEsp32Status("idle");
        return;
      }
    } catch (e) {
      console.error("[Stop] Unexpected error:", e);
      setIsProcessing(false);
      stoppingRef.current = false;
      sessionStorage.removeItem("esp32_auto_mode");
      alert("ไม่สามารถเชื่อมต่อ Backend ได้ (port 8888) กรุณาตรวจสอบและลองใหม่");
      setMode("idle");
      setEsp32Recording(false);
      setFileReady(false);
      setEsp32Status("idle");
      return;
    } finally {
      setIsProcessing(false);
    }

    sessionStorage.removeItem("esp32_auto_mode");
    navigate("/analyzing");
  };

  // Auto-advance countdown after file is ready
  useEffect(() => {
    if (!fileReady) return;
    setCount(RECORD_SECONDS);

    let currentCount = RECORD_SECONDS;
    timerRef.current = setInterval(() => {
      currentCount -= 1;
      setCount(currentCount);

      if (currentCount <= 0) {
        clearInterval(timerRef.current!);
        handleStepTimeout();
      }
    }, 1000);

    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [fileReady, idx]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".wav")) {
      alert("กรุณาเลือกไฟล์ .wav เท่านั้น");
      return;
    }
    clearSession();
    console.log("[Upload] Boosting volume to 500%...");
    const boostedFile = await boostVolume(file, 5.0);
    saveStepFile(0, boostedFile, file.name);
    setFileName(file.name);
    setMode("uploading");
    // Show 5-second countdown then navigate to analyzing
    setFileReady(true);
  };

  const handleEsp32Record = useCallback(async () => {
    setMode("esp32");
    setEsp32Recording(true);
    setEsp32Status("starting");
    setWaitingIR(false);
    setReadyToStart(false);
    sessionStorage.setItem("esp32_auto_mode", "true");

    try {
      // Make sure we can reach the backend (and have its access key) before opening the WebSocket
      const probe = await backendFetch(`/ready?t=${Date.now()}`);
      if (!probe.ok) throw new Error(`Backend HTTP ${probe.status}`);

      console.log(`[ESP32] Opening WebSocket first — step ${idx}`);

      // ── Open WebSocket BEFORE sending /start so no messages are missed ──
      const wsUrl = backendWsUrl();
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onmessage = (event) => {
        const msg = typeof event.data === "string" ? event.data.trim() : "";
        console.log("[WS Web] Message from backend:", msg);
        if (msg === "recording_started") {
          setEsp32Status("recording");
          setReadyToStart(false);
          setFileName(`ESP32 ตำแหน่ง ${idx + 1}`);
          setFileReady(true);
        }
      };

      ws.onerror = () => {
        // Fallback: if WS fails just start immediately
        console.warn("[WS Web] WebSocket failed — starting immediately");
        setEsp32Status("recording");
        setReadyToStart(false);
        setFileName(`ESP32 ตำแหน่ง ${idx + 1}`);
        setFileReady(true);
      };

      // Wait for WebSocket to be fully connected before sending /start
      await new Promise<void>((resolve) => {
        if (ws.readyState === WebSocket.OPEN) {
          resolve();
        } else {
          ws.onopen = () => resolve();
          setTimeout(resolve, 2000);
        }
      });

      // Signal backend to start session, then show the Start button
      console.log(`[ESP32] Sending /start to backend — step ${idx}`);
      const startRes = await backendFetch("/start");
      if (!startRes.ok) throw new Error(`Backend HTTP ${startRes.status}`);
      setEsp32Status("ready_to_start");
      setReadyToStart(true);

    } catch (error) {
      console.error("ESP32 signal error:", error);
      alert(`ไม่สามารถส่งสัญญาณไปที่ Backend ได้ (${BACKEND_URL})\nกรุณาตรวจสอบ Node backend และการเชื่อมต่อ Wi-Fi`);
      setMode("idle");
      setEsp32Recording(false);
      setEsp32Status("idle");
      setReadyToStart(false);
      sessionStorage.removeItem("esp32_auto_mode");
    }
  }, [idx]);

  /**
   * Steps 1-3: ESP32 is already in RECORDING state (continuous stream).
   * We just open a fresh WebSocket and wait for the next "ir_detected"
   * that the ESP32 firmware emits when the stethoscope is placed at the
   * next position (debounced — fires only when IR goes LOW after being HIGH).
   */
  const waitForNextIR = useCallback(() => {
    setMode("esp32");
    setEsp32Recording(true);
    setEsp32Status("ready_to_start");
    setReadyToStart(true);

    const wsUrl = backendWsUrl();
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onmessage = (event) => {
      const msg = typeof event.data === "string" ? event.data.trim() : "";
      console.log("[WS Web] Message from backend:", msg);
      if (msg === "recording_started") {
        setEsp32Status("recording");
        setReadyToStart(false);
        setFileName(`ESP32 ตำแหน่ง ${idx + 1}`);
        setFileReady(true);
      }
    };

    ws.onerror = () => {
      console.warn("[WS Web] WebSocket error on step", idx, "— starting immediately");
      setEsp32Status("recording");
      setReadyToStart(false);
      setFileName(`ESP32 ตำแหน่ง ${idx + 1}`);
      setFileReady(true);
    };

    console.log(`[ESP32] Ready for step ${idx} — waiting for user to press Start`);
  }, [idx]);

  const esp32StatusLabel: Record<string, string> = {
    idle: "–",
    starting: "กำลังส่งสัญญาณไปยัง ESP32...",
    waiting_ir: "พร้อมบันทึก",
    ready_to_start: "พร้อมบันทึก",
    recording: "ESP32 กำลังบันทึกเสียง...",
    stopping: "กำลังหยุดบันทึก...",
    fetching: "กำลังดึงไฟล์เสียง...",
  };

  // Handler: user presses the manual Start button for this position.
  // Mirror what ir_detected used to do: immediately start the countdown,
  // then fire /start_pos to the ESP32 in the background.
  const handleManualStart = useCallback(() => {
    setReadyToStart(false);
    setEsp32Status("recording");
    setFileName(`ESP32 ตำแหน่ง ${idx + 1}`);
    setFileReady(true);   // ← starts the countdown immediately, same as ir_detected did
    console.log(`[ESP32] User pressed Start — sending /start_pos for step ${idx}`);
    backendFetch("/start_pos").catch(err =>
      console.error("[ESP32] Failed to send start_pos:", err)
    );
  }, [idx]);

  const progress = fileReady ? ((RECORD_SECONDS - count) / RECORD_SECONDS) * 100 : 0;

  return (
    <Layout>
      <div className="text-center mb-8 animate-fade-up">
        <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-destructive/10 text-destructive text-xs font-semibold mb-4">
          <span className={`w-2 h-2 rounded-full bg-destructive ${fileReady ? "animate-pulse" : ""}`} />
          {fileReady ? "กำลังบันทึก" : "รอไฟล์เสียง"}
        </div>
        <h1 className="text-5xl font-bold mb-2">{pos.title}: {pos.desc}</h1>
        <p className="text-lg text-muted-foreground">หายใจลึกๆ 2 ครั้ง · รหัส {pos.code}</p>

        {/* Step progress dots */}
        <div className="flex items-center justify-center gap-2 mt-6">
          {positions.map((p, i) => (
            <div
              key={p.code}
              className={`h-1.5 rounded-full transition-smooth ${i < idx ? "bg-success w-12" : i === idx ? "bg-primary w-20" : "bg-border w-12"}`}
            />
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-12 items-center">
        {/* Chest diagram */}
        <div className="animate-fade-up">
          <ChestDiagram active={pos.code} size={440} showMarkers />
        </div>

        {/* Right panel */}
        <div className="flex flex-col items-center animate-fade-up" style={{ animationDelay: "0.1s" }}>

          {/* Countdown ring */}
          <div className="relative mb-8">
            <svg width="200" height="200" className="-rotate-90">
              <circle cx="100" cy="100" r="80" fill="none" stroke="hsl(var(--muted))" strokeWidth="12" />
              <circle
                cx="100" cy="100" r="80" fill="none"
                stroke="url(#grad)"
                strokeWidth="12"
                strokeLinecap="round"
                strokeDasharray={2 * Math.PI * 80}
                strokeDashoffset={(2 * Math.PI * 80) - (progress / 100) * (2 * Math.PI * 80)}
                style={{ transition: "stroke-dashoffset 1s linear" }}
              />
              <defs>
                <linearGradient id="grad" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor="hsl(188 78% 32%)" />
                  <stop offset="100%" stopColor="hsl(178 70% 45%)" />
                </linearGradient>
              </defs>
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <Mic className="w-6 h-6 text-primary mb-1" />
              <div className="text-6xl font-bold tabular-nums bg-clip-text text-transparent bg-gradient-to-r from-cyan-500 to-emerald-400">
                {isProcessing ? (
                  <Loader2 className="w-10 h-10 text-primary animate-spin" />
                ) : fileReady ? (
                  count
                ) : (
                  "–"
                )}
              </div>
              <div className="text-xs text-muted-foreground mt-1">
                {isProcessing
                  ? esp32StatusLabel[esp32Status] ?? "กำลังประมวลผล..."
                  : "วินาที"}
              </div>
            </div>
          </div>

          {/* Options */}
          {!fileReady && !readyToStart ? (
            <div className="w-full max-w-xs space-y-3">
              <p className="text-xs text-center text-muted-foreground font-medium uppercase tracking-widest mb-4">
                เลือกวิธีบันทึกเสียง
              </p>

              {/* Option 1 — ESP32 Device */}
              <button
                onClick={handleEsp32Record}
                disabled={esp32Recording}
                className={`flex items-center gap-4 w-full p-4 rounded-2xl border-2 transition-all ${esp32Recording
                  ? "border-primary bg-primary/5 cursor-wait"
                  : "border-primary/40 hover:border-primary bg-card hover:bg-primary/5 cursor-pointer"
                  }`}
              >
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 transition-colors ${esp32Recording ? "bg-primary/20" : "bg-primary/10"}`}>
                  {esp32Recording ? (
                    <Loader2 className="w-5 h-5 text-primary animate-spin" />
                  ) : (
                    <Radio className="w-5 h-5 text-primary" />
                  )}
                </div>
                <div className="text-left">
                  <p className="font-semibold text-sm text-foreground">บันทึกจากอุปกรณ์ ESP32</p>
                  <p className="text-xs text-muted-foreground">เชื่อมต่อผ่าน Wi-Fi · Port 8888</p>
                </div>
              </button>

              {/* Option 2 — Upload WAV file */}
              <label
                htmlFor={`wav-upload-${idx}`}
                className={`flex items-center gap-4 w-full p-4 rounded-2xl border-2 transition-all group ${mode === "uploading"
                  ? "border-primary bg-primary/5"
                  : "border-primary/40 hover:border-primary bg-card hover:bg-primary/5 cursor-pointer"
                  }`}
              >
                <div className="w-10 h-10 rounded-xl bg-primary/10 group-hover:bg-primary/20 flex items-center justify-center flex-shrink-0 transition-colors">
                  <Upload className="w-5 h-5 text-primary" />
                </div>
                <div className="text-left">
                  <p className="font-semibold text-sm text-foreground">อัปโหลดไฟล์เสียง WAV</p>
                  <p className="text-xs text-muted-foreground">ทดสอบด้วยไฟล์ .wav</p>
                </div>
                <input
                  id={`wav-upload-${idx}`}
                  type="file"
                  accept=".wav"
                  className="hidden"
                  onChange={handleFileChange}
                  disabled={mode === "esp32"}
                />
              </label>

              {/* Backend status hint */}
              <div className="flex items-center gap-2 p-3 rounded-xl bg-muted/30 border border-border/50 text-xs text-muted-foreground">
                <Wifi className="w-3.5 h-3.5 flex-shrink-0" />
                {IS_HTTPS_HOSTED ? (
                  <span>โหมดอัปโหลด .wav พร้อมใช้งานบนเว็บ (ESP32 ต้องเชื่อมต่อผ่าน Local Wi-Fi)</span>
                ) : (
                  <span>Backend: <span className="font-mono">{BACKEND_URL}</span></span>
                )}
              </div>
            </div>
          ) : readyToStart ? (
            /* ── Manual Start button (replaces IR wait) ── */
            <div className="w-full max-w-xs space-y-4">
              <button
                onClick={handleManualStart}
                className="flex flex-col items-center gap-3 w-full p-6 rounded-2xl border-2 border-primary bg-primary/10 hover:bg-primary/20 transition-all active:scale-95 cursor-pointer"
              >
                <div className="w-16 h-16 rounded-full bg-primary/20 flex items-center justify-center">
                  <Mic className="w-8 h-8 text-primary" />
                </div>
                <div className="text-center">
                  <p className="font-bold text-base text-foreground">กดเพื่อเริ่มบันทึก</p>
                  <p className="text-xs text-muted-foreground mt-1">ตำแหน่ง {pos.code} · วางหูฟังก่อนกด</p>
                </div>
              </button>
              <button
                className="text-xs text-muted-foreground hover:text-destructive transition-colors underline underline-offset-4 w-full text-center"
                onClick={async () => {
                  if (wsRef.current) wsRef.current.close();
                  sessionStorage.removeItem("esp32_auto_mode");
                  setMode("idle");
                  setEsp32Recording(false);
                  setEsp32Status("idle");
                  setReadyToStart(false);
                  stoppingRef.current = false;
                  try { await backendFetch("/stop"); } catch (e) { console.error(e); }
                }}
              >
                ยกเลิก
              </button>
            </div>
          ) : (
            /* File ready state */
            <div className="w-full max-w-xs space-y-3">
              <div className="flex items-center gap-3 p-4 rounded-2xl bg-success/10 border border-success/30">
                <CheckCircle className="w-6 h-6 text-success flex-shrink-0" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-success truncate">{fileName}</p>
                  <p className="text-xs text-muted-foreground">
                    {isProcessing
                      ? esp32StatusLabel[esp32Status]
                      : `เริ่มวิเคราะห์ใน ${count}s`}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 p-3 rounded-xl bg-muted/30 border border-border/50">
                <Wifi className="w-4 h-4 text-muted-foreground" />
                <span className="text-xs text-muted-foreground flex items-center gap-1.5">
                  ขั้นตอน {idx + 1} / {TOTAL_STEPS} · {pos.code} · {mode === "uploading" ? "WAV Upload" : "ESP32"}
                </span>
              </div>

              {/* ESP32 live status */}
              {mode === "esp32" && (
                <div className="flex items-center gap-2 p-3 rounded-xl bg-primary/5 border border-primary/20">
                  <span className="w-2 h-2 rounded-full bg-primary animate-pulse flex-shrink-0" />
                  <span className="text-xs text-primary font-medium">
                    {esp32StatusLabel[esp32Status]}
                  </span>
                </div>
              )}

              {sessionStorage.getItem("esp32_auto_mode") === "true" && (
                <button
                  className="text-xs text-muted-foreground hover:text-destructive transition-colors underline underline-offset-4"
                  onClick={async () => {
                    sessionStorage.removeItem("esp32_auto_mode");
                    setMode("idle");
                    setEsp32Recording(false);
                    setFileReady(false);
                    setEsp32Status("idle");
                    stoppingRef.current = false;
                    try {
                      await backendFetch("/stop");
                    } catch (e) {
                      console.error(e);
                    }
                  }}
                >
                  ยกเลิกการบันทึกเสียง
                </button>
              )}
            </div>
          )}

          <p className="mt-6 text-center text-muted-foreground max-w-xs text-sm">
            <h2>วางหูฟัง ที่ตำแหน่ง <span className="font-bold text-primary">{pos.code}</span> และหายใจลึกๆ</h2>
          </p>
        </div>
      </div>
    </Layout>
  );
};

export default Recording;
