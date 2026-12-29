#!/usr/bin/env python3
"""Pin the site's code so a changed file will not run.

1. Writes the SHA-256 of the model and the AI-engine wasm into the INTEGRITY block in web/app.js
   (they are fetched as raw bytes and cannot carry an SRI attribute; app.js checks them itself).
2. Writes Subresource-Integrity (sha384) attributes for every <script> into web/index.html and web/login.html,
   so the browser refuses to execute a script whose bytes were altered.

Run this after editing any of: app.js, eyetrack.js, ort/ort.wasm.min.js, login.js, model.onnx, the engine wasm.
Idempotent. Usage: python tools/sri.py [--check]
"""
import base64, hashlib, re, sys, os

WEB = os.path.join(os.path.dirname(__file__), "..", "web")
def rd(p): return open(os.path.join(WEB, p), "rb").read()
def sri(p): return "sha384-" + base64.b64encode(hashlib.sha384(rd(p)).digest()).decode()
def sha256(p): return "sha256-" + base64.b64encode(hashlib.sha256(rd(p)).digest()).decode()

# raw-byte assets app.js verifies itself, keyed by the exact fetch path in app.js
BIN = {"model/model.onnx?v=3": "model/model.onnx", "ort/ort-wasm-simd-threaded.wasm": "ort/ort-wasm-simd-threaded.wasm"}
# <script> files that get an SRI attribute, by the basename in the src=
SCRIPTS = ["ort.wasm.min.js", "eyetrack.js", "app.js", "login.js", "demo.js"]

def integrity_block():
    items = ",\n".join(f'  "{k}": "{sha256(v)}"' for k, v in BIN.items())
    return "const INTEGRITY = {\n" + items + "\n};"

def fill_app(text):
    return re.sub(r"const INTEGRITY = \{.*?\};", integrity_block(), text, count=1, flags=re.S)

def add_sri(html):
    def repl(m):
        tag, src = m.group(0), m.group(1)
        base = src.split("?")[0].split("/")[-1]
        if base not in SCRIPTS: return tag
        h = sri("ort/ort.wasm.min.js" if base == "ort.wasm.min.js" else base)
        tag = re.sub(r'\s+integrity="[^"]*"', "", tag)
        tag = re.sub(r'\s+crossorigin="[^"]*"', "", tag)
        return tag[:-1] + f' integrity="{h}" crossorigin="anonymous">'
    return re.sub(r'<script\s+src="([^"]+)"[^>]*>', repl, html)

def main():
    check = "--check" in sys.argv
    app_p = os.path.join(WEB, "app.js")
    orig_app = open(app_p, encoding="utf-8").read()
    new_app = fill_app(orig_app)
    # app.js must be on disk with its INTEGRITY block before we hash it for the HTML's SRI
    if new_app != orig_app and not check:
        open(app_p, "w", encoding="utf-8").write(new_app)
    files = {app_p: new_app}
    for h in ("index.html", "login.html", "demo.html"):
        p = os.path.join(WEB, h)
        files[p] = add_sri(open(p, encoding="utf-8").read())
    changed = [os.path.basename(p) for p, t in files.items() if t != open(p, encoding="utf-8").read()]
    if check:
        print("STALE:" if changed else "OK: integrity up to date", changed)
        sys.exit(1 if changed else 0)
    for p, t in files.items():
        if t != open(p, encoding="utf-8").read(): open(p, "w", encoding="utf-8").write(t)
    print("updated", changed or "(nothing)")

if __name__ == "__main__": main()
