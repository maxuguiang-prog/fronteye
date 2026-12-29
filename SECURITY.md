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
or the Cloudflare account can rewrite `index.html` and the pins together, so the real controls live in the
GitHub and Cloudflare account settings below. These need repository admin and Cloudflare owner access.

> **Note:** once `main` is protected, nobody (including automation) can push straight to it. Changes go to a
> branch, then a pull request you review and merge, and the merge is what deploys. That is the point.

### 1. GitHub — protect the `main` branch
1. Go to `github.com/maxuguiang-prog/fronteye` > **Settings**.
2. Left sidebar > **Branches** (under "Code and automation").
3. Under "Branch protection rules," click **Add branch protection rule**.
4. **Branch name pattern:** `main`
5. Tick:
   - **Require a pull request before merging**
     - **Require review from Code Owners** (uses the `CODEOWNERS` file in this repo).
     - "Require approvals" needs a second person; if you are solo, leave the approval count at 0 — requiring a
       PR alone still forces every change through a PR you merge yourself.
   - **Require status checks to pass before merging** > **Require branches to be up to date**, then add the
     checks **`integrity`** (the code-pin check) and **`Cloudflare Pages`** (the deploy check).
   - **Require conversation resolution before merging** (optional).
   - **Do not allow bypassing the above settings** (optional, strong — applies the rules to admins too).
6. Leave **Allow force pushes** and **Allow deletions** unchecked.
7. **Create** / **Save changes**.
8. Skip **Require signed commits** unless you have set up commit signing — it blocks every unsigned push.

### 2. GitHub — account two-factor authentication
1. Profile photo (top-right) > **Settings** > **Password and authentication**.
2. Under **Two-factor authentication**, **Enable** it; choose an authenticator app (recommended).
3. Save the recovery codes in a password manager.

### 3. Cloudflare — account two-factor authentication
1. `dash.cloudflare.com` > profile icon (top-right) > **My Profile** > **Authentication** tab.
2. Under **Two-Factor Authentication**, **Enable** > **Authenticator app (TOTP)**; save the backup codes.

### 4. Cloudflare — lock the deploy source
1. **Workers & Pages** > open the **fronteye** project > **Settings** > **Builds & deployments**.
2. Confirm **Production branch** is **`main`**, so only reviewed, merged commits deploy.

Keep the sign-in password strong: the edge filter (`functions/_middleware.js`) slows guessing with a delay
but, on the free plan, has no lockout.

With all four in place the chain is: a change needs a PR you merge > the `integrity` check confirms the pins
match the files > Cloudflare deploys only `main` > the browser refuses any file that does not match its pin.

## Known residuals
- `ort/ort-wasm-simd-threaded.mjs` is loaded by the (pinned) ORT script and is not separately pinned.
- A coin- or button-shaped dark disc on a plain non-skin background can still be read as an eye.
- This is prototype-grade protection, not a substitute for a security audit.
