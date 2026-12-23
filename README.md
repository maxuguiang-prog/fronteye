# FrontEye: smartphone front-of-eye screening (research prototype)

Flashlight photos of the eye surface are classified **on the phone** to flag corneal infection
(keratitis / ulcer) before it scars, plus corneal scar, cataract, pterygium, pinguecula, red eye,
subconjunctival haemorrhage, growths or pigmented spots, corneal dystrophy and lens implant or dislocation.
It doesn't look at the retina.

> Not a medical device. It is a screening aid for research only. A normal result does not rule out disease.

## Layout
| Path | What |
|---|---|
| `web/` | The website (static). `web/model/` holds `model.onnx`, `model_meta.json`, `report.json` |
| `train/prep.py` | SLID → resized cache + multi-label `labels.csv` + cornea circle |
| `train/train.py` | Grouped split → stage 1 (slit lamp) → stage 2 (phone-domain fine-tune) → thresholds → ONNX export |
| `train/crop_figs.py` | Extracts the 9 example smartphone photos from Li et al. 2025 (CC BY 4.0) as a real-phone check set |
| `train/eval_phone.py` | Quick check of the ONNX model on real phone photos. It uses a plain centre crop, not the website's auto-centring, so its scores run lower than the site's |
| `train/recalib.py` | Re-picks thresholds for a trained checkpoint and shows which labels fire on healthy eyes |
| `train/eye_scorer.py` | Trains the small eye/not-an-eye scorer used by the live camera (23 measurements per candidate circle → 20 hidden units). Input is candidate data exported from a local browser test rig (real eye photos, drawn eyes, fingers, skin); the weights it prints are pasted into `web/eyetrack.js` |
| `train/make_voice.py` | Records the spoken directions into `web/voice/voice.wav` with the Windows built-in voice (Windows only) and prints the `VOICE` table for `web/app.js` |
| `train/detector_harness.js` | Dev-only detector tests. They expect the fixtures to be served at `web/_test/` |
| `data/` | Downloaded datasets (SLID) and derived caches. `data/web_test_fixtures/` holds the test images, kept out of the served site |

## Current model (v2) results
Held-out test set: 444 SLID images, simulated as phone photos.

| Measure | Value |
|---|---|
| Corneal infection (keratitis) | AUC 0.99, sensitivity 0.93, specificity 0.99 |
| Any abnormality | sensitivity 0.88, specificity 0.83 |
| 9 real phone photos, framed the way the site does | 4/9 matched. Pterygium 3/5, keratitis 1/3, the healthy eye was flagged |

Changes since v1 (v1 cleared 0% of healthy eyes):
- the split now stratifies normal eyes
- label smoothing, mixup and drop-path
- 10 slit-lamp epochs instead of 14
- thresholds come from the middle of the near-best-F1 range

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
2. Write a CSV `file,keratitis,corneal_scar,cataract,pterygium,pinguecula,red_eye,subconj_hemorrhage,growth_or_spot,corneal_dystrophy,lens_implant_or_dislocation` with 1/0 values (all 0 = normal).
3. Run stage 2 only, starting from the stage-1 checkpoint:

```
python train/train.py --data data/slid_cache --out out --init out/stage1.pt --phone-csv my_phone.csv --phone-dir my_phone_imgs
```
4. Copy `out/model.onnx`, `out/model_meta.json`, `out/report.json` into `web/model/`.

Keep a separate set of phone photos, ideally from different patients, to measure real phone accuracy.

## Camera guidance (`web/eyetrack.js` + `web/app.js`)
- **Live cornea tracking** at about 9 fps. A radial-symmetry circle finder looks for a dark disc with bright, near-white
  sclera on both sides. The sclera check stops it locking onto the pupil when the phone is too close.
- **Voice and beep cues:** "Move closer", "Too close, move back a little", "A little left/right/up/down", "Hold still, focusing",
  "Too dark, turn on the flash", "Perfect, hold still". Beeps speed up and rise in pitch as alignment improves, like a parking sensor.
  Left and right flip for "photographing myself" (rear camera, screen facing away) and for the mirrored front camera.
- **Auto-capture:** an eye that is recognised consistently is photographed after about 0.25 to 0.5 s in view (it needn't be centred: the photo is cropped to the eye afterwards). The photo check runs before the shutter, so a frame it would refuse is skipped while the camera stays open, for up to 6 s. Shutter sound and vibration follow.
  The result is then read out.
- The torch turns on automatically. 2× zoom is requested where supported, so the phone stays about 10 cm away, where it can focus.
  The app then crops digitally to the model's framing (cornea about 74% of the crop).
- **Photo gate** before the model runs. These photos are blocked, with a spoken reason and a "Retake" button:
  - too blurry (cornea focus < 12)
  - too far (cornea < 100 px across)
  - too dark or overexposed
  - eye not found

  Slight blur (< 25) and a small eye (< 160 px) only get a warning. "Analyse anyway" is available but marks the result.
- Test without a camera: `http://localhost:8765/?demo=<image url>` simulates a camera drifting into position.
  The detector test helpers are in `train/detector_harness.js`.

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
