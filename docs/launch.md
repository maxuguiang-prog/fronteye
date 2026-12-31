# Launch copy

Ready-to-post blurbs for sharing FrontEye. Post the **demo link**
(https://fronteye.pages.dev/demo), not the app itself (which is password-gated),
and make the repo public before posting so the "Source on GitHub" link works.

All copy keeps the honest framing: a research prototype, not a diagnosis, looking
for clinicians to help validate.

---

## Show HN

**Title:** Show HN: FrontEye – private, on-device eye screening in a phone browser

FrontEye takes a flashlight photo of the front of the eye and checks it for signs of corneal
infection (keratitis) and pterygium — entirely on the phone. A MobileNetV3 model runs in the
browser with ONNX Runtime (WASM); photos never leave the device and it works offline after first load.

Demo (sample photos, no install): https://fronteye.pages.dev/demo

It's deliberately scoped: only two conditions are "counted" (the ones I could validate); eight more
are shown as experimental. It's a prompt to get an eye checked, not a diagnosis. The model is trained
mostly on slit-lamp images adapted to look like phone photos plus a small real-phone test set, so
treat it as a proof of concept.

Stack: vanilla HTML/CSS/JS (no framework or build step), ONNX Runtime Web, Cloudflare Pages + a Pages
Function for the password gate. Scripts are pinned with Subresource Integrity and the model is
hash-checked, so altered code won't run.

Not a medical device. I'd love feedback — and especially eye-care professionals who could help
validate it on real phone photos.

---

## Product Hunt

**Tagline:** Private, on-device eye screening in your phone browser

**Description:** FrontEye checks a flashlight photo of the front of the eye for signs of corneal
infection and pterygium — running entirely on the phone, with no upload and offline support. An open
research prototype looking for clinicians to help validate it. Not a medical device.

---

## LinkedIn

I built **FrontEye** — a research prototype that screens the front of the eye for signs of corneal
infection and pterygium, running entirely on the phone. No server, photos never leave the device,
works offline.

Try the demo: https://fronteye.pages.dev/demo

Why it matters: much avoidable blindness comes from conditions that are treatable if caught early —
in places where an eye doctor is hard to reach, a private, offline, phone-only screen could help
triage who needs to travel for care.

It's an early prototype, not a medical device, and it needs clinical validation. If you're an
**ophthalmologist or optometrist** (or know one), I'd love your help testing it on real phone photos.
#digitalhealth #ophthalmology #AI

---

## X / Twitter

FrontEye: snap a flashlight photo of your eye, get a screen for corneal infection & pterygium — 100%
on your phone, no upload, works offline.

Demo (sample photos): https://fronteye.pages.dev/demo

Research prototype, not a diagnosis. Looking for clinicians to help validate 👁️

---

## Hugging Face Space (how to publish)

A ready-to-upload static Space is in the `hf-space/` folder of this repo (`index.html`, `demo.css`,
`demo.js`, `style.css`, `samples/`, and a Space `README.md`). It is self-contained — no password gate.

**Steps:**
1. Make a free account at https://huggingface.co, then go to **New → Space**.
2. Name it (e.g. `fronteye-demo`), **License:** other, **SDK: Static**, Public.
3. Upload the **contents of the `hf-space/` folder** (drag all files in, keeping the `samples/` folder),
   or push them with git:
   ```
   git clone https://huggingface.co/spaces/<you>/fronteye-demo
   cp -r hf-space/* fronteye-demo/        # from this repo
   cd fronteye-demo && git add . && git commit -m "FrontEye demo" && git push
   ```
4. The Space goes live at `https://<you>-fronteye-demo.hf.space`. Share that link in ML circles.

Keep the Cloudflare demo (https://fronteye.pages.dev/demo) as the primary link; the Space is a second
home that gets discovery inside the Hugging Face / ML community.

---

## dev.to article (draft)

Paste into https://dev.to/new. Set a cover image if you have one; `published: false` keeps it a draft
until you're ready.

```markdown
---
title: "I built private, on-device eye screening that runs in your browser"
published: false
tags: machinelearning, webdev, healthtech, javascript
---

**Demo (sample photos, nothing to install): https://fronteye.pages.dev/demo**

Most AI health tools send your photo to a server. For something as sensitive as a photo of your eye,
that never sat right with me — so I built one that doesn't. FrontEye takes a flashlight photo of the
front of the eye and checks it for signs of **corneal infection (keratitis)** and **pterygium**
*entirely on the phone*. No upload, no account, and it works offline after the first load.

> ⚠️ It's a research prototype, not a medical device and not a diagnosis. More on the limits below.

## Why the front of the eye?

A lot of avoidable blindness comes from surface conditions that are very treatable **if caught early** —
but in many places an eye doctor is hours away. A phone is not. A private, offline screen that says
"this is worth getting checked" could help triage who needs to make that trip.

## How it works

1. **Find the eye.** A lightweight detector (a radial-symmetry circle finder plus a tiny MLP scorer)
   locates the cornea in the live camera or an uploaded photo and centres a crop the way the model
   was trained.
2. **Score it.** A **MobileNetV3** classifier runs in the browser with **ONNX Runtime Web**
   (WebAssembly). Each photo is scored from several framings.
3. **Combine the views.** The per-view scores are averaged, and a condition is only reported when most
   views agree and it clears a per-condition threshold. The result is a triage prompt, not a label.

Because inference runs on-device, the photo never leaves the phone. The whole thing is vanilla
HTML/CSS/JS — no framework, no build step — served as static files on Cloudflare Pages.

## The capture problem (harder than the model)

Getting a usable photo of your own eye at ~10 cm is the real UX challenge. FrontEye finds the eye,
guides you by voice ("closer", "hold still"), and takes the sharpest frames automatically. The front
("selfie") camera has no flash, so it **flashes the screen white** at the moment of capture to light
the eye. A photo-quality check refuses anything too blurry to judge, whichever camera took it.

## Keeping the code honest

For a health tool, "what actually runs in the browser" matters. Every script is pinned with
**Subresource Integrity**, and the model and WASM engine are **hash-checked** before they run, so an
altered file simply won't execute. A tiny generator keeps the hashes in sync and a CI check fails if
they drift.

## The honest limitations

- It's trained mostly on **slit-lamp images adapted to look like phone photos**, plus a small
  real-phone test set. Treat it as a proof of concept.
- Only **two conditions are "counted"** (the ones I could validate); eight more are shown as
  *experimental* and never counted.
- It **misses cases**, so a negative result rules nothing out.

## Help wanted

I'd especially love feedback from **ophthalmologists and optometrists** who could help validate it on
real phone photos — and from builders on the on-device ML and capture UX.

- Demo: https://fronteye.pages.dev/demo
- Source: https://github.com/maxuguiang-prog/fronteye
```

---

## Outreach email (clinicians / Peek Vision / academic labs)

Personalise the first line for each recipient (name + one specific thing about their work). Keep it
short; attach nothing — just the demo link.

```
Subject: Feedback wanted: on-device phone eye-screening prototype

Hi Dr. [Name],

I'm [your name], and I've built an early research prototype called FrontEye — a phone web app that
takes a flashlight photo of the front of the eye and screens it, entirely on the device, for signs of
corneal infection (keratitis) and pterygium. Nothing is uploaded, and it works offline.

I came across your work on [their phone-screening / anterior-segment / global-eye-health work] and
would really value your critique. It's explicitly not a medical device and not a diagnosis — a triage
prompt only — and I know it needs proper clinical validation on real phone photos, which is where I'm
hoping to find collaborators.

Short demo on two sample photos (no install): https://fronteye.pages.dev/demo

Would you be open to a 15-minute call, or to pointing me at anyone building phone-based eye screening?

Thank you,
[your name]
[email / link]
```

**Good first recipients:** Peek Vision (team contact on peekvision.org), the IAPB community
(iapb.org), and ophthalmology/optometry departments or global-health labs whose papers you cited while
building this.
