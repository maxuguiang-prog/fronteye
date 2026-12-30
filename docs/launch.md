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
