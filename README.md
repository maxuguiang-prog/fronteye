# FrontEye — private, on-device eye screening on your phone

**FrontEye takes flashlight photos of the front of the eye and checks them for signs of corneal
infection and pterygium — entirely on the phone, with no server and no upload.** It is a research
prototype exploring low-cost eye screening for places where an eye doctor is hard to reach.

### ▶️ Try the live demo (nothing to install): **https://fronteye.pages.dev/demo**

[![FrontEye demo](assets/demo.png)](https://fronteye.pages.dev/demo)

> ⚠️ **Research prototype — not a medical device and not a diagnosis.** A normal result does not rule
> out disease. Always see an eye-care professional about your own eyes.

## What it does
- Flags **corneal infection (keratitis / ulcer)** before it scars, and **pterygium** — the two
  conditions the model is validated on.
- Shows eight more conditions (cataract, corneal scar, red eye, and others) as *experimental*,
  never counted as a finding.
- Looks at the eye **surface** (cornea, conjunctiva, lens) — not the retina.

## Why it's different
- **Private by design.** The AI runs in your browser with ONNX Runtime (WebAssembly); photos never
  leave the device, and it works offline after the first load.
- **Automatic capture.** It finds the eye, guides you by voice, and takes the sharpest photos itself —
  including a **selfie mode** that flashes the screen white to light the eye (the front camera has no flash).
- **Tamper-resistant.** Every script is pinned with Subresource Integrity and the model is hash-checked,
  so altered code will not run. See [`SECURITY.md`](SECURITY.md).

## How it works
1. A lightweight detector centres on the cornea in the live camera or an uploaded photo.
2. A **MobileNetV3** network scores each photo from several framings.
3. The views are averaged; a condition is reported only when most views agree and it clears a
   per-condition threshold.

<p align="center"><img src="assets/app-result.png" alt="FrontEye result screen" width="340"></p>

## Status & what I'm looking for
FrontEye is an early prototype. The model is trained mostly on slit-lamp images adapted to look like
phone photos and validated on a small set of real phone photos (see results below), so treat it as a
proof of concept, not a finished tool.

**I'm looking for ophthalmologists and optometrists** to help validate it on real phone photos, and for
feedback from builders and researchers. Please [open an issue](../../issues) if you'd like to help.

## Tech stack
Vanilla **HTML / CSS / JavaScript** (no framework, no build step) · **ONNX Runtime Web** (WebAssembly) ·
**MobileNetV3** trained in PyTorch and exported to ONNX · **Cloudflare Pages** with a Pages Function for
the password gate. No backend and no database — everything runs on the device.

## License & credits
The source code is released under the **MIT license** (see [`LICENSE`](LICENSE)). Sample photos in
`web/samples/` are from Frontiers in Psychology (article 759229), CC BY 4.0. The model weights derive from
third-party datasets (see Data sources) with their own terms.

---

## Development & technical notes
The rest of this document is implementation detail for working on the project.

## Layout
| Path | What |
|---|---|
| `web/` | The website (static). `web/model/` holds `model.onnx`, `model_meta.json`, `report.json` |
| `train/prep.py` | SLID → resized cache + multi-label `labels.csv` + cornea circle |
| `train/train.py` | Patient split → stage 1 (slit lamp) → stage 2 (phone-domain fine-tune) → ONNX export. Never scores test images |
| `train/crop_figs.py` | Extracts the 9 example smartphone photos from Li et al. 2025 (CC BY 4.0) as a real-phone check set |
| `train/eval_phone.py` | Quick check of the ONNX model on real phone photos. It uses a plain centre crop, not the website's auto-centring, so its scores run lower than the site's |
| `train/freeze.py`, `train/evaluate_test.py` | Freeze the model and cut-offs, then score the test images once |
| `train/external_validate.py` | Test the frozen model on new phone photos of new patients, per condition |
| `tools/mark_photos.html`, `train/check_photos.py` | For the external study: mark photos and enter diagnoses offline, and check each batch without running the model |
| `train/protocol.py`, `train/confusion.py` | Shared rules (splits, checksums, saved predictions) and confusion matrices from saved predictions. Tests: `train/test_protocol.py` |
| `docs/external-validation.md` | **The validation protocol: the order of the steps, and how to collect the photos** |
| `train/eye_scorer.py` | Trains the small eye/not-an-eye scorer used by the live camera (23 measurements per candidate circle → 32 hidden units) from data made by `train/collect_candidates.js` (real eye photos, hands, skin, objects) |
| `train/calibrate.py` | Sets the thresholds on validation images, the way the website decides (averaged views), and saves every score |
| `train/make_voice.py` | Records the spoken directions into `web/voice/voice.wav` with the Windows built-in voice (Windows only) and prints the `VOICE` table for `web/app.js` |
| `train/detector_harness.js` | Dev-only detector tests. They expect the fixtures to be served at `web/_test/` |
| `data/` | Downloaded datasets (SLID) and derived caches. `data/web_test_fixtures/` holds the test images, kept out of the served site |

## Current model (v3) results
The website averages five photos, each scored in two framings, and reports a condition only if at least 70% of views agree.

| Real photos, 5 photos x 2 framings averaged | v2 | v3 |
|---|---|---|
| 13 healthy eyes: any of the 10 conditions over its threshold | 70% | 50% |
| 13 healthy eyes: infection or pterygium over its threshold | 6% | 3% |
| 13 healthy eyes: flagged by the website (v3 counts only infection and pterygium) | – | 0% (4% "not clear") |
| 11 eyes with pterygium: found by the website rule | 27% | 59% |
| 11 eyes with corneal infection: found by the website rule | 20% | 64% |

So most of the drop in false alarms comes from no longer counting the eight unproven conditions, not from a better model.
On 444 held-out SLID images rendered as phone photos, v3 finds infection with sensitivity 0.90 (27 of 30 images) and specificity 0.97.
That split is not by patient: SLID publishes no patient IDs, and the look-alike grouping used instead made 1,807 groups from 1,119 patients.
The same patient can be in training and test, so these numbers may be too good. See `docs/external-validation.md` for how to fix that.

The 35 real photos come from CC BY articles and were not used to train the classifier (some were used for the eye finder).
They are not a fully independent test: v2's false alarms on them led to the choice of which conditions to count. They are also few,
so treat the percentages as rough. `train/eval_real.py` repeats the check; `train/real_eyes.json` lists the photos and cornea positions.

Why v2 failed: only 9% of SLID is healthy, so nearly every eye looked abnormal to it, and one badly framed photo decided the result.
Changes in v3: healthy eyes shown 5 times as often, much wider framing variation, no positive weighting (1.5 for keratitis), thresholds set on
averaged views (`train/calibrate.py`), and eight conditions that can't be checked on real photos are shown but never counted.

## Data sources
| Source | Used? | Notes |
|---|---|---|
| SLID: Xu et al., *Front. Digit. Health* 2025, github.com/xumingyu-hub/SLID | **Training** | 2,617 slit-lamp images, 13 lesion types. No licence stated in the repo |
| EyeHealer: Cai et al., *Precis Clin Med* 2021 (PMC8982547) | No | Data on request via Data Access Committee |
| SLID-E: github.com/hugh-min/SLID-E | No | Epiphora (tear overflow) grading. Images not published |
| CorneAI: Maehara et al., *Sci Rep* 2025 (iPhone 13 Pro) | No | "Available on reasonable request" |
| MOSAIC/UCSI: Li et al., *Front Cell Dev Biol* 2025 (PMC12141289) | **9-image real-phone check** | Full dataset on request. Figure examples are CC BY 4.0 |

## Re-train / fine-tune with your own phone photos
1. Put phone photos in a folder. Crop each roughly to a square centred on the cornea, with the cornea about 3/4 of the width.
2. Write a CSV `file,keratitis,corneal_scar,cataract,pterygium,pinguecula,red_eye,subconj_hemorrhage,growth_or_spot,corneal_dystrophy,lens_implant_or_dislocation` with 1/0 values (all 0 = normal), plus a `patient_id` column.
3. Run stage 2 only, starting from the stage-1 checkpoint:

```
python train/train.py --data data/slid_cache --out out_v4 --patients patients.csv --init out/stage1.pt --phone-csv my_phone.csv --phone-dir my_phone_imgs
```
   `--init` is only sound if `stage1.pt` was trained on the same patient split. Otherwise leave it out.
4. Run `calibrate.py`, `freeze.py` and `evaluate_test.py` on the new folder (`docs/external-validation.md`).
5. Copy `model.onnx`, `model_meta.json` and `report.json` from it into `web/model/`.

Keep a separate set of phone photos from different patients to measure real phone accuracy.

## Camera guidance (`web/eyetrack.js` + `web/app.js`)
- **Live cornea tracking** at about 9 fps. A radial-symmetry circle finder looks for a dark disc with bright, near-white
  sclera on both sides. The sclera check stops it locking onto the pupil when the phone is too close.
- **Voice and beep cues:** "Move closer", "Too close, move back a little", "A little left/right/up/down", "Hold still, focusing",
  "Too dark, turn on the flash", "Perfect, hold still". Beeps speed up and rise in pitch as alignment improves, like a parking sensor.
  Left and right flip for "photographing myself" (rear camera, screen facing away) and for the mirrored front camera.
- **Auto-capture:** five separate photos, taken within 20 s (three are accepted if five haven't come 7 s after the first, and the result says so). For each one the cornea should be about 260 camera pixels wide (the app zooms in up to 3x where the phone allows). An eye followed for 2.5 s that stays smaller is accepted from 195 px, because many phones can't focus closer. It must also be sharp, consistently recognised and pass the photo check, and all five must agree on the size of the eye. Nothing is taken just because time has passed. A refused photo shows why. When the hand keeps shaking, the screen adds "Rest the phone hand on your cheek, or tap the white button" (the voice keeps the recorded "Hold still"). If an eye has been in view for about 11 s but five sharp, agreeing photos never come, it settles for the single sharpest frame and marks the result as less reliable. If no eye is recognised, it says to use the white button.
  The result is then read out.
- The torch turns on automatically. 2× zoom is requested where supported, so the phone stays about 10 cm away, where it can focus.
  The app then crops digitally to the model's framing (cornea about 74% of the crop).
- **Photo gate** before the model runs. These photos are blocked, with a spoken reason and a "Retake" button:
  - too blurry (cornea focus < 12)
  - too far (cornea < 180 px across)
  - too dark or overexposed
  - eye not found

  - a dark hole ringed entirely by skin with no visible white of the eye (a mole, a nostril, a navel, a dark object held to the skin): refused at the photo check and on uploads, so these no longer pass as an eye. A plain dark disc on a non-skin background (a coin on paper, a button on cloth) can still slip through, as it looks like a pupil in sclera.

  Slight blur (< 25) and a small eye (< 240 px) only get a warning. "Analyse anyway" is available but marks the result.
- Test without a camera: `http://localhost:8765/?demo=<image url>` simulates a camera drifting into position.
  The detector test helpers are in `train/detector_harness.js`.

## Selfie (front camera)
The "Switch camera" button (now labelled "Selfie camera" / "Rear camera") turns the front camera on. The tracking,
auto-capture and mirroring all work on it, but the front camera has **no flashlight**, so the app floods the screen
white as a steady light (`body.selfie-lamp`), and at the capture moment the **whole screen flashes white** (`#screenFlash`) to act as a flash: it drops the buffered frame, waits ~380 ms for the camera to expose to the bright screen, then takes the lit frames. The result carries a *less reliable* warning that names the screen flash. The eye check was
built and validated for the **rear camera with the flashlight on**; selfie mode is a convenience, not the accurate
path. The same no-flash warning also appears on a rear-camera photo when the phone's torch wouldn't turn on.

## Code integrity
Scripts are pinned with Subresource Integrity, and the model and engine wasm by SHA-256 in `app.js`, so a browser refuses altered code. **After editing `app.js`, `eyetrack.js`, `ort/ort.wasm.min.js`, `login.js`, `model.onnx` or the engine wasm, run `python tools/sri.py` and commit**, or the site won't load. See `SECURITY.md` for the repo and account lockdown (branch protection, 2FA).

## Deployment (Cloudflare Pages, free plan)
Live at https://fronteye.pages.dev. The site is static: the model runs in the visitor's browser, so nothing needs a server.
- **Cloudflare Pages and CDN:** Pages serves `web/` from the private GitHub repo through Cloudflare's global CDN. Settings: build command *(none)*, build output directory `web`. Every push to `main` redeploys.
- **HTTPS:**
  - Plain `http://` gets a 301 redirect to `https://`.
  - The certificate is issued and renewed by Cloudflare.
  - HSTS is sent with `max-age=63072000; includeSubDomains; preload`.
  - The whole `.dev` domain is on browsers' built-in HTTPS-only (HSTS preload) list, so browsers never use plain HTTP for it.
  - The self-signed certificate from `serve_https.py` is for testing on your own Wi-Fi only. It is git-ignored and never deployed.
- **Edge filter (WAF-style):** `functions/_middleware.js` is a Pages Function that runs in front of every request. It:
  - allows only the site's own hostnames (421 for anything else)
  - allows only GET and HEAD (405 otherwise) and rejects request bodies, except the small sign-in and sign-out forms
  - caps path and query length (400 or 414)
  - allows only a strict character set in paths and query parameters, so `<script>`, quotes, NUL and encoded slashes all get a 400
  - returns 404 for scanner paths: dotfiles, `.git`, `.env`, `wp-admin`, `*.php`, `_headers`, `/functions`

  Cloudflare's *managed* WAF, rate limiting and bot rules need a custom domain on a Cloudflare zone, which pages.dev can't be.
- **Password gate with a sign-in page:** in Cloudflare, go to Pages, then fronteye, then Settings, then **Variables and Secrets**, and add a **Secret** named `GATE_PASSWORD_SHA256`. Its value is the SHA-256 hex of your chosen password. After the next deploy, visitors get `web/login.html`. The password is checked in the edge filter with a constant-time compare, and a signed, HttpOnly, Secure cookie keeps them signed in for 12 hours. Changing the password signs everyone out. Without a valid cookie every file except the sign-in page's own is refused. A malformed secret blocks the site (503) rather than opening it, and preview copies (`*.fronteye.pages.dev`) stay closed unless the secret is also set for Preview. To get the hash in PowerShell:
  ```
  $p = Read-Host -AsSecureString; $b = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($p)); -join ([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($b)) | % { $_.ToString('x2') })
  ```
  Cloudflare Access (email one-time codes) would be stronger, but turning on Zero Trust asks for a payment method.
- **DNS:** `fronteye.pages.dev` is Cloudflare's own name, so there are no DNS records to manage. If you add your own domain later, harden it:
  - Use Cloudflare as the DNS host and **proxy** (orange-cloud) the site record, so the CDN and WAF sit in front.
  - Turn on **DNSSEC** and add the DS record at your registrar.
  - Add **CAA** records that allow only the certificate authorities Cloudflare uses.
  - Set SSL/TLS mode to **Full (strict)**, turn on *Always Use HTTPS*, and set minimum TLS to 1.2.
  - Turn on the **Free managed WAF ruleset**, Bot Fight Mode and a rate-limiting rule.
  - Turn on registrar lock and 2FA on both the registrar and Cloudflare accounts.
  - Delete any DNS records you don't use, to avoid subdomain takeover.
  - Add `ALLOWED_HOSTS=yourdomain.com` as a Pages variable so the edge filter accepts the new hostname.
- **Output encoding, validation and sanitising** (`web/app.js`):
  - Every piece of HTML is built with the `html` template tag, which HTML-escapes each interpolated value. `setHTML()` only accepts that output.
  - The CSP enforces **Trusted Types** (`require-trusted-types-for 'script'`), so the browser itself blocks any other `innerHTML`, `eval` or script injection. The two console messages saying *"requires 'TrustedScript' assignment"* come from ONNX Runtime's bundled protobuf library probing for Node.js with `eval`. Blocking that probe is expected, and the model still runs.
  - The model settings, report and model output are validated: fixed label set, numeric ranges, finite numbers. Probabilities are clamped to 0–1, and JSON responses are size-capped and must be same-site.
- **Security headers** come from `web/_headers`:
  - a strict Content-Security-Policy: only this site (no outside servers); no inline scripts or styles; no framing; Trusted Types
  - HSTS, nosniff, `Referrer-Policy: no-referrer`
  - `Permissions-Policy`: camera only, no microphone or location
  - `noindex`, so search engines don't list it
  - **CORS:** Cloudflare's default `Access-Control-Allow-Origin: *` is removed (`! Access-Control-Allow-Origin`), so other websites can't fetch the model or data.
- **ONNX Runtime** 1.20.1 (MIT licence) is served from `web/ort/`, copied unchanged from the npm package `onnxruntime-web`. No outside code runs on the page.
- **Debug features** are off in production. The `?demo=` fake camera and the voice-cue log only work on `localhost`.
- **Eye photos** stay in memory. `clearPhotos()` empties every copy when the visitor deletes them, cancels, starts again, closes the page or leaves the photo untouched for 5 minutes. The camera stops if the page goes to the background. "Get ready for offline" downloads the model so visitors can run the whole check in airplane mode.
- **Uploads:** only JPEG, PNG, WebP and HEIC, up to 30 MB. Photos over 4096 px are scaled down. Nothing is uploaded anywhere; the photo stays in the browser.
- **Not in the repo** (see `.gitignore`): the SLID dataset and every derived image, training checkpoints, the certificates, and local tool settings.

Test the production headers locally with `python serve_https.py --plain --port 8766`, then open http://localhost:8766.

## Run the website locally
```
python -m http.server 8765 --directory web
```
Open http://localhost:8765. The phone camera needs HTTPS (or localhost), so serve it over HTTPS to test on a phone.

### On your phone (HTTPS on your Wi-Fi)
```
pip install cryptography
python serve_https.py
```
1. The first run creates a self-signed certificate in `certs/` for this computer's network addresses, then prints the links, for example `https://10.160.113.133:8443/`.
2. Connect the phone to the **same Wi-Fi** and open that link.
3. The phone warns that the connection isn't private, because the certificate was made on this computer. Allow it once:
   - **Android Chrome:** Advanced, then Proceed to … (unsafe)
   - **iPhone Safari:** Show Details, then visit this website, then Visit Website
4. Tap **Open camera** and allow camera access. That tap also turns on the voice cues, which phones block until you tap the page. Turn the phone's silent switch off, and check that **🔊 Voice on** is showing.

Troubleshooting:
- If the page never loads, the network may stop devices from reaching each other. Guest, school and office Wi-Fi often do this. A phone hotspot or your home Wi-Fi usually works.
- If your computer's IP address changes, run `python serve_https.py --new-cert`.
- Keep `certs/key.pem` private, and don't put it online.
