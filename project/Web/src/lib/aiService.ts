// ── AI Service API Layer ────────────────────────────────────────────────────
// Supports:
//   1. Runtime override via localStorage ('auscura_ai_url')
//   2. Build-time env var VITE_AI_URL (for Vercel → external Python AI service)
//   3. Local dev fallback: http://<hostname>:8000 + Vite proxy /api/ai
const AI_URL_STORAGE_KEY = 'auscura_ai_url';
const ENV_AI_URL = ((import.meta.env.VITE_AI_URL as string | undefined) ?? '').trim().replace(/\/+$/, '');

function normalizeBaseUrl(raw?: string | null): string {
  return (raw ?? '').trim().replace(/\/+$/, '');
}

function isLocalHttpOrigin(): boolean {
  return (
    window.location.protocol === 'http:' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1'
  );
}

export function getAiServiceUrl(): string {
  const stored = normalizeBaseUrl(localStorage.getItem(AI_URL_STORAGE_KEY));
  if (stored) return stored;
  if (ENV_AI_URL) return ENV_AI_URL;
  if (isLocalHttpOrigin()) return `http://${window.location.hostname}:8000`;
  return '';
}

export function setAiServiceUrl(url: string): void {
  const clean = normalizeBaseUrl(url);
  if (clean) {
    localStorage.setItem(AI_URL_STORAGE_KEY, clean);
  } else {
    localStorage.removeItem(AI_URL_STORAGE_KEY);
  }
}

function getAiTargets(): string[] {
  const targets: string[] = [];
  const add = (u: string) => {
    const clean = normalizeBaseUrl(u);
    if (clean && !targets.includes(clean)) targets.push(clean);
  };

  add(localStorage.getItem(AI_URL_STORAGE_KEY));
  add(ENV_AI_URL);

  if (isLocalHttpOrigin()) {
    add(`http://${window.location.hostname}:8000`);
    add('/api/ai');
  } else if (targets.length === 0) {
    add('/api/ai');
  }

  return targets;
}

export interface AIPrediction {
  label: string;
  type: string;
  severity: 'Good' | 'Warning' | 'Bad';
  result_message: string;
  recommendation: string;
  clinical_note: string;
  description: string;
  confidence: number;
  details: {
    location_detected: string;
    dominant_freq_detected: string;
    segments_analyzed: number;
  };
}

/**
 * Send a WAV File (or Blob) to the Python AI service /analyze endpoint.
 * Tries configured VITE_AI_URL / runtime override first, then local fallback when on HTTP.
 */
export async function analyzeWav(file: File | Blob, filename = 'audio.wav'): Promise<AIPrediction> {
  const targets = getAiTargets();

  let lastError: Error | null = null;

  for (const base of targets) {
    const target = `${base}/analyze`;
    try {
      console.log(`[AI Service] Attempting analysis via: ${target}`);
      const form = new FormData();
      form.append('file', file, filename);

      const res = await fetch(target, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(45000), // 45s timeout for cloud cold starts
      });

      const contentType = res.headers.get('content-type') ?? '';
      if (contentType.includes('text/html')) {
        lastError = new Error('ยังไม่ได้ตั้งค่า AI Service URL (VITE_AI_URL)');
        continue;
      }

      if (res.ok) {
        return (await res.json()) as AIPrediction;
      }
      const err = await res.json().catch(() => ({ detail: res.statusText }));
      lastError = new Error(err.detail || `HTTP ${res.status}`);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn(`[AI Service] Connection to ${target} failed (${msg}). Trying next target...`);
      lastError = e instanceof Error ? e : new Error(msg);
    }
  }

  throw lastError || new Error("ไม่สามารถเชื่อมต่อ AI Service ได้ กรุณาตรวจสอบ URL ของ Python AI Service");
}

export async function healthCheck(): Promise<boolean> {
  const targets = getAiTargets();
  for (const base of targets) {
    const target = `${base}/health`;
    try {
      const res = await fetch(target, { signal: AbortSignal.timeout(5000) });
      const contentType = res.headers.get('content-type') ?? '';
      if (res.ok && !contentType.includes('text/html')) return true;
    } catch {
      // try next fallback target
    }
  }
  return false;
}

// ── Session store (in-memory) ──────────────────────────────────────────────
// Stores per-step WAV files & results for the current patient session.
export interface StepResult {
  step: number;
  filename: string;
  prediction: AIPrediction | null;
  error?: string;
}

const SESSION_KEY = 'auscura_session';

// ── File naming counters (persist across page reloads) ─────────────────────
const RAW_COUNTER_KEY     = 'asc_raw_counter';
const CLEANED_COUNTER_KEY = 'asc_cleaned_counter';

/** Format a number as a zero-padded 4-digit string (0001 … 9999). */
function pad4(n: number): string {
  return String(Math.max(1, Math.min(9999, n))).padStart(4, '0');
}

/** Read next counter value, increment it in localStorage, and return the formatted string. */
function nextCounter(key: string): string {
  const current = parseInt(localStorage.getItem(key) ?? '0', 10);
  const next = (current >= 9999) ? 1 : current + 1; // wrap back to 0001 after 9999
  localStorage.setItem(key, String(next));
  return pad4(next);
}

/**
 * Trigger a browser download of `blob` as `filename`.
 * The file will be saved to the user's default Downloads folder
 * (or wherever the browser is configured to save files).
 */
function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Revoke after a short delay to allow the download to start
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/**
 * Boost the volume of a WAV blob to 300% (gain = 3.0) using the Web Audio API.
 * Decodes the audio, applies a GainNode, renders offline, and returns a new WAV Blob.
 * Falls back to the original blob if the AudioContext is unavailable.
 */
export async function boostVolume(blob: Blob, gainValue = 5.0): Promise<Blob> {
  try {
    const arrayBuffer = await blob.arrayBuffer();
    // Decode with a temporary AudioContext to get sample-rate / channel info
    const tmpCtx = new AudioContext();
    const decoded = await tmpCtx.decodeAudioData(arrayBuffer.slice(0));
    await tmpCtx.close();

    // Render offline at the original sample-rate / length
    const offlineCtx = new OfflineAudioContext(
      decoded.numberOfChannels,
      decoded.length,
      decoded.sampleRate
    );

    const source = offlineCtx.createBufferSource();
    source.buffer = decoded;

    const gain = offlineCtx.createGain();
    gain.gain.value = gainValue;

    source.connect(gain);
    gain.connect(offlineCtx.destination);
    source.start(0);

    const rendered = await offlineCtx.startRendering();

    // Encode AudioBuffer → WAV Blob
    return audioBufferToWavBlob(rendered);
  } catch (err) {
    console.error('[boostVolume] Failed to boost audio — using original:', err);
    return blob;
  }
}

/** Encode an AudioBuffer as a PCM WAV Blob (16-bit, interleaved). */
function audioBufferToWavBlob(buffer: AudioBuffer): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate  = buffer.sampleRate;
  const numSamples  = buffer.length;
  const bytesPerSample = 2; // 16-bit
  const dataLength  = numSamples * numChannels * bytesPerSample;
  const wavBuffer   = new ArrayBuffer(44 + dataLength);
  const view        = new DataView(wavBuffer);

  // RIFF header
  writeStr(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeStr(view, 8, 'WAVE');
  writeStr(view, 12, 'fmt ');
  view.setUint32(16, 16, true);                          // chunk size
  view.setUint16(20, 1, true);                           // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true); // byte rate
  view.setUint16(32, numChannels * bytesPerSample, true); // block align
  view.setUint16(34, 16, true);                          // bits per sample
  writeStr(view, 36, 'data');
  view.setUint32(40, dataLength, true);

  // Interleave samples from all channels
  const channels = Array.from({ length: numChannels }, (_, c) => buffer.getChannelData(c));
  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    for (let c = 0; c < numChannels; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([wavBuffer], { type: 'audio/wav' });
}

function writeStr(view: DataView, offset: number, str: string) {
  for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
}

/**
 * Save the RAW (unprocessed) lung sound as ASC_Sound_XXXX.wav
 * Counter auto-increments from 0001 to 9999 and wraps.
 * Returns the filename used.
 */
export function saveRawSound(blob: Blob): string {
  const filename = `ASC_Sound_${nextCounter(RAW_COUNTER_KEY)}.wav`;
  downloadBlob(blob, filename);
  console.log(`[Save] Raw sound → ${filename}`);
  return filename;
}

/**
 * Save the CLEANED lung sound as ASC_CleanedSound_XXXX.wav
 * Counter auto-increments from 0001 to 9999 and wraps.
 * Returns the filename used.
 */
export function saveCleanedSound(blob: Blob): string {
  const filename = `ASC_CleanedSound_${nextCounter(CLEANED_COUNTER_KEY)}.wav`;
  downloadBlob(blob, filename);
  console.log(`[Save] Cleaned sound → ${filename}`);
  return filename;
}

/**
 * Reset both file counters back to 0 (next save will be _0001).
 * Useful for testing.
 */
export function resetFileCounters(): void {
  localStorage.removeItem(RAW_COUNTER_KEY);
  localStorage.removeItem(CLEANED_COUNTER_KEY);
}

/**
 * Save a WAV file for a single step. Does NOT overwrite other steps.
 * For ESP32 single-file mode (lung_sound.wav), pass step=0 — 
 * Analyzing.tsx will detect it and split into per-position segments.
 */
export function saveStepFile(step: number, file: File | Blob, name: string) {
  // Store file reference in sessionStorage as object URL
  const url = URL.createObjectURL(file);
  const raw = sessionStorage.getItem(SESSION_KEY);
  const session: Record<number, { url: string; name: string }> = raw ? JSON.parse(raw) : {};
  // Only save for the specific step — do NOT overwrite other steps
  session[step] = { url, name };
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession() {
  sessionStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem('auscura_results');
  sessionStorage.removeItem('auscura_download_bundle');
  sessionStorage.removeItem('auscura_last_result_route');
  sessionStorage.removeItem('lung_sound_combined');
  sessionStorage.removeItem('esp32_auto_mode');
  sessionStorage.removeItem('esp32_model_mode');
}

export interface PatientInfo {
  age: string;
  gender: string;
}

const PATIENT_KEY = 'auscura_patient';
const BUNDLE_KEY = 'auscura_download_bundle';
const LAST_ROUTE_KEY = 'auscura_last_result_route';

export function savePatientInfo(info: PatientInfo): void {
  sessionStorage.setItem(PATIENT_KEY, JSON.stringify(info));
}

export function loadPatientInfo(): PatientInfo {
  const raw = sessionStorage.getItem(PATIENT_KEY);
  if (!raw) return { age: '', gender: '' };
  try {
    return JSON.parse(raw) as PatientInfo;
  } catch {
    return { age: '', gender: '' };
  }
}

export function saveLastResultRoute(route: string): void {
  sessionStorage.setItem(LAST_ROUTE_KEY, route);
}

export function loadLastResultRoute(): string {
  return sessionStorage.getItem(LAST_ROUTE_KEY) || 'A';
}

export interface DownloadBundle {
  session_id: string;
  created_at: string;
  share_base_url: string;
  api_base_url?: string;
  patient: PatientInfo;
  overall: {
    label: string;
    type: string;
    severity: string;
    result_message: string;
    description?: string;
    clinical_note?: string;
  };
  steps: StepResult[];
  files: {
    analyzed_audio: string;
    report_pdf: string;
    reference_normal: string;
  };
}

export function saveDownloadBundle(bundle: DownloadBundle): void {
  sessionStorage.setItem(BUNDLE_KEY, JSON.stringify(bundle));
}

export function loadDownloadBundle(): DownloadBundle | null {
  const raw = sessionStorage.getItem(BUNDLE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as DownloadBundle;
  } catch {
    return null;
  }
}

export async function exportDownloadSession(params: {
  patient: PatientInfo;
  overall: DownloadBundle['overall'];
  steps: StepResult[];
  audioFiles: { blob: Blob; filename: string }[];
}): Promise<DownloadBundle> {
  const targets = getAiTargets();
  let lastError: Error | null = null;

  for (const base of targets) {
    const endpoint = `${base}/export-session`;
    try {
      const form = new FormData();
      form.append(
        'metadata',
        JSON.stringify({
          patient: params.patient,
          overall: params.overall,
          steps: params.steps,
        })
      );
      params.audioFiles.forEach(({ blob, filename }) => {
        form.append('files', blob, filename);
      });

      const res = await fetch(endpoint, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(45000),
      });

      const contentType = res.headers.get('content-type') ?? '';
      if (contentType.includes('text/html')) {
        lastError = new Error('ยังไม่ได้ตั้งค่า AI Service URL (VITE_AI_URL)');
        continue;
      }

      if (res.ok) {
        const bundle = (await res.json()) as DownloadBundle;
        bundle.api_base_url = base;
        saveDownloadBundle(bundle);
        return bundle;
      }

      const err = await res.json().catch(() => ({ detail: res.statusText }));
      lastError = new Error(err.detail || `HTTP ${res.status}`);
    } catch (e: unknown) {
      lastError = e instanceof Error ? e : new Error(String(e));
    }
  }

  throw lastError || new Error('ไม่สามารถสร้างชุดไฟล์ดาวน์โหลดได้');
}

export async function fetchSessionBundle(sessionId: string): Promise<DownloadBundle> {
  const targets = getAiTargets();
  let lastError: Error | null = null;

  for (const base of targets) {
    const endpoint = `${base}/session/${encodeURIComponent(sessionId)}`;
    try {
      const res = await fetch(endpoint, { signal: AbortSignal.timeout(15000) });
      const contentType = res.headers.get('content-type') ?? '';
      if (contentType.includes('text/html')) continue;
      if (res.ok) {
        const bundle = (await res.json()) as DownloadBundle;
        bundle.api_base_url = base;
        saveDownloadBundle(bundle);
        return bundle;
      }
      const err = await res.json().catch(() => ({ detail: res.statusText }));
      lastError = new Error(err.detail || `HTTP ${res.status}`);
    } catch (e: unknown) {
      lastError = e instanceof Error ? e : new Error(String(e));
    }
  }

  throw lastError || new Error('ไม่พบข้อมูลชุดไฟล์ดาวน์โหลด');
}

export function saveResults(results: StepResult[]) {
  sessionStorage.setItem('auscura_results', JSON.stringify(results));
}

export function loadResults(): StepResult[] {
  const raw = sessionStorage.getItem('auscura_results');
  return raw ? JSON.parse(raw) : [];
}

/**
 * Rebuild the download bundle for the analysis that was just shown, using the
 * recording still held by this browser tab. Used when the bundle was not created
 * during analysis (e.g. the AI service was offline at that moment).
 * Fails if the tab was reloaded, because the recording's blob URLs are gone.
 */
export async function rebuildDownloadBundle(): Promise<DownloadBundle> {
  const results = loadResults();
  const withPrediction = results.filter((r) => r.prediction);
  if (withPrediction.length === 0) {
    throw new Error('ไม่พบผลวิเคราะห์ในแท็บนี้ กรุณาตรวจใหม่อีกครั้ง');
  }

  // Overall = the prediction with the worst severity (same rule as the analysis page)
  const rank: Record<string, number> = { Good: 0, Warning: 1, Bad: 2 };
  const worst = withPrediction.reduce((a, b) =>
    (rank[b.prediction!.severity] ?? 0) > (rank[a.prediction!.severity] ?? 0) ? b : a
  ).prediction!;

  // Audio: the full ESP32 recording if there was one, else each position's file
  const sources: { url: string; name: string }[] = [];
  const combinedUrl = sessionStorage.getItem('lung_sound_combined');
  if (combinedUrl) {
    sources.push({ url: combinedUrl, name: 'lung_sound.wav' });
  } else {
    const raw = sessionStorage.getItem(SESSION_KEY);
    const session: Record<string, { url: string; name: string }> = raw ? JSON.parse(raw) : {};
    Object.keys(session)
      .map(Number)
      .sort((a, b) => a - b)
      .forEach((k) => sources.push(session[k]));
  }

  const audioFiles: { blob: Blob; filename: string }[] = [];
  for (const { url, name } of sources) {
    try {
      const res = await fetch(url);
      if (res.ok) audioFiles.push({ blob: await res.blob(), filename: name });
    } catch {
      // blob URL no longer valid (tab reloaded)
    }
  }
  if (audioFiles.length === 0) {
    throw new Error('ไฟล์เสียงของการตรวจครั้งนี้ไม่อยู่ในแท็บแล้ว (อาจรีเฟรชหน้า) กรุณาตรวจใหม่อีกครั้ง');
  }

  return exportDownloadSession({
    patient: loadPatientInfo(),
    overall: {
      label: loadLastResultRoute(),
      type: worst.type,
      severity: worst.severity,
      result_message: worst.result_message,
      description: worst.description,
      clinical_note: worst.clinical_note,
    },
    steps: results,
    audioFiles,
  });
}
