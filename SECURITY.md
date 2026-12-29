# Security

FrontEye is a research prototype, not a medical device. This file describes how the code is protected
from being changed, and the limits of that protection.

## Stopping altered code from running (in the browser)
- **Subresource Integrity (SRI).** `web/index.html` and `web/login.html` pin the SHA-384 of every script
  (`app.js`, `eyetrack.js`, `ort/ort.wasm.min.js`, `login.js`). A browser refuses to run a script whose
  bytes were altered.
- **Model and engine hash check.** The model (`model.onnx`) and the AI-engine WebAssembly are fetched as
  raw bytes, so they cannot carry an SRI attribute. `app.js` (itself pinned by SRI) holds their SHA-256 in
  its `INTEGRITY` block and refuses to run if the bytes do not match.
- **Content-Security-Policy.** `web/_headers` restricts scripts to this site, enforces Trusted Types, and
  sets `connect-src 'self'`, so the page cannot load outside code or send data (including eye photos)
  anywhere else.

### Regenerating the pins — required after editing any pinned file
After changing `app.js`, `eyetrack.js`, `ort/ort.wasm.min.js`, `login.js`, `model.onnx` or the engine wasm,
run:

    python tools/sri.py

and commit the result. If you skip this, the site will refuse to load its own scripts. The `integrity`
GitHub Action runs `python tools/sri.py --check` and fails when the pins are stale.

## Stopping the source from being changed without authorization
SRI protects individual files **while `index.html` itself is intact**. Anyone who can change the repository
or the Cloudflare account can rewrite `index.html` and the pins together, so the real controls are:

- **GitHub branch protection on `main`** (Settings > Branches): require a pull request, require review from
  Code Owners, require the `integrity` status check to pass, require signed commits, and forbid force-pushes
  and deletions. Restrict who can push.
- **Cloudflare account**: turn on two-factor authentication, limit who can edit the Pages project, and keep
  the production branch set to `main` so only reviewed commits deploy.
- Keep the sign-in password strong: the edge filter (`functions/_middleware.js`) slows guessing with a delay
  but, on the free plan, has no lockout.

## Known residuals
- `ort/ort-wasm-simd-threaded.mjs` is loaded by the (pinned) ORT script and is not separately pinned.
- A coin- or button-shaped dark disc on a plain non-skin background can still be read as an eye.
- This is prototype-grade protection, not a substitute for a security audit.
