const WebSocket = require('ws');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const url = require('url');
const crypto = require('crypto');

// Absolute path to filter_audio.py — works regardless of CWD when server is started
const FILTER_SCRIPT = path.join(__dirname, 'filter_audio.py');
// Use python3 on Linux/Mac, python on Windows — auto-detect
const PYTHON_BIN = process.platform === 'win32' ? 'python' : 'python3';

// ================= ค่าคงที่ =================
const PORT = 8888;
const SAMPLE_RATE = 16000;    // 16,000 Hz
const BIT_DEPTH   = 16;       // 16-bit
const CHANNELS    = 1;        // Mono

// ================= Save Directories =================
const SAVE_DIR_RAW     = path.join('D:', '++Project', '2026-Auscura', 'Auscura - Original 4 - รอลบ', '.cache', 'SavedSound', 'Raw');
const SAVE_DIR_CLEANED = path.join('D:', '++Project', '2026-Auscura', 'Auscura - Original 4 - รอลบ', '.cache', 'SavedSound', 'Cleaned');
[SAVE_DIR_RAW, SAVE_DIR_CLEANED].forEach(d => { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); });

/** Return next zero-padded 4-digit index for files in a given directory matching a prefix. */
function nextSaveIndex(dir, prefix) {
  const files = fs.readdirSync(dir).filter(f => f.startsWith(prefix) && f.endsWith('.wav'));
  const nums  = files.map(f => { const m = f.match(/_([0-9]{4})\.wav$/); return m ? parseInt(m[1], 10) : 0; });
  const next  = nums.length ? Math.max(...nums) + 1 : 1;
  return String(Math.min(next, 9999)).padStart(4, '0');
}

// ================= Remote Access Key =================
// Requests that arrive through a public tunnel (Tailscale Funnel / reverse proxy) or from a
// non-LAN address must carry this key as ?key=... (or X-Auscura-Key header).
// Direct LAN connections (ESP32, local web app) stay trusted, as before.
// Key source: env AUSCURA_BACKEND_KEY, else .backend_key next to this file (created on first run).
const KEY_FILE = path.join(__dirname, '.backend_key');
function loadAccessKey() {
  const fromEnv = (process.env.AUSCURA_BACKEND_KEY || '').trim();
  if (fromEnv) return fromEnv;
  if (fs.existsSync(KEY_FILE)) {
    const k = fs.readFileSync(KEY_FILE, 'utf8').trim();
    if (k) return k;
  }
  const k = crypto.randomBytes(12).toString('hex');
  fs.writeFileSync(KEY_FILE, k + '\n');
  return k;
}
const ACCESS_KEY = loadAccessKey();

function isTrustedLocalAddress(addr) {
  const a = (addr || '').replace(/^::ffff:/, '');
  return a === '::1' || /^127\./.test(a) || /^10\./.test(a) || /^192\.168\./.test(a) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(a) || /^fe80:/i.test(a);
}

/** True when the request came through a tunnel/proxy or from outside the LAN. */
function isRemoteRequest(req) {
  if (req.headers['x-forwarded-for'] || req.headers['tailscale-funnel-request'] || req.headers['forwarded']) return true;
  return !isTrustedLocalAddress(req.socket && req.socket.remoteAddress);
}

function keyMatches(provided) {
  const a = Buffer.from(String(provided || ''));
  const b = Buffer.from(ACCESS_KEY);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function isAuthorized(req) {
  if (!isRemoteRequest(req)) return true;
  const q = url.parse(req.url || '', true).query;
  return keyMatches(q.key || req.headers['x-auscura-key']);
}

// ================= State =================
let isRecording = false;
let audioChunks = [];
let totalBytesReceived = 0;
let hasNonZeroAudio = false;  // Track if ESP32 sent any actual audio (not all zeros)

// Track paths of the most-recently saved files so the HTTP endpoint can serve them
let currentRawPath   = null;
let currentCleanPath = null;

// fileReady = true only after filter_audio.py has successfully written the clean WAV.
// Frontend polls /ready before fetching the file to avoid a race condition.
let fileReady = false;

// ================= HTTP Server =================
// ใช้สำหรับให้ Frontend มาโหลดไฟล์เสียงไปวิเคราะห์
const server = http.createServer((req, res) => {
  // เพิ่ม CORS Header
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Auscura-Key');

  // Handle preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // Remote (tunnel) requests must carry the access key
  if (!isAuthorized(req)) {
    console.warn(`[Auth] Rejected remote request without valid key: ${req.method} ${req.url.split('?')[0]}`);
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'unauthorized', detail: 'Missing or invalid access key' }));
    return;
  }

  // Serve the web UI
  if (req.url === '/' || req.url === '/index.html') {
    const htmlPath = path.join(__dirname, 'index.html');
    if (fs.existsSync(htmlPath)) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      fs.createReadStream(htmlPath).pipe(res);
    } else {
      res.writeHead(404);
      res.end('index.html not found');
    }
    return;
  }

  // /start — begin a new recording session (resets ESP32 state)
  if (req.url.startsWith('/start') && !req.url.startsWith('/start_pos')) {
    console.log('\n[HTTP API] Received /start from frontend. Broadcasting "start" to ESP32...');
    // Reset fileReady so previous session does not fool the new poll
    fileReady = false;
    wss.clients.forEach(client => {
      if (client.readyState === WebSocket.OPEN) {
        client.send('start');
      }
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'sent', command: 'start' }));
    return;
  }

  // /start_pos — user pressed the per-position button in the UI
  if (req.url.startsWith('/start_pos')) {
    console.log('[HTTP API] Received /start_pos from frontend. Broadcasting "start_pos" to ESP32...');

    // We NO LONGER clear audioChunks here because we want to accumulate all 4 positions
    // into a single 20-second file for the frontend to split.
    isRecording = true;
    fileReady = false;

    wss.clients.forEach(client => {
      if (client.readyState === WebSocket.OPEN) {
        client.send('start_pos');
      }
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'sent', command: 'start_pos' }));
    return;
  }

  if (req.url.startsWith('/stop') || req.url.startsWith('/end')) {
    console.log('\n[HTTP API] Received /stop or /end from frontend. Broadcasting "stop" to ESP32...');
    wss.clients.forEach(client => {
      if (client.readyState === WebSocket.OPEN) {
        client.send('stop');
      }
    });

    // Save any pending audio chunks that haven't been saved yet.
    // This prevents data loss when the frontend sends /stop before ESP32
    // sends 'segment_done' or 'end' (race condition).
    if (audioChunks.length > 0 && !fileReady) {
      console.log('[HTTP API] Saving pending audio chunks from /stop...');
      isRecording = false;
      saveRecording();
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'sent', command: 'stop' }));
    return;
  }

  // /ready — returns { ready: true/false } so frontend can poll without fetching the whole file
  if (req.url.startsWith('/ready')) {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ready: fileReady }));
    return;
  }

  if (req.url.startsWith('/recording.wav') || req.url.startsWith('/clean_recording.wav')) {
    const isClean = req.url.startsWith('/clean_recording.wav');
    // Serve from the current session's named file in SAVE_DIR
    const targetPath = isClean ? currentCleanPath : currentRawPath;
    if (targetPath && fs.existsSync(targetPath)) {
      console.log(`[HTTP] Serving ${path.basename(targetPath)}`);
      res.setHeader('Cache-Control', 'no-store');
      res.writeHead(200, { 'Content-Type': 'audio/wav' });
      fs.createReadStream(targetPath).pipe(res);
    } else if (isClean && currentRawPath && fs.existsSync(currentRawPath)) {
      // Cleaned file not ready yet — fall back to raw
      console.log('[Fallback] Clean not ready, serving raw file');
      res.setHeader('Cache-Control', 'no-store');
      res.writeHead(200, { 'Content-Type': 'audio/wav' });
      fs.createReadStream(currentRawPath).pipe(res);
    } else {
      res.writeHead(404);
      res.end('File not found');
    }
    return;
  }

  // Fallback for unknown routes
  res.writeHead(200);
  res.end('Auscura Backend is running');
});

// ================= WebSocket =================
const wss = new WebSocket.Server({
  server,
  verifyClient: (info, done) => {
    if (isAuthorized(info.req)) return done(true);
    console.warn('[Auth] Rejected remote WebSocket without valid key');
    done(false, 401, 'Unauthorized');
  },
});

wss.on('connection', (ws, req) => {
  const parsedUrl = url.parse(req.url || '', true);
  const clientType = parsedUrl.query.client || 'esp32';
  ws.clientType = clientType;

  console.log(`\n[WS] ${clientType === 'browser' ? 'Browser UI' : 'ESP32 Device'} connected`);

  ws.on('message', (data, isBinary) => {
    if (!isBinary) {
      const command = data.toString().trim();
      if (command === 'start') {
        console.log('\n[Recording Started] Receiving audio via WebSocket...');
        isRecording = true;
        audioChunks = [];
        totalBytesReceived = 0;
        hasNonZeroAudio = false;
        // Notify browser that recording has started for this position
        wss.clients.forEach(client => {
          if (client !== ws && client.readyState === WebSocket.OPEN) {
            client.send('recording_started');
          }
        });
      } else if (command === 'stop') {
        console.log('\n[Recording Stop Command] Broadcasting "stop" to ESP32...');
        // Broadcast 'stop' to other clients (e.g. ESP32)
        wss.clients.forEach(client => {
          if (client !== ws && client.readyState === WebSocket.OPEN) {
            client.send('stop');
          }
        });
      } else if (command === 'segment_done') {
        console.log('[Recording] Segment complete — pausing (waiting for next position)...');
        // Do NOT save yet. We want to accumulate all positions into one 20s file.
        // Relay segment_done to browser so the UI can mark the card done
        wss.clients.forEach(client => {
          if (client !== ws && client.readyState === WebSocket.OPEN) {
            client.send('segment_done');
          }
        });
      } else if (command.startsWith('ready_pos:')) {
        // ESP32 is ready for a position — relay to browser so it can show the Start button
        console.log(`[UI] ${command} — relaying to browser...`);
        wss.clients.forEach(client => {
          if (client !== ws && client.readyState === WebSocket.OPEN) {
            client.send(command);
          }
        });
      } else if (command === 'end') {
        // Final position — save if there's remaining audio
        if (audioChunks.length > 0) {
          saveRecording();
        }
        console.log('[Recording] All positions complete.');
      }
    } else {
      // รับข้อมูล Binary PCM
      if (isRecording) {
        const chunk = Buffer.from(data);
        audioChunks.push(chunk);
        totalBytesReceived += chunk.length;
        // Quick check: does this chunk contain any non-zero audio?
        if (!hasNonZeroAudio) {
          for (let i = 0; i < chunk.length; i++) {
            if (chunk[i] !== 0) { hasNonZeroAudio = true; break; }
          }
        }
        process.stdout.write(`\r  Streaming... ${(totalBytesReceived / 1024).toFixed(1)} KB`);
      }
    }
  });

  ws.on('close', () => {
    console.log(`[WS] ${ws.clientType === 'browser' ? 'Browser UI' : 'ESP32 Device'} disconnected`);
  });
});

// ================= Save Recording =================
function saveRecording() {
  isRecording = false;
  console.log(`\n[Recording Finished] Total received: ${(totalBytesReceived / 1024).toFixed(2)} KB`);
  if (!hasNonZeroAudio && totalBytesReceived > 0) {
    console.error('\n⚠️⚠️⚠️  [DEAD AIR] All received audio data is ZEROS! ESP32 mic/I2S is not capturing real audio. ⚠️⚠️⚠️');
    console.error('    → Check: ESP32 I2S DMA buffers may be stale. Power-cycle the ESP32 or re-flash firmware.');
  }

  if (audioChunks.length === 0) {
    console.error('[ERROR] No audio chunks received — skipping save.');
    fileReady = false;
    return;
  }

  // Generate final filenames — scans directory for next available index
  const rawIdx      = nextSaveIndex(SAVE_DIR_RAW, 'ASC_Sound');
  const rawSaveName = `ASC_Sound_${rawIdx}.wav`;
  currentRawPath    = path.join(SAVE_DIR_RAW, rawSaveName);

  const pcmBuffer = Buffer.concat(audioChunks);
  const wavBuffer = pcmToWav(pcmBuffer, SAMPLE_RATE, CHANNELS, BIT_DEPTH);

  // Save raw directly into SavedSound/Raw/
  fs.writeFileSync(currentRawPath, wavBuffer);
  console.log(`[Saved Raw] ${currentRawPath}`);

  // Reset for next position
  audioChunks = [];
  totalBytesReceived = 0;
  hasNonZeroAudio = false;

  // Generate clean filename in SavedSound/Cleaned/
  const cleanIdx      = nextSaveIndex(SAVE_DIR_CLEANED, 'ASC_CleanedSound');
  const cleanSaveName = `ASC_CleanedSound_${cleanIdx}.wav`;
  currentCleanPath    = path.join(SAVE_DIR_CLEANED, cleanSaveName);

  // Apply bandpass filter
  console.log('[Processing] Applying Butterworth Bandpass Filter...');
  const filterCmd = `"${PYTHON_BIN}" "${FILTER_SCRIPT}" "${currentRawPath}" "${currentCleanPath}"`;
  console.log('[Filter CMD]', filterCmd);
  exec(filterCmd, { cwd: __dirname }, (error, stdout, stderr) => {
    if (error) {
      console.error(`[Filter Error] Code: ${error.code}, Message: ${error.message}`);
      if (stderr) console.error(`[Filter Stderr] ${stderr.trim()}`);
      if (stdout) console.log(`[Filter Stdout] ${stdout.trim()}`);
      
      currentCleanPath = currentRawPath;
      console.log(`[Fallback] Serving raw as clean: ${currentRawPath}`);
      fileReady = true;
      const errorPayload = JSON.stringify({ 
        status: 'saved', 
        filter_error: true, 
        saved_raw: rawSaveName,
        error_detail: stderr || error.message 
      });
      wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) client.send(errorPayload);
      });
      return;
    }
    console.log(`[Saved Clean] ${currentCleanPath}`);
    fileReady = true;

    const successPayload = JSON.stringify({
      status: 'saved',
      raw_file: 'recording.wav',
      clean_file: 'clean_recording.wav',
      saved_raw: rawSaveName,
      saved_clean: cleanSaveName
    });
    wss.clients.forEach(client => {
      if (client.readyState === WebSocket.OPEN) client.send(successPayload);
    });
  });
}


// ================= WAV Converter =================
function pcmToWav(pcmBuffer, sampleRate, channels, bitDepth) {
  const byteRate = sampleRate * channels * (bitDepth / 8);
  const blockAlign = channels * (bitDepth / 8);
  const dataSize = pcmBuffer.length;
  const chunkSize = 36 + dataSize;

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(chunkSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitDepth, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcmBuffer]);
}

// Start Server
server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n🚀 Backend Server & WebSocket running on port ${PORT}`);
  console.log(`- Local Access: http://localhost:${PORT}`);
  console.log(`- External Access: http://[YOUR_IP]:${PORT} (Use this for ESP32)`);
  console.log(`- WebSocket URL: ws://[YOUR_IP]:${PORT}`);
  console.log(`- Audio File URL: http://[YOUR_IP]:${PORT}/recording.wav`);
  console.log(`\n🔑 Remote access key (for the web app via Funnel): ${ACCESS_KEY}`);
  console.log('   LAN connections (ESP32 / local web) do not need the key.');

  // Start background IP Publisher service (MQTT -> HiveMQ)
  const PUBLISH_IP_SCRIPT = path.join(__dirname, '..', 'publish_ip.py');
  if (fs.existsSync(PUBLISH_IP_SCRIPT)) {
    console.log(`\n📡 [IP Publisher] Launching realtime background IP publisher: ${PUBLISH_IP_SCRIPT}`);
    const ipProcess = exec(`"${PYTHON_BIN}" -u "${PUBLISH_IP_SCRIPT}"`);
    if (ipProcess.stdout) {
      ipProcess.stdout.on('data', data => {
        const line = data.toString().trim();
        if (line) console.log(`[IP Publisher] ${line}`);
      });
    }
    if (ipProcess.stderr) {
      ipProcess.stderr.on('data', data => {
        const line = data.toString().trim();
        if (line) console.error(`[IP Publisher Stderr] ${line}`);
      });
    }
  }
});
