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
- **Auto-capture:** after about 0.7 s of centred, correctly sized, sharp frames, the sharpest frame is kept, with shutter sound and vibration.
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

## Deployment (Cloudflare Pages + Cloudflare Access)
The site is static. The model runs in the visitor's browser, so nothing needs a server.
- **Cloudflare Pages** serves `web/` from the private GitHub repo. Settings: build command *(none)*, build output directory `web`. Every push to `main` redeploys.
- **HTTPS:** Cloudflare issues and renews the certificate for `*.pages.dev` and any custom domain. The self-signed certificate made by `serve_https.py` is for testing on your own Wi-Fi only. It is git-ignored and never deployed.
- **Access:** a Cloudflare Access application covers `<project>.pages.dev` and `*.<project>.pages.dev` (preview builds). Its policy allows only listed emails, which sign in with a one-time code sent by email.
- **Security headers** come from `web/_headers`:
  - a strict Content-Security-Policy: only this site plus the pinned ONNX Runtime 1.20.1 path on jsDelivr; no inline scripts or styles; no framing
  - HSTS, nosniff, `Referrer-Policy: no-referrer`
  - `Permissions-Policy`: camera only, no microphone or location
  - `noindex`, so search engines don't list it
  - **CORS:** no `Access-Control-Allow-Origin` header is sent, so other websites can't fetch the model or data.
- **ONNX Runtime** loads from jsDelivr with a Subresource Integrity hash, so the browser refuses a changed copy.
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
- The page still downloads ONNX Runtime from the jsDelivr CDN, so the phone needs internet access.
- Keep `certs/key.pem` private, and don't put it online.
