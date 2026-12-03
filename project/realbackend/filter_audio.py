import sys
import numpy as np
import librosa
import soundfile as sf
from scipy.signal import butter, sosfilt

# ──────────────────────────────────────────────────────────────────────────────
# Keeping heart sounds range: 20–500 Hz (S1/S2/S3/S4 typically 20–500 Hz).
# Using sos (second-order sections) form for numerical stability at order 6.
# ──────────────────────────────────────────────────────────────────────────────
LOWCUT  = 20.0    # Hz  — lower bound of heart sounds
HIGHCUT = 500.0   # Hz  — upper bound of heart sounds (S1/S2/S3/S4)
FILTER_ORDER = 6  # Sharper roll-off than order 5

def butter_bandpass_sos(lowcut, highcut, fs, order=FILTER_ORDER):
    nyq = 0.5 * fs
    low  = lowcut  / nyq
    high = highcut / nyq
    sos = butter(order, [low, high], btype='bandpass', output='sos')
    return sos

def main():
    if len(sys.argv) < 3:
        print("Usage: python filter_audio.py <input_file> <output_file>")
        sys.exit(1)

    input_file  = sys.argv[1]
    output_file = sys.argv[2]

    try:
        # โหลดไฟล์เสียงและ resample เป็น 16 kHz
        y, sr = librosa.load(input_file, sr=16000, mono=True)

        # Bandpass filter: เก็บเฉพาะเสียงหัวใจ (20–500 Hz)
        sos = butter_bandpass_sos(LOWCUT, HIGHCUT, sr)
        filtered_y = sosfilt(sos, y)

        # Normalize amplitude หลัง filter
        max_val = np.max(np.abs(filtered_y))
        if max_val > 0:
            filtered_y = filtered_y / max_val * 0.95  # peak at 95% to avoid clipping

        # บันทึกไฟล์ที่กรองแล้ว
        sf.write(output_file, filtered_y.astype(np.float32), sr)
        print(f"SUCCESS: Heart-sound bandpass audio saved to {output_file}")
        print(f"  lowcut={LOWCUT} Hz  highcut={HIGHCUT} Hz  order={FILTER_ORDER}")
    except Exception as e:
        print(f"ERROR: {e}")
        sys.exit(1)

if __name__ == "__main__":
    main()
