"""Records the spoken cues into one sound file: web/voice/voice.wav, and prints the VOICE table for web/app.js.

Uses the Windows built-in voice (System.Speech, "Microsoft Zira"). Run on Windows:  python train/make_voice.py <temp folder>
"""
import json, subprocess, sys, wave
from pathlib import Path
import numpy as np

RATE = 16000
CUES = ["Left", "Right", "Up", "Down", "Closer", "Back", "Hold still", "Find the eye", "Move back, then find the eye", "Too dark",
        "Too bright", "Tilt the phone", "Photo taken", "Opening the camera", "Camera paused. Tap to resume",
        "Voice on", "Self mode", "Helper mode", "Tap the white button"]
LONG = ["Photo is too dark. Turn on the flashlight and retake", "Photo is overexposed. Move the phone back a little and retake",
        "Can't find the eye. Fill the circle with the coloured part of the eye and retake",
        "This may not be a clear photo of an eye. Retake it with the coloured part and the white on both sides in view",
        "Photo is too far away: the eye is too small. Move the phone closer, to about 10 cm, and retake",
        "Photo is too blurry. Hold the phone steady, tap to focus and retake",
        "No front-of-eye condition flagged", "Possible corneal infection: see an eye doctor today",
        "Signs worth an eye exam", "Minor surface findings"]

tmp = Path(sys.argv[1]).resolve()
texts = CUES + LONG
(tmp / "texts.json").write_text(json.dumps([t.replace("10 cm", "10 centimetres") for t in texts]), encoding="utf-8")
ps = """
Add-Type -AssemblyName System.Speech
$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, 'Sixteen', 'Mono')
$t = Get-Content -Raw -Encoding UTF8 texts.json | ConvertFrom-Json
for ($i = 0; $i -lt $t.Count; $i++) {
  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $s.SelectVoice('Microsoft Zira Desktop'); $s.Rate = 1
  $s.SetOutputToWaveFile((Join-Path (Get-Location) "$i.wav"), $f); $s.Speak($t[$i]); $s.Dispose()
}
"""
subprocess.run(["powershell", "-NoProfile", "-Command", ps], cwd=tmp, check=True)
out, table, pos, gap = [], {}, 0, np.zeros(int(0.1 * RATE))
for i, text in enumerate(texts):
    with wave.open(str(tmp / f"{i}.wav")) as w:
        assert w.getframerate() == RATE and w.getnchannels() == 1
        x = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16) / 32768
    loud = np.flatnonzero(np.abs(x) > 0.012)                     # cut the silence so the word starts at once
    x = x[max(0, loud[0] - 80): loud[-1] + 640]
    x = x * (0.92 / np.abs(x).max())
    if text in CUES: x = np.tanh(1.8 * x) / np.tanh(1.8 * 0.92) * 0.92   # louder short words
    n = 80; x[:n] *= np.linspace(0, 1, n); x[-n * 4:] *= np.linspace(1, 0, n * 4)
    table[text] = [round(pos / RATE, 3), round(len(x) / RATE, 3)]
    out += [x, gap]; pos += len(x) + len(gap)
pcm = (np.concatenate(out) * 32767).astype("<i2")
dest = Path(__file__).resolve().parent.parent / "web" / "voice" / "voice.wav"
with wave.open(str(dest), "wb") as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(RATE); w.writeframes(pcm.tobytes())
print(json.dumps(table))
