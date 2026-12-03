# 📁 How to Control Where Audio Files Are Saved

When a recording finishes, the web app automatically downloads two files:

| File | Example | What it is |
|---|---|---|
| `ASC_Sound_XXXX.wav` | `ASC_Sound_0001.wav` | Raw lung sound from the ESP32 |
| `ASC_CleanedSound_XXXX.wav` | `ASC_CleanedSound_0001.wav` | Bandpass-filtered version (50–2500 Hz) |

The counter goes from `0001` to `9999` and wraps back to `0001`. It is stored in your browser's `localStorage` so it **persists** across sessions.

---

## Option 1 — Change Your Browser's Download Folder (Easiest)

> This is the recommended approach. No code changes needed.

### Google Chrome / Microsoft Edge

1. Open `Settings` (⋮ → Settings)
2. Go to **Downloads**
3. Click **Change** next to the download location
4. Pick your desired folder, e.g. `D:\AuscuraData\Recordings\`
5. **Turn ON** "Ask where to save each file before downloading" if you want to choose per-file, or leave it OFF to auto-save to that folder

### Mozilla Firefox

1. Open `Settings` (≡ → Settings)
2. Go to **Files and Applications**
3. Under **Downloads**, select **Save files to** and click **Browse**
4. Pick your folder

From that point on, every `ASC_Sound_*.wav` and `ASC_CleanedSound_*.wav` will land in that folder automatically.

---

## Option 2 — Save Directly on the Server (Node Backend)

> Use this if you want files saved on the **machine running the backend**, not the browser machine.

The Node backend (`realbackend/server.js`) already saves two files in its own directory:

| File | Path |
|---|---|
| Raw recording | `realbackend/recording.wav` |
| Cleaned recording | `realbackend/clean_recording.wav` |

### To save them with the ASC_Sound naming scheme on the server side:

Open `realbackend/server.js` and find the `end` command handler (around line 119). Replace the hardcoded paths with a counter-based naming:

```js
// At the top of server.js, add:
let rawCounter = 1;
let cleanCounter = 1;

function pad4(n) {
  return String(n).padStart(4, '0');
}

// Change the save paths inside the 'end' handler:
const SAVE_DIR = path.join(__dirname, 'recordings'); // ← change this folder
if (!fs.existsSync(SAVE_DIR)) fs.mkdirSync(SAVE_DIR, { recursive: true });

const rawWavPath   = path.join(SAVE_DIR, `ASC_Sound_${pad4(rawCounter++)}.wav`);
const cleanWavPath = path.join(SAVE_DIR, `ASC_CleanedSound_${pad4(cleanCounter++)}.wav`);
```

Change `SAVE_DIR` to any absolute path you want, e.g.:
- `'D:\\AuscuraData\\Recordings'`
- `'C:\\Users\\YourName\\Desktop\\AuscuraRecordings'`

> **Note**: The counter resets to 1 every time the backend restarts. To persist it, store it in a `counter.json` file.

---

## Option 3 — Let the User Pick a Folder (File System Access API)

> Modern browsers (Chrome 86+, Edge 86+) support this. Firefox does not.

This would add a **"Choose Save Folder"** button to the web app. The user picks a folder once, and all future saves go directly there without any download dialog.

Ask the developer to implement `window.showDirectoryPicker()` in `aiService.ts` if you want this feature.

---

## Resetting the Counter

The file counter is stored in `localStorage`. To reset it back to `0001`:

1. Open the web app in your browser
2. Press `F12` → go to the **Console** tab
3. Run:

```js
localStorage.removeItem('asc_raw_counter');
localStorage.removeItem('asc_cleaned_counter');
```

The next recording will start from `ASC_Sound_0001.wav` again.
