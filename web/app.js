/* FrontEye: on-device front-of-eye screening (ONNX Runtime Web, WASM). */
"use strict";

const COND = {
  keratitis: { name: "Corneal infection (keratitis / ulcer)", level: "urgent",
    blurb: "White or grey spot or haze on the cornea, often with redness",
    advice: "See an eye doctor **today, within 24 hours**. Untreated infection can scar the cornea in days. Stop wearing contact lenses and bring them with you. Don't use leftover or steroid eye drops unless a doctor tells you to." },
  corneal_scar: { name: "Corneal scar / opacity", level: "soon",
    blurb: "Permanent white mark on the cornea",
    advice: "Book an eye exam within 1–2 weeks. If it is new, painful or getting bigger, it may be an active infection: go **today**." },
  cataract: { name: "Cataract", level: "soon",
    blurb: "Cloudy lens behind the pupil",
    advice: "Book a routine eye exam. Cataract is treatable with surgery. Go sooner if your vision changed quickly." },
  pterygium: { name: "Pterygium", level: "soon",
    blurb: "Wedge of tissue growing from the white of the eye onto the cornea",
    advice: "Book a routine eye exam. See someone sooner if it is growing towards the pupil or affecting vision. Sunglasses help slow it." },
  pinguecula: { name: "Pinguecula", level: "routine",
    blurb: "Yellowish bump on the white of the eye, beside the cornea",
    advice: "Usually harmless. Mention it at your next eye check. Lubricating drops and sunglasses help." },
  red_eye: { name: "Red eye (conjunctival injection)", level: "routine",
    blurb: "Redness of the white of the eye, e.g. conjunctivitis or irritation",
    advice: "Often conjunctivitis. See a doctor **today** if there is pain, light sensitivity, blurred vision or you wear contact lenses." },
  subconj_hemorrhage: { name: "Subconjunctival haemorrhage", level: "routine",
    blurb: "Bright red patch of blood under the clear surface layer",
    advice: "Usually harmless and clears in 1–2 weeks. Get checked if it followed an injury, keeps coming back, or you take blood thinners." },
  growth_or_spot: { name: "Growth, cyst or pigmented spot", level: "soon",
    blurb: "Nevus (freckle), cyst or tumour on the cornea or conjunctiva",
    advice: "Have an eye doctor look at it within a few weeks, especially if it is new, growing or changing colour." },
  corneal_dystrophy: { name: "Corneal dystrophy / degeneration", level: "soon",
    blurb: "Inherited or age-related deposits or clouding in the cornea",
    advice: "Book an eye exam to confirm it and to monitor your vision." },
  lens_implant_or_dislocation: { name: "Lens implant or dislocated lens", level: "routine",
    blurb: "Artificial lens after cataract surgery, or a lens out of position",
    advice: "If you have not had cataract surgery, book an eye exam to check the lens position." },
};
const LEVEL_RANK = { urgent: 3, soon: 2, routine: 1 };

const $ = (id) => document.getElementById(id);
let meta = null, session = null, stream = null, src = null;

/* ---------------- output encoding ----------------
   All HTML goes through the html`` template: every interpolated value is HTML-escaped unless it is itself
   the result of html`` (SafeHTML). setHTML() only accepts SafeHTML and passes it through a Trusted Types
   policy, so the CSP can forbid every other way of writing HTML into the page. */
class SafeHTML { constructor(s) { this.s = s; } }
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" };
const esc = (v) => String(v).replace(/[&<>"'`]/g, (c) => ESC[c]);
const part = (v) => (v instanceof SafeHTML ? v.s : Array.isArray(v) ? v.map(part).join("") : esc(v));
function html(strings, ...vals) {
  let out = strings[0];
  vals.forEach((v, i) => { out += part(v) + strings[i + 1]; });
  return new SafeHTML(out);
}
/** Plain text with **bold** markers: escape first, then turn markers into <b>. */
const rich = (text) => new SafeHTML(esc(text).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>"));
const TT = window.trustedTypes && trustedTypes.createPolicy
  ? trustedTypes.createPolicy("fronteye", {
      createHTML: (s) => s,
      // the only script URL this page ever creates: its own eye-tracking worker
      createScriptURL: (u) => { if (!/^eyetrack\.js\?v=\d+$/.test(u)) throw new TypeError("blocked script URL"); return u; },
    }) : null;
function setHTML(el, safe) {
  if (!(safe instanceof SafeHTML)) throw new TypeError("setHTML only accepts html`` output");
  el.innerHTML = TT ? TT.createHTML(safe.s) : safe.s;
}

/* ---------------- input validation ---------------- */
const isNum = (v, lo = -Infinity, hi = Infinity) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
/** Same-site JSON only, size-capped, parsed strictly. */
async function fetchJSON(path, maxBytes = 512 * 1024) {
  const res = await fetch(path, { credentials: "same-origin", cache: "no-cache" });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  if (!/^application\/json\b/.test(res.headers.get("content-type") || "")) throw new Error(`${path}: not JSON`);
  const text = await res.text();
  if (text.length > maxBytes) throw new Error(`${path}: too large`);
  return JSON.parse(text);
}
function validateMeta(m) {
  const ok = m && Array.isArray(m.labels) && m.labels.length === Object.keys(COND).length
    && m.labels.every((l) => typeof l === "string" && Object.prototype.hasOwnProperty.call(COND, l))
    && new Set(m.labels).size === m.labels.length
    && Number.isInteger(m.size) && m.size >= 64 && m.size <= 1024
    && Array.isArray(m.mean) && m.mean.length === 3 && m.mean.every((v) => isNum(v, 0, 1))
    && Array.isArray(m.std) && m.std.length === 3 && m.std.every((v) => isNum(v, 1e-3, 1))
    && m.thresholds && m.labels.every((l) => isNum(m.thresholds[l], 0.001, 0.999));
  if (!ok || !(m.experimental === undefined || (Array.isArray(m.experimental) && m.experimental.every((l) => m.labels.includes(l)))))
    throw new Error("model settings failed validation");
  m.experimental = m.experimental || [];
  return m;
}
/** Model output: exactly one finite probability per label, clamped to [0, 1]. */
function validateProbs(p, n) {
  if (!p || p.length !== n) throw new Error("unexpected model output");
  return Array.from(p, (v) => { if (!Number.isFinite(v)) throw new Error("model output not a number"); return Math.min(1, Math.max(0, v)); });
}
const view = { zoom: 1, ox: 0, oy: 0 };
/** Developer tools (fake camera via ?demo=, cue log) only exist when the site is served from this computer. */
const DEV = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

/* ---------------- model ---------------- */
/** The model and the engine that runs it, each downloaded once, while the camera is open, and kept in memory until used. */
const MODEL_FILE = "model/model.onnx?v=3", ENGINE_FILE = "ort/ort-wasm-simd-threaded.wasm";
/* === integrity: generated by tools/sri.py, do not edit by hand === */
const INTEGRITY = {
  "model/model.onnx?v=3": "sha256-0dBnZTD8js/0DXWgkolOiD35fwTOoxCcUBK+sCYYY6A=",
  "ort/ort-wasm-simd-threaded.wasm": "sha256-IH0CvkWRwVawqY8CTz1YAFtbBMkidNdZ+zkDOMY1Weo="
};
/* === end integrity === */
/** The model and AI engine are fetched as raw bytes, so they can't carry an SRI attribute. app.js (itself pinned by
 *  SRI in index.html) checks their SHA-256 here and refuses to run anything that doesn't match. */
async function verifyBytes(path, buf) {
  const want = INTEGRITY[path];
  if (!want) return buf;
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
  const got = "sha256-" + btoa(String.fromCharCode(...h));
  if (got !== want) throw new Error(path + ": integrity check failed");
  return buf;
}
const downloads = new Map();
function fileBytes(path) {
  if (!downloads.has(path)) {
    downloads.set(path, fetch(path, { credentials: "same-origin" })
      .then((r) => { if (!r.ok) throw new Error(path + ": HTTP " + r.status); return r.arrayBuffer(); })
      .then((b) => verifyBytes(path, b))
      .catch((e) => { downloads.delete(path); throw e; }));
  }
  return downloads.get(path);
}
async function loadModel() {
  if (session) return;
  if (!meta) meta = validateMeta(await fetchJSON("model/model_meta.json?v=3"));
  ort.env.wasm.wasmPaths = new URL("ort/", document.baseURI).href;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = await fileBytes(ENGINE_FILE);
  session = await ort.InferenceSession.create(new Uint8Array(await fileBytes(MODEL_FILE)), { executionProviders: ["wasm"] });
  downloads.clear();
}

/* ---------------- sound: recorded words + beeps ---------------- */
/* The words are short recordings in voice/voice.wav, played through the same audio output as the beeps. Phone speech
   engines take up to a second to start and lose words that are cut off, so directions often went unheard. A recording
   starts at once. The phone's own speech engine is only a fallback for when the file could not be loaded. */
/** phrase: [start, length] in seconds. Made by train/make_voice.py. */
const VOICE = {
  "Left": [0.0, 0.544],
  "Right": [0.644, 0.412],
  "Up": [1.156, 0.297],
  "Down": [1.553, 0.415],
  "Closer": [2.067, 0.548],
  "Back": [2.715, 0.357],
  "Hold still": [3.172, 0.653],
  "Find the eye": [3.925, 0.63],
  "Move back, then find the eye": [4.655, 1.771],
  "Too dark": [6.526, 0.535],
  "Too bright": [7.161, 0.607],
  "Tilt the phone": [7.868, 0.684],
  "Photo taken": [8.652, 0.793],
  "Opening the camera": [9.545, 0.901],
  "Camera paused. Tap to resume": [10.546, 2.466],
  "Voice on": [13.112, 0.609],
  "Self mode": [13.821, 0.673],
  "Helper mode": [14.594, 0.606],
  "Tap the white button": [15.299, 1.019],
  "Photo is too dark. Turn on the flashlight and retake": [16.419, 3.333],
  "Photo is overexposed. Move the phone back a little and retake": [19.852, 3.678],
  "Can't find the eye. Fill the circle with the coloured part of the eye and retake": [23.63, 4.007],
  "This may not be a clear photo of an eye. Retake it with the coloured part and the white on both sides in view": [27.737, 5.172],
  "Photo is too far away: the eye is too small. Move the phone closer, to about 10 cm, and retake": [33.009, 6.916],
  "Photo is too blurry. Hold the phone steady, tap to focus and retake": [40.025, 4.495],
  "No front-of-eye condition flagged": [44.62, 1.581],
  "Possible corneal infection: see an eye doctor today": [46.3, 2.887],
  "Signs worth an eye exam": [49.287, 1.355],
  "Minor surface findings": [50.742, 1.357]
};
const Sound = (() => {
  let ac = null, on = true, last = "", lastAt = -1e9, beepTimer = null, beepGap = 0, beepHz = 660;
  let clips = null, loading = null;
  let current = null, next = "";                       // current = the phrase being spoken: { text, stop, timer }
  const synth = window.speechSynthesis || null;
  const canSpeak = !!synth && "SpeechSynthesisUtterance" in window;
  const note = (show) => { const el = $("soundNote"); if (el) el.hidden = !show; };
  const clipFor = (text) => Object.keys(VOICE).find((k) => text === k || text.startsWith(k + "."));

  /** Fetch the recordings as soon as the page opens, so they are ready before the camera is. */
  function load() {
    if (clips || loading) return;
    loading = fetch("voice/voice.wav?v=2", { credentials: "same-origin" })
      .then((r) => { if (!r.ok) throw new Error("voice: HTTP " + r.status); return r.arrayBuffer(); })
      .then((b) => new Promise((ok, no) => {
        const C = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        new C(1, 1, 44100).decodeAudioData(b, ok, no);
      }))
      .then((b) => { clips = b; }).catch(() => {}).then(() => { loading = null; });
  }
  function wake() {
    try {
      if (navigator.audioSession && navigator.audioSession.type !== "playback") navigator.audioSession.type = "playback";
    } catch (e) {}
    try { if (ac && ac.state !== "running") return ac.resume().catch(() => {}); } catch (e) {}
    return Promise.resolve();
  }
  function open() {
    try { ac = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { ac = null; }
  }
  /** Must run inside a tap: phones only allow sound after that. */
  function unlock(phrase = "") {
    if (!ac || ac.state === "closed") open();
    wake(); load(); note(false);
    if (phrase) say(phrase, { force: true });
  }
  function tone(hz, dur = 0.06, vol = 0.14, type = "sine") {
    if (!on || !ac) return;
    if (ac.state !== "running") { wake(); return; }
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = type; o.frequency.value = hz;
    g.gain.setValueAtTime(vol, ac.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + dur);
    o.connect(g).connect(ac.destination);
    o.start(); o.stop(ac.currentTime + dur + 0.02);
  }
  function finish(item) {
    if (current !== item) return;
    clearTimeout(item.timer);
    current = null;
    if (next) { const t = next; next = ""; speak(t); }
  }
  function cut() {
    if (!current) return;
    const item = current; current = null;
    clearTimeout(item.timer);
    if (item.stop) item.stop();
  }
  function speak(text) {
    const key = clipFor(text);
    if (clips && ac && key) playClip(text, key); else speakSynth(text);
  }
  function playClip(text, key, tries = 0) {
    const item = current = { text, timer: 0, stop: null };
    const [at, len] = VOICE[key];
    const play = () => {
      if (current !== item) return;
      clearTimeout(item.timer);
      const s = ac.createBufferSource(), ctx = ac, from = ac.currentTime;
      s.buffer = clips; s.connect(ac.destination);
      s.start(0, at, len);
      item.stop = () => { try { s.stop(); } catch (e) {} };
      item.timer = setTimeout(() => {
        // an iPhone can call the audio "running" while it stands still: open a new output and say it once more
        if (current === item && ctx.currentTime - from < 0.05 && tries < 1) {
          item.stop(); try { ctx.close(); } catch (e) {}
          open(); wake();
          if (ac) return playClip(text, key, tries + 1);
        }
        note(ctx.currentTime - from < 0.05);
        finish(item);
      }, len * 1000 + 40);
    };
    if (ac.state === "running") return play();
    // the camera, a call or a screen lock paused the audio: wake it, then say the word
    item.timer = setTimeout(() => { note(true); finish(item); }, 1200);
    wake().then(() => { if (ac && ac.state === "running") play(); });
  }
  /** Fallback. Never cuts a phrase off: the engine finishes, then says the newest one. */
  function speakSynth(text) {
    if (!canSpeak) { note(true); return; }
    const u = new SpeechSynthesisUtterance(text), item = current = { text, u, synth: true, timer: 0, stop: () => synth.cancel() };
    u.lang = "en-US"; u.rate = 1.1;
    u.onstart = () => { item.started = true; note(false); };
    u.onend = () => finish(item);
    u.onerror = () => { if (current === item && !item.started) note(true); finish(item); };
    item.timer = setTimeout(() => { if (!item.started) { note(true); synth.cancel(); } finish(item); }, 3000 + 90 * text.length);
    if (synth.paused) synth.resume();
    synth.speak(u);
  }
  /** Speak a phrase. force: say it now, cutting off the current one. queue: say it after the current one.
   *  Otherwise it is skipped if the same phrase was said less than `repeat` ms ago. */
  function say(text, { force = false, queue = false, repeat = 5000 } = {}) {
    const now = performance.now();
    if (!force && !queue && text === last && now - lastAt < repeat) return;
    last = text; lastAt = now;
    if (DEV) (window.__cueLog = window.__cueLog || []).push(Math.round(now) + " " + text);
    if (!on) return;
    if (current && (queue || current.synth)) { next = text; return; }
    next = "";
    cut();
    speak(text);
  }
  function loop() {
    if (!beepGap) { beepTimer = null; return; }
    if (!current) tone(beepHz);
    beepTimer = setTimeout(loop, beepGap);
  }
  /** Parking-sensor beeps: gap in ms (0 = silent), pitch in Hz. */
  function beep(gap, hz) { beepGap = gap; beepHz = hz; if (gap && !beepTimer) loop(); }
  function stop() {
    beepGap = 0; clearTimeout(beepTimer); beepTimer = null;
    next = ""; last = "";
    cut();
  }
  function shutter() {
    tone(1500, 0.035, 0.25, "square"); setTimeout(() => tone(1000, 0.07, 0.2, "square"), 45);
    if (navigator.vibrate) navigator.vibrate([50, 40, 50]);
  }
  load();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) wake(); });
  document.addEventListener("pointerup", wake, { passive: true });
  return { unlock, say, beep, stop, shutter, tone, wake,
    /** True while a direction is being spoken: the screen waits for it, so the two never disagree. */
    get busy() { return on && !!current && !/^(Opening|Voice|Self|Helper)/.test(current.text); },
    get on() { return on; }, set on(v) { on = v; if (!v) { stop(); note(false); } } };
})();

/* ---------------- camera with live guidance + auto-capture ---------------- */
const TARGET_R = 0.37;            // model framing: cornea radius / crop side (crop = 2.7 x radius)
const LIVE_R = 0.15;              // camera guide: cornea radius / view side at ~10 cm (2x zoom where available);
                                  // phones can't focus close enough to fill the frame, so we crop digitally instead
const MIN_PX = 260;               // the cornea should be this wide in real camera pixels before a photo is taken
const MIN_PX_OK = 195;            // still enough for the model (it sees the cornea about 190 px wide): accepted when the
const SMALL_MS = 2500;            // eye has been followed this long without getting bigger, as many phones can't focus closer
const MAX_ZOOM = 3;               // phones can't focus very close, so the camera zooms in rather than sending the phone closer
const SHOTS = 5, SHOT_AGE = 20000; // the result is worked out from several separate photos taken within a few seconds
const SHOTS_MIN = 3, SHOTS_WAIT = 7000; // if five don't come within 7 s of the first (shaky hand, slow phone), three that agree will do; the result says so
/** Smallest accepted eye as a share of LIVE_R, for this camera's resolution. */
const minSize = () => Math.min(0.95, Math.max(0.35, (live.smallMs > SMALL_MS ? MIN_PX_OK : MIN_PX) / (2 * LIVE_R * (viewSquare($("video")).s || 1080))));
const WORK = 640;                 // camera frames are analysed at this size (enough for a 10 cm eye; much faster)
const HOLD_MS = 600;              // keep following the eye this long when a shake loses it for a moment
const STEADY_MS = 500;            // how long the picture must be calm before directions resume
const SHAKE = 14;                 // picture change (0-255) above which the phone is moving too fast to judge
const FOCUS_MIN_LIVE = 16, FOCUS_BLOCK = 12, FOCUS_WARN = 25;
const FLASH_SETTLE = 380, FLASH_MAX = 5000;  // selfie screen-flash: settle the exposure, then a max burst length
const SHAKE_COACH_MS = 2500;      // after this long fighting shake with an eye in view, show how to steady the phone
const STRUGGLE_MS = 11000;        // after this long with an eye in view but no clean set, settle for the sharpest single photo
const live = { facing: "environment", self: true, best: null, timer: 0, prevCue: "", stable: 0, torch: false, torchCap: false, lastSrc: "camera",
  sess: 0, bitmapErrors: 0, busy: false, busySince: 0, lastAt: 0, lastFrameAt: 0, seen: null, seenAt: 0, guideSince: 0, restarts: 0, watchdog: 0 };
const workCanvas = document.createElement("canvas");
workCanvas.width = workCanvas.height = WORK;
const EYE_WORKER = "eyetrack.js?v=11";
let tracker = null;              // background worker; false = not available, analyse on the page instead
function getTracker() {
  if (tracker !== null) return tracker;
  try {
    if (typeof OffscreenCanvas === "undefined" || !window.createImageBitmap || !window.Worker) throw new Error("no worker support");
    tracker = new Worker(TT ? TT.createScriptURL(EYE_WORKER) : EYE_WORKER);
    tracker.onmessage = (e) => onReading(e.data.q, e.data.id);
    tracker.onerror = () => { tracker.terminate(); tracker = false; live.busy = false; };
  } catch (e) { tracker = false; }
  return tracker;
}

async function startCamera() {
  stopCamera(false);
  try {
    const demo = DEV && new URLSearchParams(location.search).get("demo");
    // same-site relative paths only, never another site's image
    if (demo && /^[\w\-./]+$/.test(demo) && !demo.includes("..")) stream = await demoStream(demo);
    else stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: live.facing }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }, audio: false });
  } catch (e) {
    alert("Camera not available (" + e.name + "). Use 'Upload photo' instead. Camera access needs HTTPS.");
    return false;
  }
  const v = $("video");
  v.srcObject = stream;
  try { await v.play(); } catch (e) { /* the watchdog retries; a tap on the view also resumes it */ }
  if (!stream || v.srcObject !== stream) return false;     // closed or restarted while it was opening
  Sound.wake();                                        // opening the camera can pause audio on iPhone
  const mirror = live.facing === "user";
  v.classList.toggle("mirror", mirror);
  $("overlay").classList.toggle("mirror", mirror);
  // selfie (front camera): no flashlight, so flood the screen white to light the eye, and say so
  const selfie = live.facing === "user";
  document.body.classList.toggle("selfie-lamp", selfie);
  $("selfieNote").hidden = !selfie;
  $("btnFlip").textContent = selfie ? "🔄 Rear camera" : "🔄 Selfie camera";
  if (selfie) live.self = true;
  $("camWrap").hidden = false;
  $("editBox").hidden = true;
  $("gateCard").hidden = true;
  $("camWrap").scrollIntoView({ behavior: "smooth", block: "start" });    // bring the picture and the direction word into view
  const track = stream.getVideoTracks()[0];
  const caps = track.getCapabilities ? track.getCapabilities() : {};
  live.torchCap = !!caps.torch;
  $("btnTorch").hidden = !live.torchCap;
  live.torch = false; live.torchManual = false; live.torchFailed = false; live.torchAskedAt = 0; live.zoom = 0; live.noEyeSince = 0;          // the flash comes on only when needed (see torchFor)
  // 2x optical/digital zoom lets the phone stay at a distance where it can still focus
  if (caps.zoom && caps.zoom.max >= 1.5) {
    const zoom = Math.min(2, caps.zoom.max);
    try { await track.applyConstraints({ advanced: [{ zoom }] }); live.zoom = zoom; } catch (e) {}
  }
  else if (caps.width && caps.width.max >= 2560) {         // no zoom: ask for more pixels instead
    const [w, h] = caps.width.max >= 3840 ? [3840, 2160] : [2560, 1440];
    try { await track.applyConstraints({ width: { ideal: w }, height: { ideal: h } }); } catch (e) {}
  }
  live.zoomMax = live.zoom ? Math.min(MAX_ZOOM, caps.zoom.max) : 0;
  if (!stream) return false;
  resetTracking();
  live.sess++;
  nextFrame();
  clearInterval(live.watchdog);
  live.watchdog = setInterval(watchdog, 500);
  return true;
}
function resetTracking() {
  dropBest();
  Object.assign(live, { recent: [], votes: [], shots: [], firstShotAt: 0, smallMs: 0, refused: null, shakeMs: 0, eyeSince: 0, flashFired: false, flashing: false, usedScreenFlash: false, zoomAt: 0, rHist: [], committedAt: 0, focusSince: 0, glareSince: 0, noEyeSince2: 0, openedAt: performance.now(), inView: 0, nearView: 0, maybeView: 0, copying: false, guideSince: 0, seen: null, seenAt: 0, steadyUntil: 0, stableFound: 0, busy: false, prevCue: "", stable: 0,
    lastAt: performance.now(), lastFrameAt: performance.now() });
  const t = getTracker();
  if (t) t.postMessage({ reset: true }); else { EyeTrack.resetMotion(); EyeTrack.resetSearch(); }
}
/** Keeps the camera view alive: resumes a paused video, restarts a camera that stopped sending pictures. */
function watchdog() {
  if (!stream) { clearInterval(live.watchdog); return; }
  const v = $("video"), now = performance.now();
  if (v.paused) v.play().catch(() => {});
  if (live.busy && now - live.busySince > 1500) {            // the worker stopped answering: carry on without it
    if (tracker) tracker.terminate();
    tracker = false; live.busy = false; nextFrame();
  }
  if (v.currentTime !== live.videoTime) { live.videoTime = v.currentTime; live.lastFrameAt = now; }
  const quiet = now - live.lastFrameAt;
  live.paused = quiet > 1500;
  if (live.paused) { setCue({ k: "paused", text: "Camera paused. Tap to resume" }); Sound.say("Camera paused. Tap to resume"); }
  if (quiet > 4000 && live.restarts < 2) { live.restarts++; startCamera(); }
}
$("btnCamera").onclick = () => { setCue({ k: "start", text: "Opening the camera" }); Sound.unlock("Opening the camera"); live.lastSrc = "camera"; live.restarts = 0; clearPhotos(); $("deleted").hidden = true; startCamera(); prefetchModel(); };
$("cameraBox").addEventListener("click", (e) => { if (e.target.closest("button")) return; const v = $("video"); if (stream && v.paused) v.play().catch(() => {}); });
/** Download the model while the camera runs, but build it only after the photo: building it blocks the page for a second or two. */
function prefetchModel() {
  if (session) return;
  for (const f of [MODEL_FILE, ENGINE_FILE]) fileBytes(f).catch(() => {});                  // a failed download is tried again after the photo
  if (!meta) fetchJSON("model/model_meta.json?v=3").then((m) => { meta = meta || validateMeta(m); }).catch(() => {});
}

async function setTorch(on) {
  const track = stream && stream.getVideoTracks()[0];
  if (!track) return;
  if (on) live.torchAskedAt = live.torchAskedAt || performance.now();
  try {
    // some phones forget the zoom when only the flash is set, so send both together
    try { await track.applyConstraints({ advanced: [live.zoom ? { torch: on, zoom: live.zoom } : { torch: on }] }); }
    catch (e) { if (!live.zoom) throw e; await track.applyConstraints({ advanced: [{ torch: on }] }); }
    if (on && !live.torch) live.torchOnAt = performance.now();
    live.torch = on;
    if (on) live.flashFired = true;
  } catch (e) { live.torch = false; if (on) live.torchFailed = true; }
  $("btnTorch").textContent = live.torch ? "🔦 Flash on" : "🔦 Flash off";
}
/** The flash is fully on, or this phone can't or won't switch it on. A flash that never answers must not block the photo. */
function flashReady(now) {
  if (!live.torchCap || live.torchManual || live.torchFailed) return true;
  if (live.torch) return now - live.torchOnAt >= 350;
  return !!live.torchAskedAt && now - live.torchAskedAt > 1000;
}
$("btnTorch").onclick = () => { live.torchManual = true; setTorch(!live.torch); };
function stopCamera(hide = true) {
  clearTimeout(live.timer); clearInterval(live.watchdog);
  live.sess++; live.busy = false;
  Sound.beep(0);
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  document.body.classList.remove("selfie-lamp");
  $("selfieNote").hidden = true;
  stopFlash();
  if (hide) { $("camWrap").hidden = true; Sound.stop(); }
}
$("btnCloseCam").onclick = () => { stopCamera(); clearPhotos(); };
$("btnSound").onclick = () => {
  Sound.on = !Sound.on;
  if (Sound.on) Sound.unlock("Voice on.");
  $("btnSound").textContent = Sound.on ? "🔊 Voice on" : "🔇 Voice off";
  $("btnSound").setAttribute("aria-pressed", Sound.on);
};
$("btnWho").onclick = () => {
  live.self = !live.self;
  $("btnWho").textContent = live.self ? "👤 Photographing myself" : "🤝 Photographing someone else";
  Sound.say(live.self ? "Self mode." : "Helper mode.", { force: true });
};
$("btnFlip").onclick = () => { live.facing = live.facing === "environment" ? "user" : "environment"; startCamera(); };
$("btnShoot").onclick = () => {
  // selfie camera has no flashlight: flash the screen white, let the exposure settle, then take the lit frame
  if (selfieMode() && !live.flashing) {
    startFlash(performance.now());
    setTimeout(() => {
      if (!stream) return void stopFlash();
      if (live.best && live.best.focus >= FOCUS_BLOCK) captureBest();
      else { const v = $("video"); finishCapture(grab(v, viewSquare(v)), null); }
    }, FLASH_SETTLE + 160);
    return;
  }
  // pressing the button shakes the phone, so prefer the sharpest frame from the last moments
  if (live.best && live.best.focus >= FOCUS_BLOCK) return void captureBest();
  const v = $("video"); const sq = viewSquare(v); finishCapture(grab(v, sq), null);
};

function viewSquare(v) {        // the viewer shows the centre square of the frame (object-fit: cover)
  const s = Math.min(v.videoWidth, v.videoHeight);
  return { x: (v.videoWidth - s) / 2, y: (v.videoHeight - s) / 2, s };
}
function grab(v, sq, into) {
  const c = into || document.createElement("canvas");
  const out = Math.min(sq.s, 1440);
  c.width = c.height = Math.round(out);
  c.getContext("2d").drawImage(v, sq.x, sq.y, sq.s, sq.s, 0, 0, c.width, c.height);
  return c;
}

/** Turn a quality reading into one instruction. Directions account for camera side and who holds the phone. */
function cueFor(q) {
  // One short word per instruction. The screen shows exactly what the voice says. Directions are for moving the phone.
  if (q.mean < 45) return { k: "dark", lvl: 0, text: "Too dark" };
  if (q.mean > 228) return { k: "bright", lvl: 1, text: "Too bright" };
  if (!q.found && q.tooClose) return { k: "back", lvl: 1, text: "Back" };
  if (!q.found) return { k: "noeye", lvl: 0, text: "Find the eye" };
  const ratio = q.r / LIVE_R, dx = q.x - 0.5, dy = q.y - 0.5;
  const prog = Math.max(0, 1 - Math.abs(Math.log(ratio)) * 1.2) * Math.max(0, 1 - Math.hypot(dx, dy) * 3);
  // a little slack once centred, so a tiny wobble doesn't flip between "Left" and "Right"
  const wasCentred = !/^move-/.test(live.prevCue || "move-");
  // the photo is re-centred on the cornea afterwards, so a generous zone is fine and stops people overshooting
  const lim = wasCentred ? 0.28 : 0.25, off = Math.max(Math.abs(dx), Math.abs(dy));
  const side = () => {
    if (Math.abs(dx) >= Math.abs(dy)) {
      // Rear camera, helper looking at the screen: move the phone toward where the eye appears.
      // Rear camera turned round to photograph yourself, or the front camera: your left/right is the phone's right/left.
      const imageRight = dx > 0;
      const dir = live.facing === "environment" && !live.self ? (imageRight ? "right" : "left") : (imageRight ? "left" : "right");
      return { k: "move-" + dir, lvl: off < 0.2 ? 3 : 2, prog, text: dir === "left" ? "Left" : "Right" };
    }
    return { k: dy > 0 ? "move-down" : "move-up", lvl: off < 0.2 ? 3 : 2, prog, text: dy > 0 ? "Down" : "Up" };
  };
  if (off > 0.3) return side();                          // far off centre: centre first, or the eye leaves the picture
  if (ratio < minSize()) return { k: "closer", lvl: ratio < 0.3 ? 1 : 2, prog, text: "Closer" };
  if (ratio > 2.2) return { k: "back", lvl: 2, prog, text: "Back" };
  if (off > lim) return side();
  if (q.focus < FOCUS_MIN_LIVE) return { k: "focus", lvl: 3, prog, text: "Hold still", good: q.focus >= FOCUS_BLOCK };
  if (q.glare > 0.14) return { k: "glare", lvl: 3, prog, text: "Tilt the phone" };
  return { k: "good", lvl: 4, prog: 1, text: "Hold still" };
}

/** Directions that get nowhere usually mean it isn't following the eye. After 10 s, stop repeating them. */
const STUCK_MS = 10000, STUCK_SHOW_MS = 5000;
function unstick(cue, now) {
  // focusing that never quite gets there (dim light, too close to focus): after 1 s take the sharpest frame;
  // the photo check afterwards still says if it is too blurry
  // glare that tilting doesn't clear: after 1 s take the photo anyway (the photo check warns about glare)
  if (cue.k === "glare") { live.glareSince = live.glareSince || now; if (now - live.glareSince > 1000) return { k: "good", lvl: 4, prog: 1, text: "Hold still" }; }
  else live.glareSince = 0;
  if (cue.k === "focus") { live.focusSince = live.focusSince || now; if (cue.good && now - live.focusSince > 1000) return { k: "good", lvl: 4, prog: 1, text: "Hold still" }; }
  else live.focusSince = 0;
  // no eye for 4 s: moving back is what usually brings it into view
  if (cue.k === "noeye") { live.noEyeSince2 = live.noEyeSince2 || now; if (now - live.noEyeSince2 > 4000) return { k: "stuck", lvl: 0, text: "Move back, then find the eye" }; }
  else live.noEyeSince2 = 0;
  if (!/^(move-|far|closer|back)/.test(cue.k)) { live.guideSince = 0; return cue; }
  live.guideSince = live.guideSince || now;
  const t = now - live.guideSince;
  if (t < STUCK_MS) return cue;
  if (t > STUCK_MS + STUCK_SHOW_MS) live.guideSince = 0;
  return { k: "stuck", lvl: 0, text: "Move back, then find the eye" };
}

function nextFrame() {
  if (!stream) return;
  clearTimeout(live.timer);
  live.timer = setTimeout(onFrame, 25);          // a reading is only started when the last one has come back
}
/** One new camera picture: hand a small copy to the worker (or analyse it here if there is no worker). */
async function onFrame() {
  if (!stream) return;
  const v = $("video"), now = performance.now(), sess = live.sess;
  if (live.busy || v.readyState < 2 || !v.videoWidth) return nextFrame();
  const sq = viewSquare(v), t = getTracker();
  if (t) {
    live.busy = true; live.busySince = now;
    try {
      const bmp = await createImageBitmap(v, sq.x, sq.y, sq.s, sq.s, { resizeWidth: WORK, resizeHeight: WORK, resizeQuality: "medium" });
      if (sess !== live.sess || !tracker) { bmp.close(); live.busy = false; }
      else tracker.postMessage({ id: sess, bmp }, [bmp]);
    } catch (e) {                                  // e.g. a frame that isn't ready yet: just try the next one
      live.busy = false;
      if (e && e.name !== "InvalidStateError" && ++live.bitmapErrors > 5) tracker = false;
    }
  } else if (now - live.lastAt > 70) {            // on the page: leave time between readings for the camera view
    const g = workCanvas.getContext("2d");
    g.drawImage(v, sq.x, sq.y, sq.s, sq.s, 0, 0, WORK, WORK);
    const q = EyeTrack.analyse(workCanvas, 0, 0, WORK);
    q.motion = EyeTrack.motion(workCanvas, 0, 0, WORK);
    onReading(q, sess);
  }
  nextFrame();
}
/** A reading came back: steady it, turn it into a one-word cue, show and speak it, and capture as soon as it is good. */
function onReading(raw, sess) {
  live.busy = false;
  if (!stream || sess !== live.sess || !raw) return;
  if (raw.error) { if (tracker) tracker.terminate(); tracker = false; return; }
  const now = performance.now(), dt = Math.min(700, now - live.lastAt);
  live.lastAt = now;
  const shaking = raw.motion > SHAKE;
  // time spent fighting shake or motion-blur while an eye is in front of the camera, for coaching and a last-resort capture
  const blurred = raw.found && raw.focus < FOCUS_WARN;
  live.shakeMs = (shaking || blurred) && (raw.found || live.seen) ? (live.shakeMs || 0) + dt : 0;
  if (raw.found) live.eyeSince = live.eyeSince || now; else if (!live.seen || now - live.seenAt > 1500) live.eyeSince = 0;
  let q = raw;
  if (q.found) {
    // smooth small movements so the circle and the directions don't jitter; follow big jumps at once
    const p = live.seen;
    if (p && now - live.seenAt < 300 && Math.hypot(q.x - p.x, q.y - p.y) < 0.12) {
      q = { ...q, x: 0.5 * p.x + 0.5 * q.x, y: 0.5 * p.y + 0.5 * q.y, r: 0.5 * p.r + 0.5 * q.r };
    }
    // size: median of the last 5 readings, so one misreading (pupil instead of iris) doesn't flip Closer/Back
    live.rHist = (live.seen && now - live.seenAt < 400 ? live.rHist || [] : []).concat(q.r).slice(-5);
    q = { ...q, r: [...live.rHist].sort((a, b) => a - b)[live.rHist.length >> 1] };
    live.seen = q; live.seenAt = now;
  }
  const lost = !q.found && live.seen && now - live.seenAt < HOLD_MS;
  live.stableFound = q.found && !shaking ? (live.stableFound || 0) + 1 : 0;
  let cue;
  // stay on "Hold steady" until the picture has been calm for STEADY_MS, so the message doesn't flicker
  if (lost || (shaking && (q.found ? q.focus < FOCUS_MIN_LIVE : live.seen))) live.steadyUntil = now + STEADY_MS;
  if (now < (live.steadyUntil || 0) && !(q.found && !shaking && q.focus >= FOCUS_MIN_LIVE && live.stableFound >= 4))
    cue = { k: "steady", lvl: 2, prog: 0.3, text: "Hold still" };
  else cue = unstick(cueFor(q), now);
  torchFor(cue, q, now);                                 // before anything that waits for the voice
  const due = trackEye(q, now, dt);
  // it can't recognise this eye (a very red one, for example): every 5 s, say how to take the photo by hand
  if (/^(noeye|stuck)$/.test(cue.k) && !live.shots.length && now - live.openedAt > 5000 && (now - live.openedAt) % 5000 < 2000)
    cue = { k: "tap", lvl: 0, text: "Tap the white button" };
  // probably an eye, held in the middle, but not certain: ask for stillness instead of "Find the eye"
  if (!q.found && live.maybeView > 400) cue = { k: "steady", lvl: 2, prog: 0.5, text: "Hold still" };
  // persistent shake with an eye in view: tell the user HOW to hold still, on screen (the voice stays the recorded word)
  if (/^(steady|focus)$/.test(cue.k) && live.shakeMs > SHAKE_COACH_MS)
    cue = { ...cue, coach: "Rest the phone hand on your cheek, or tap the white button" };
  drawOverlay(lost ? { ...live.seen, faded: true } : q, cue);
  $("camGuide").className = "guide l" + cue.lvl;
  if (live.paused) return;                               // the picture is frozen: readings of it mean nothing
  // selfie camera: flood the screen white at the capture moment to light the eye, then let the exposure settle before taking
  if (selfieMode()) {
    const wantFlash = due || (live.best && live.best.focus >= FOCUS_WARN && eyeSure());
    if (wantFlash && !live.flashing) { startFlash(now); return; }
    if (live.flashing) {
      if (now - live.flashOnAt < FLASH_SETTLE) return;      // wait for the camera to expose to the bright screen
      if (now - live.flashOnAt > FLASH_MAX && live.shots.length < SHOTS_MIN) { stopFlash(); dropBest(); live.inView = live.nearView = live.maybeView = 0; return; }
    }
  }
  // a shaky hand that never gives a clean set: once an eye has been in view a while and one sharp frame exists, take it alone
  if (live.shots.length < SHOTS_MIN && live.best && live.best.focus >= FOCUS_MIN_LIVE && live.eyeSince && now - live.eyeSince > STRUGGLE_MS) {
    captureBest(); return;   // the photo check still refuses one that is too blurry; a slightly soft one is warned
  }
  if (due && captureBest(now)) return;
  // A cue is used once it holds for two readings in a row (about a tenth of a second). The word on screen and the
  // spoken word change at the same moment, so they always match.
  live.stable = cue.k === live.prevCue ? live.stable + 1 : 0;
  live.prevCue = cue.k;
  live.recent = (live.recent || []).concat(cue).slice(-6);
  if (live.stable < 1) {
    // two cues keep swapping: after half a second, go with whichever has been more common
    if (now - (live.committedAt || 0) < 500 || live.recent.length < 4) return;
    const n = {}; for (const c of live.recent) n[c.k] = (n[c.k] || 0) + 1;
    cue = live.recent.reduce((a, c) => (n[c.k] > n[a.k] ? c : a));
    if (cue.k === "good") return;                                  // only capture on a clear, steady reading
  }
  if (cue.k === "good") {
    // the photo is taken with the flash on: switch it on if it isn't, and allow ~0.35 s for the camera to adjust
    if (live.torchCap && !live.torchAskedAt && !live.torch && !live.torchManual) setTorch(true);
    if (eyeSure() && live.best && live.best.focus >= FOCUS_MIN_LIVE && captureBest(now)) return;
  }
  // let the word being spoken finish (under a second); then the screen and the voice change together
  if (Sound.busy && cue.text !== $("cueText").textContent) return;
  live.committedAt = now;
  setCue(cue);
  Sound.say(cue.text, { repeat: 1600 });                           // same word again every 1.6 s while it still applies
  Sound.beep([0, 900, 520, 260, 110][cue.lvl], [0, 440, 560, 720, 940][cue.lvl]);
  $("meterFill").style.width = Math.round(100 * 0.9 * (cue.prog || 0)) + "%";
}
/** Big word on screen; directions get a small reminder that they are for moving the phone. */
const REFUSED = { blur: "That one was blurred. Trying again", far: "A little closer if you can. Trying again", dark: "Too dark. Trying again",
  bright: "Too bright. Trying again", noeye: "Open the eye wide. Trying again", unsure: "Open the eye wide. Trying again" };
function setCue(cue) {
  const no = live.refused && stream && performance.now() - live.refused.at < 1500 && REFUSED[live.refused.k];
  if (no && cue.k !== "taken") { $("cueText").textContent = cue.text; $("cueSub").textContent = no; live.cueShots = -1; return; }
  if ($("cueText").textContent === cue.text && live.cueShots === (live.shots || []).length && $("cueSub").textContent === (cue.coach || $("cueSub").textContent)) return;
  live.cueShots = (live.shots || []).length;
  $("cueText").textContent = cue.text;
  $("cueSub").textContent = cue.coach ? cue.coach : live.shots && live.shots.length && !/^(move-|closer|back|stuck|taken)/.test(cue.k) ? `Photo ${Math.min(SHOTS, live.shots.length + 1)} of ${SHOTS}` : /^(move-|closer|back|stuck)/.test(cue.k) ? "Move the phone" : "";
}
/** Flash on as soon as an eye is seen (or when it's too dark to see), so nobody waits for it later. Off again the moment the photo is taken. */
function torchFor(cue, q, now) {
  if (!live.torchCap || live.torch || live.torchManual || live.torchAskedAt) return;     // never override the Flash button
  if (cue.k !== "noeye") live.noEyeSince = 0; else live.noEyeSince = live.noEyeSince || now;
  if (cue.k === "dark" || q.found || live.maybeView > 400 || (live.noEyeSince && now - live.noEyeSince > 2500)) setTorch(true);
}
/** Time limits, so an eye held in front of the camera always gets its photo. The live cue asks for a steady, centred,
 *  sharp eye and captures at once when it gets one. Hands shake, focus hunts and some frames are missed, so alongside it
 *  this adds up how long an eye has been in view and then settles for the sharpest frame so far.
 *  Returns true when the photo is due. The photo check afterwards still refuses one that is too blurry to judge. */
function trackEye(q, now, dt) {
  zoomIn(q, now);
  const size = (q.r || 0) / LIVE_R, off = Math.max(Math.abs(q.x - 0.5), Math.abs(q.y - 0.5));
  const big = size >= minSize();                                         // never too far away, however long it takes
  // followed steadily, but small: count how long, so minSize() can settle for a little less
  if (q.found && eyeSure() && size < 0.95 && off < 0.34) live.smallMs += dt;
  const near = q.found && big && off < 0.34 && size < 2.4;
  const inView = near && off < 0.28 && size < 2.2;
  const maybe = near || (!q.found && q.p >= 0.25 && big && off < 0.2 && size < 2.2);
  const add = (t, yes) => Math.max(0, t + (yes ? dt : -0.25 * dt));       // a missed frame doesn't restart the wait
  live.inView = add(live.inView, inView);
  live.nearView = add(live.nearView, near);
  live.maybeView = add(live.maybeView, maybe);
  if (maybe) keepBest(q, now);
  else if (live.best && now - live.best.at > 2500) dropBest();
  const f = live.best ? live.best.focus : -1;
  // An eye is recognised in most readings; a hand or an object only now and then. Only a consistent one is taken fast.
  live.votes = (live.votes || []).concat(q.found ? 1 : 0).slice(-8);
  const sure = eyeSure();
  if (f < 0) return false;
  if (f < FOCUS_BLOCK) return false;                       // a blurred frame is never used
  // the first photo needs a settled, consistent eye; the following ones come from new moments, not the same instant
  const wait = live.shots.length ? 250 : 500;
  return (sure && ((live.inView > wait && f >= FOCUS_WARN) || (live.inView > 2 * wait && f >= FOCUS_MIN_LIVE))) || live.nearView > 1500 || live.maybeView > 2200;
}
/** The eye is steady but small: zoom in, so the phone can stay where it is able to focus. */
function zoomIn(q, now) {
  const size = (q.r || 0) / LIVE_R;
  if (!live.zoom || !q.found || !eyeSure() || size >= 0.95 || live.zoom >= live.zoomMax - 0.05 || now - live.zoomAt < 900) return;
  if (Math.max(Math.abs(q.x - 0.5), Math.abs(q.y - 0.5)) > 0.2) return;   // zooming would push it out of the picture
  const track = stream && stream.getVideoTracks()[0], zoom = Math.min(live.zoomMax, live.zoom * Math.min(1.35, 1.05 / size));
  live.zoomAt = now;
  if (track) track.applyConstraints({ advanced: [live.torch ? { zoom, torch: true } : { zoom }] })
    .then(() => { live.zoom = zoom; live.rHist = []; dropBest(); }).catch(() => { live.zoomMax = 0; });
}
/** An eye was recognised in at least 3 of every 4 recent readings. */
function eyeSure() {
  const v = live.votes || [];
  return v.length >= 4 && v.reduce((a, b) => a + b, 0) >= 0.75 * v.length;
}
/** Copy this frame at full quality without blocking the page, measure the copy itself, and keep it if it is the sharpest. */
function keepBest(q, now) {
  const v = $("video");
  if (live.copying || !v.videoWidth || !flashReady(now)) return;
  // copy only the area around a small eye, at the camera's full detail, so it is never shrunk along with the background
  const full = viewSquare(v), k = Math.min(1, Math.max(0.3, q.r / LIVE_R)), s = full.s * k, sess = live.sess;
  const inside = (c) => Math.min(1 - k, Math.max(0, c - k / 2)), ox = inside(q.x), oy = inside(q.y);
  const sq = { x: full.x + ox * full.s, y: full.y + oy * full.s, s }, out = Math.round(Math.min(s, 1440));
  q = { ...q, x: (q.x - ox) / k, y: (q.y - oy) / k, r: q.r / k, share: k };
  const done = (img) => {
    live.copying = false;
    if (sess !== live.sess || !stream) { if (img.close) img.close(); return; }
    // measured over an eye-sized area: a pupil or a reflection mistaken for the eye would score far too high
    // and over the eye itself, as the photo check does afterwards: the lower of the two, so a photo it would refuse isn't taken
    const at = (r) => EyeTrack.eyeFocus(img, 0, 0, img.width, { found: true, x: q.x, y: q.y, r });
    const wide = 0.72 * LIVE_R, focus = q.r < wide ? Math.min(at(wide), at(q.r)) : at(q.r);
    const b = live.best;                                       // a frame that is surely an eye beats a doubtful one
    if (b && (b.q.eyeLike === q.eyeLike ? b.focus >= focus : b.q.eyeLike)) { if (img.close) img.close(); return; }
    dropBest();
    live.best = { img, focus, q, at: now };
  };
  live.copying = true;
  createImageBitmap(v, sq.x, sq.y, sq.s, sq.s, { resizeWidth: out, resizeHeight: out, resizeQuality: "high" })
    .catch(() => grab(v, sq)).then(done).catch(() => { live.copying = false; });
}
function selfieMode() { return live.facing === "user"; }
// The front camera has no flashlight. Brighten the whole screen white so its light reflects off the eye, acting as a flash.
function startFlash(now) { live.flashing = true; live.flashOnAt = now; live.usedScreenFlash = true; dropBest(); $("screenFlash").hidden = false; }
function stopFlash() { if (!live.flashing) return; live.flashing = false; $("screenFlash").hidden = true; }
function dropBest() {
  if (live.best && live.best.img.close) live.best.img.close();
  live.best = null;
}
/** Take the best frame. While the camera runs by itself (now is given), each frame has to pass the photo check, and SHOTS
 *  of them that agree on the size of the eye are collected before the camera stops. A frame that fails is dropped and the
 *  camera carries on: nothing is ever taken just because time has passed. Returns true when the camera is finished. */
function captureBest(now) {
  const { img, q } = live.best;
  const copy = document.createElement("canvas");
  copy.width = img.width; copy.height = img.height;
  copy.getContext("2d").drawImage(img, 0, 0);
  dropBest();
  if (!now) { finishCapture(copy, q); return true; }
  live.inView = live.nearView = live.maybeView = 0;
  const rect = framed(copy, q);
  if (!rect) return false;
  live.firstShotAt = live.firstShotAt || now;
  live.shots = live.shots.filter((s) => now - s.at < SHOT_AGE).concat({ canvas: copy, rect, eye: q.share * rect.side / copy.width / (live.zoom || 1), det: q, at: now });
  // the same eye can't change size: a photo framed on a pupil, a lid or a shadow stands out and is left out
  const mid = live.shots.map((s) => s.eye).sort((a, b) => a - b)[live.shots.length >> 1];
  const same = live.shots.filter((s) => Math.abs(s.eye / mid - 1) < 0.25);
  if (same.length < (now - live.firstShotAt > SHOTS_WAIT ? SHOTS_MIN : SHOTS)) {
    if (live.shots.length >= 2 * SHOTS) live.shots = same;
    Sound.tone(1200, 0.05, 0.2);
    return false;
  }
  const mine = same.slice(-SHOTS);
  const mid1 = mine[mine.length >> 1];
  finishCapture(mid1.canvas, mid1.det, mine);
  return true;
}
/** Frame a photo on the cornea and run the photo check on it. Returns the crop, or null if it isn't good enough. */
function framed(canvas, det) {
  const old = src, oldView = { ...view };
  src = canvas;
  Object.assign(view, { zoom: 1, ox: 0, oy: 0 });
  live.eyeSeen = !!(det && det.eyeLike) && eyeSure();
  try {
    const bad = autoCentre() ? checkPhoto().problems[0] : { k: "noeye" };
    live.refused = bad ? { k: bad.k, at: performance.now() } : null;
    if (bad) return null;
    const c = cropRect(), r = TARGET_R * c.side / canvas.width;
    // the live camera and the photo itself must point at the same circle
    if (det && (Math.hypot((c.x + c.side / 2) / canvas.width - det.x, (c.y + c.side / 2) / canvas.height - det.y) > 0.5 * det.r
        || r / det.r < 0.7 || r / det.r > 1.45)) return null;
    return c;
  } finally { src = old; Object.assign(view, oldView); }
}

function drawOverlay(q, cue) {
  const c = $("overlay"), g = c.getContext("2d");
  g.clearRect(0, 0, c.width, c.height);
  if (!q.found) return;
  g.strokeStyle = q.faded ? "rgba(255,255,255,.4)" : cue.lvl >= 4 ? "#3ddc84" : "rgba(255,255,255,.85)";
  g.lineWidth = 3;
  g.beginPath();
  g.arc(q.x * c.width, q.y * c.height, q.r * c.width, 0, 2 * Math.PI);
  g.stroke();
}

/** Test mode (?demo=<image url>): a fake camera that starts far away, off-centre and blurred,
 *  then drifts into the right spot, so the guidance + auto-capture can be checked without a camera. */
async function demoStream(url) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  const c = document.createElement("canvas");
  c.width = 960; c.height = 720;
  const g = c.getContext("2d");
  const t0 = performance.now();
  const s0 = Math.min(img.width, img.height);
  (function frame() {
    const t = Math.min(1, (performance.now() - t0) / 7000);           // 7 s path into position
    const e = 1 - (1 - t) ** 2;
    const scale = (0.35 + 0.65 * e) * (720 / s0) * (window.__demoZoom || 1);  // starts small (too far)
    const ox = (1 - e) * 260 + (window.__demoDx || 0), oy = (1 - e) * -120;
    g.filter = t < 0.55 ? `blur(${(3 * (0.55 - t) / 0.55).toFixed(1)}px)` : (window.__demoBlur ? `blur(${window.__demoBlur}px)` : "none");
    g.fillStyle = "#c9a38c"; g.fillRect(0, 0, c.width, c.height);
    const w = img.width * scale, h = img.height * scale;
    g.drawImage(img, c.width / 2 - w / 2 + ox, c.height / 2 - h / 2 + oy, w, h);
    g.filter = "none";
    if (c.isConnected !== undefined) requestAnimationFrame(frame);
  })();
  return c.captureStream(30);
}

function finishCapture(canvas, det, shots = null) {
  const sure = eyeSure();                                // otherwise the photo itself must pass the "is this an eye" check
  Sound.beep(0);
  Sound.shutter();
  setCue({ k: "taken", text: "Photo taken" });
  Sound.say("Photo taken", { force: true });
  $("cameraBox").classList.add("flash-anim");
  setTimeout(() => $("cameraBox").classList.remove("flash-anim"), 400);
  stopCamera(false);
  setTimeout(() => { $("camWrap").hidden = true; }, 350);
  // the picture stays in memory: no JPEG copy to make and read back. The short wait lets the shutter flash show first.
  const mine = job;
  setTimeout(() => { if (mine !== job) return blank(canvas); startEdit(canvas); live.eyeSeen = !!(det && det.eyeLike) && sure; analyse(shots); }, 30);
}

/* ---------------- eye photos: kept in memory only, and cleared as soon as they are no longer needed ---------------- */
const PHOTO_MS = 5 * 60 * 1000;   // a photo left on the screen is cleared after this long without a touch
let job = 0, photoTimer = 0;      // job changes when the photos are cleared, so work already under way is thrown away
/** Empty a picture: setting the size to 0 discards its pixels. */
function blank(c) { if (c && c.close) c.close(); else if (c && c.getContext) c.width = c.height = 0; else if (c && c.src) c.removeAttribute("src"); }
/** Clear every copy of the eye photos this page holds (and the result too, unless told to keep it). */
function clearPhotos(keepResult = false) {
  job++;
  clearTimeout(photoTimer);
  stopFlash();
  dropBest();
  (live.shots || []).forEach((s) => blank(s.canvas));
  live.shots = []; live.seen = null;
  blank(src); src = null;
  for (const c of [$("editCanvas"), $("overlay"), workCanvas]) { const { width, height } = c; c.width = width; c.height = height; }   // same size, no picture
  EyeTrack.wipe();
  if (tracker) tracker.postMessage({ reset: true });
  $("video").srcObject = null;
  $("editBox").hidden = true; $("gateCard").hidden = true;
  if (keepResult) return;
  $("resultCard").hidden = true;
  for (const id of ["triage", "bars", "quality", "adviceBody"]) $(id).replaceChildren();
}
const photoLater = () => { clearTimeout(photoTimer); if (src) photoTimer = setTimeout(() => { clearPhotos(true); $("photoNote").textContent = "Photo deleted from this page after 5 minutes."; }, PHOTO_MS); };
document.addEventListener("pointerdown", photoLater, { passive: true });
$("btnDelete").onclick = () => { stopCamera(); clearPhotos(); $("deleted").hidden = false; $("capture").scrollIntoView({ behavior: "smooth", block: "start" }); };
window.addEventListener("pagehide", () => { stopCamera(); clearPhotos(); });
document.addEventListener("visibilitychange", () => {
  document.body.classList.toggle("away", document.hidden);        // keeps the eye out of the phone's app-switcher picture
  if (document.hidden && stream) { stopCamera(); clearPhotos(); } // never film in the background
});
/** Download everything needed, so the check can be done with the internet switched off. */
$("btnOffline").onclick = async () => {
  const b = $("btnOffline"), say = $("offlineNote");
  b.disabled = true; say.textContent = "Downloading (about 30 MB)…";
  try {
    await loadModel(); getTracker();
    say.textContent = "Ready. Turn on airplane mode, keep this page open, then take the photo. It still works, because nothing needs to be sent.";
  } catch (e) { say.textContent = "The download didn't finish. Check your internet connection and try again."; b.disabled = false; }
};

/* ---------------- upload + crop editor ---------------- */
const UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];
const UPLOAD_MAX_BYTES = 30 * 1024 * 1024, UPLOAD_MAX_SIDE = 4096;
$("file").onchange = (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  if (f.type && !UPLOAD_TYPES.includes(f.type)) { alert("Please choose a JPEG, PNG, WebP or HEIC photo."); return; }
  if (f.size > UPLOAD_MAX_BYTES) { alert("That file is too large (over 30 MB). Please choose a normal phone photo."); return; }
  const url = URL.createObjectURL(f);
  const img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(url);
    if (!img.naturalWidth || !img.naturalHeight) { alert("That photo couldn't be read."); return; }
    startEdit(shrink(img));
  };
  img.onerror = () => { URL.revokeObjectURL(url); alert("That file couldn't be opened as a photo. If it's HEIC, try sending it as JPEG."); };
  img.src = url;
  live.lastSrc = "upload";
  Sound.unlock();
  loadModel().catch(console.error);
};
/** Very large photos are scaled down (long side 4096 px) so a phone doesn't run out of memory. */
function shrink(img) {
  const w = img.naturalWidth, h = img.naturalHeight, k = UPLOAD_MAX_SIDE / Math.max(w, h);
  if (k >= 1) return img;
  const c = document.createElement("canvas");
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return c;
}
function startEdit(img) {
  if (src && src !== img) blank(src);
  src = img;
  photoLater();
  $("photoNote").textContent = ""; $("deleted").hidden = true;
  view.zoom = 1; view.ox = 0; view.oy = 0;
  live.eyeSeen = false;          // set only when the live camera was sure it was following an eye
  const found = autoCentre();
  $("zoom").value = view.zoom;
  $("editHint").textContent = found
    ? "Centred on the eye automatically. Drag or zoom if the circle isn't on the cornea."
    : "Couldn't find the eye automatically. Drag and zoom so the cornea just fills the circle.";
  $("editBox").hidden = false;
  $("resultCard").hidden = true;
  $("gateCard").hidden = true;
  draw();
  $("editBox").scrollIntoView({ behavior: "smooth", block: "start" });
}
/** Find the cornea in the whole photo and frame it the way the model was trained (cornea ≈ 74% of the square). */
function autoCentre() {
  const side = Math.max(src.width, src.height);
  const sx = (src.width - side) / 2, sy = (src.height - side) / 2;
  let d = EyeTrack.detectMulti(src, sx, sy, side, "grid").d;
  if (!d.found) return false;
  // refine on a tighter square around the first estimate
  const s2 = Math.min(side, d.r * side * 4), cx = sx + d.x * side, cy = sy + d.y * side;
  EyeTrack.load(src, cx - s2 / 2, cy - s2 / 2, s2);
  const d2 = EyeTrack.detect(true);
  if (d2.found && Math.abs(d2.r * s2 / (d.r * side) - 1) < 0.4) d = { x: (cx - s2 / 2 + d2.x * s2 - sx) / side, y: (cy - s2 / 2 + d2.y * s2 - sy) / side, r: d2.r * s2 / side };
  const rPx = d.r * side;
  view.zoom = Math.min(6, Math.max(0.5, Math.min(src.width, src.height) / (rPx / TARGET_R)));
  view.ox = sx + d.x * side - src.width / 2;
  view.oy = sy + d.y * side - src.height / 2;
  return true;
}
function cropRect() {           // square region of the source shown in the viewer
  const side = Math.min(src.width, src.height) / view.zoom;
  const cx = src.width / 2 + view.ox, cy = src.height / 2 + view.oy;
  return { x: cx - side / 2, y: cy - side / 2, side };
}
function draw() {
  const c = $("editCanvas"), g = c.getContext("2d");
  const r = cropRect();
  g.fillStyle = "#000"; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(src, r.x, r.y, r.side, r.side, 0, 0, c.width, c.height);
}
$("zoom").oninput = (e) => {
  const z = Number(e.target.value);
  if (!isNum(z)) return;
  view.zoom = Math.min(6, Math.max(0.5, z));   // same range as the slider; ignore anything else
  draw();
};
(() => {
  const el = $("editCanvas");
  let drag = null;
  el.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, ox: view.ox, oy: view.oy }; el.setPointerCapture(e.pointerId); });
  el.addEventListener("pointermove", (e) => {
    if (!drag || !src) return;
    const k = cropRect().side / el.getBoundingClientRect().width;
    view.ox = drag.ox - (e.clientX - drag.x) * k;
    view.oy = drag.oy - (e.clientY - drag.y) * k;
    draw();
  });
  el.addEventListener("pointerup", () => (drag = null));
  el.addEventListener("wheel", (e) => {
    e.preventDefault();
    view.zoom = Math.min(6, Math.max(0.5, view.zoom * (e.deltaY < 0 ? 1.08 : 0.93)));
    $("zoom").value = view.zoom; draw();
  }, { passive: false });
})();
$("btnRetake").onclick = () => clearPhotos();

/* ---------------- photo gate: refuse photos the model can't judge ---------------- */
const CORNEA_PX_BLOCK = 180, CORNEA_PX_WARN = 240;  // cornea diameter in original-photo pixels
/** Analyse the crop as the live camera sees an eye (cornea about LIVE_R of the picture), and report in crop units.
 *  The eye check was trained at that scale; a crop where the cornea fills the frame looks "too close" to it. */
function analyseCrop(r) {
  const k = TARGET_R / LIVE_R, side = r.side * k;
  const q = EyeTrack.analyse(src, r.x + r.side / 2 - side / 2, r.y + r.side / 2 - side / 2, side, "grid");
  if (q.found) Object.assign(q, { x: 0.5 + (q.x - 0.5) * k, y: 0.5 + (q.y - 0.5) * k, r: q.r * k });
  q.mean = EyeTrack.load(src, r.x, r.y, r.side);          // brightness of the crop itself, not the wider square
  return q;
}
function checkPhoto() {
  let r = cropRect();
  let q = analyseCrop(r);
  const problems = [], warns = [];
  if (q.found) {
    // if the crop is clearly off, re-frame on the detected cornea so the model sees what it was trained on
    const ratio = q.r / TARGET_R, off = Math.hypot(q.x - 0.5, q.y - 0.5);
    const cornea = 2 * q.r * r.side;
    if (cornea >= CORNEA_PX_BLOCK && (ratio < 0.75 || ratio > 1.35 || off > 0.15)) {
      view.ox += (q.x - 0.5) * r.side;
      view.oy += (q.y - 0.5) * r.side;
      view.zoom = Math.min(6, Math.max(0.5, view.zoom * ratio));
      $("zoom").value = view.zoom;
      draw();
      r = cropRect();
      q = analyseCrop(r);
      warns.push("The crop was re-centred on the cornea automatically.");
    }
  }
  const corneaPx = q.found ? 2 * q.r * r.side : 0;
  if (q.mean < 40) problems.push({ k: "dark", text: "Photo is too dark. Turn on the flashlight and retake." });
  else if (q.mean > 230) problems.push({ k: "bright", text: "Photo is overexposed. Move the phone back a little and retake." });
  if (!q.found) problems.push({ k: "noeye", text: "Can't find the eye. Fill the circle with the coloured part of the eye and retake." });
  else if (!q.eyeLike && !live.eyeSeen) problems.push({ k: "unsure", text: "This may not be a clear photo of an eye. Retake it with the coloured part and the white on both sides in view. Choose 'Analyse anyway' only if it really is an eye." });
  else if (corneaPx < CORNEA_PX_BLOCK) problems.push({ k: "far", text: "Photo is too far away: the eye is too small. Move the phone closer, to about 10 cm, and retake." });
  else if (corneaPx < CORNEA_PX_WARN) warns.push("The eye is quite small in this photo. Move a little closer next time.");
  if (q.found && q.focus < FOCUS_BLOCK) problems.push({ k: "blur", text: "Photo is too blurry. Hold the phone steady, tap to focus and retake." });
  else if (q.found && q.focus < FOCUS_WARN) warns.push("The photo is slightly blurry.");
  if (q.found && q.glare > 0.18) warns.push("Large flash glare on the cornea. Tilt the phone slightly so the reflection moves off the centre.");
  return { problems, warns, q };
}

let pendingWarns = [];
function showGate(problems) {
  const TITLE = { blur: "Photo is too blurry", far: "Photo is too far away", dark: "Photo is too dark",
    bright: "Photo is overexposed", noeye: "Can't find the eye", unsure: "Is this an eye?" };
  $("gateTitle").textContent = problems.length === 1 ? TITLE[problems[0].k]
    : problems.map((p) => TITLE[p.k]).join(" · ");
  setHTML($("gateList"), html`${problems.map((p) => html`<li>${p.text}</li>`)}`);
  $("btnGateAnyway").hidden = !problems.every((p) => p.k === "noeye" || p.k === "unsure");
  $("gateCard").hidden = false;
  $("resultCard").hidden = true;
  $("gateCard").scrollIntoView({ behavior: "smooth", block: "start" });
  Sound.say(problems[0].text, { queue: true });
}
$("btnGateRetake").onclick = () => {
  $("gateCard").hidden = true;
  if (live.lastSrc === "camera") { Sound.unlock("Opening the camera."); startCamera(); }
  else $("file").click();
};
$("btnGateAnyway").onclick = () => { $("gateCard").hidden = true; runModel(pendingWarns.concat(["Analysed despite a failed photo check. Treat this result with extra caution."])); };

/* ---------------- inference ---------------- */
function analyse(shots = null) {
  const chk = checkPhoto();
  pendingWarns = chk.warns.concat(chk.problems.map((p) => p.text));
  if (chk.problems.length) return showGate(chk.problems);
  $("gateCard").hidden = true;
  runModel(chk.warns, shots);
}
$("btnAnalyse").onclick = () => analyse();

/** One crop as model input. */
function toInput(canvas, r, n) {
  const c = document.createElement("canvas");
  c.width = c.height = n;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.fillStyle = "#000"; g.fillRect(0, 0, n, n);
  g.imageSmoothingQuality = "high";
  g.drawImage(canvas, r.x, r.y, r.side, r.side, 0, 0, n, n);
  const px = g.getImageData(0, 0, n, n).data, data = new Float32Array(3 * n * n);
  for (let i = 0; i < n * n; i++) for (let ch = 0; ch < 3; ch++)
    data[ch * n * n + i] = (px[i * 4 + ch] / 255 - meta.mean[ch]) / meta.std[ch];
  return data;
}
/** The same crop, shifted and scaled a little: a real finding doesn't depend on a few pixels of framing. */
const NUDGES = [[0, 0, 1], [0.05, 0.03, 0.9], [-0.05, -0.03, 1.12], [0.03, -0.05, 1.06], [-0.03, 0.05, 0.95]];
const nudge = (r, [dx, dy, k]) => ({ x: r.x + r.side * (dx + (1 - k) / 2), y: r.y + r.side * (dy + (1 - k) / 2), side: r.side * k });
/** Scores of every view, one row per view: each of the photos in two framings, or a single photo in five. */
async function scoreViews(shots) {
  const n = meta.size;
  const views = shots ? shots.flatMap((s, i) => [[s.canvas, s.rect], [s.canvas, nudge(s.rect, NUDGES[1 + i % 4])]])
    : NUDGES.map((k) => [src, nudge(cropRect(), k)]);
  const rows = [];
  for (const [canvas, r] of views) {
    const out = await session.run({ image: new ort.Tensor("float32", toInput(canvas, r, n), [1, 3, n, n]) });
    rows.push(validateProbs(out.probs && out.probs.data, meta.labels.length));
  }
  return rows;
}
/** One answer from all views. "yes": the average passes the threshold and nearly all views agree. "unsure": they don't agree. */
const AGREE_YES = 0.7, AGREE_MAYBE = 0.4;
function combine(rows) {
  const logit = (p) => { const q = Math.min(1 - 1e-5, Math.max(1e-5, p)); return Math.log(q / (1 - q)); };
  return meta.labels.map((l, j) => {
    const t = meta.thresholds[l], p = 1 / (1 + Math.exp(-rows.reduce((a, r) => a + logit(r[j]), 0) / rows.length));
    const agree = rows.filter((r) => r[j] >= t).length / rows.length;
    return { l, p, t, agree, info: COND[l], state: p >= t && agree >= AGREE_YES ? "yes" : p >= t || agree >= AGREE_MAYBE ? "unsure" : "no" };
  });
}
async function runModel(warns, shots = null) {
  const btn = $("btnAnalyse"), mine = job;
  btn.disabled = true;
  setHTML(btn, html`<span class="spinner"></span>Analysing…`);
  try {
    await loadModel();
    if (mine !== job) return;
    const rows = await scoreViews(shots);
    if (mine === job) render(combine(rows), warns, shots ? shots.length : 1, rows.length);
  } catch (e) {
    if (mine !== job) return;               // the photos were cleared while it was working
    if (DEV) console.error(e);
    alert("Could not run the model. Check your internet connection and reload the page.");
  } finally {
    // only the photo on the screen is kept; the others have done their job
    if (shots) shots.forEach((s) => { if (s.canvas !== src) blank(s.canvas); });
    live.shots = [];
    btn.disabled = false;
    btn.textContent = "Analyse";
  }
}

function render(rows, warns, photos, views = 1) {
  // conditions the model hasn't been shown to recognise on phone photos are listed, but never counted as a finding
  const counted = rows.filter((r) => !meta.experimental.includes(r.l));
  rows.forEach((r) => (r.flag = counted.includes(r) && r.state === "yes"));
  const flagged = rows.filter((r) => r.flag).sort((a, b) => LEVEL_RANK[b.info.level] - LEVEL_RANK[a.info.level] || b.p / b.t - a.p / a.t);
  const unsure = counted.filter((r) => r.state === "unsure");
  if (photos === 1) warns = [...warns, "This result comes from a single photo, so it is less reliable than one from the live camera, which uses five."];
  if (live.lastSrc === "camera" && !live.flashFired) warns = [...warns, live.usedScreenFlash
    ? "Lit by the selfie screen flash, which is softer than a real flashlight, so this is less reliable. For the most accurate check, use the rear camera with the flashlight on."
    : "Taken without the flash (the flashlight would not turn on), so it is less reliable. For the most accurate check, use the rear camera with the flashlight on."];
  else if (photos < SHOTS) warns = [...warns, `This result comes from ${photos} photos instead of ${SHOTS}, so it is less reliable. Retake it if you can.`];
  setHTML($("quality"), html`${warns.map((w) => html`<div class="warn">⚠️ ${w}</div>`)}`);

  let cls, head, body;
  if (flagged.length) {
    const top = flagged[0].info.level;
    cls = top === "urgent" ? "urgent" : top === "soon" ? "soon" : "ok";
    head = top === "urgent" ? "Possible corneal infection: see an eye doctor today"
      : top === "soon" ? "Signs worth an eye exam" : "Minor surface findings";
    body = "Possible: " + flagged.map((r) => r.info.name).join(", ") + ". This is a prompt to get the eye checked, not a diagnosis. An eye doctor's examination overrides it.";
  } else if (unsure.length) {
    cls = "unsure"; head = "Not clear enough to say";
    body = "The views of this eye gave different answers, so no result is given. Retake the photo in even light with the eye wide open. If you have symptoms, see an eye doctor whatever this says.";
  } else {
    cls = "ok"; head = "No sign of infection or pterygium found";
    body = "This check misses about one in three, so it does not rule them out. Other conditions are not reliably checked. See an eye doctor if you have symptoms.";
  }
  if (live.lastSrc === "camera") Sound.say(head + ".", { queue: true });
  $("triage").className = "triage " + cls;
  // how the answer was reached, in numbers the patient can check
  const main = flagged[0] || unsure[0], from = photos > 1 ? `${views} views from ${photos} photos` : `${views} views of one photo`;
  const why = main ? `${main.info.name}: seen in ${Math.round(main.agree * views)} of ${from}.` : `Checked ${from}. Neither condition was seen in enough of them.`;
  setHTML($("triage"), html`<h3>${head}</h3><p>${body}</p><p class="why">${why}</p>`);

  const order = [...rows].sort((a, b) => b.flag - a.flag || counted.includes(b) - counted.includes(a) || b.p / b.t - a.p / a.t);
  const pos = (v) => Math.min(100, 100 * Math.sqrt(v));     // sqrt scale keeps small thresholds visible
  setHTML($("bars"), html`${order.map((r) =>
    html`<div class="bar ${r.flag ? "flag" : ""} ${r.info.level === "urgent" ? "urgent" : ""}">
      <div class="name">${r.info.name}${r.flag ? " ●" : ""}${meta.experimental.includes(r.l) ? html` <em>experimental, not counted</em>` : ""}<br><small>${r.info.blurb}</small></div>
      <div class="val">${(100 * r.p).toFixed(0)}%</div>
      <div class="track"><div class="fill"></div><div class="thr" title="threshold"></div></div>
    </div>`)}`);
  // widths set from script, not inline style attributes, so the Content-Security-Policy can forbid inline styles
  $("bars").querySelectorAll(".bar").forEach((el, i) => {
    el.querySelector(".fill").style.width = pos(order[i].p) + "%";
    el.querySelector(".thr").style.left = pos(order[i].t) + "%";
  });
  setHTML($("adviceBody"), html`${flagged.map((r) => html`<p><b>${r.info.name}:</b> ${rich(r.info.advice)}</p>`)}<p><b>Always go the same day if:</b> eye pain, light sensitivity, a white spot on the cornea, discharge, sudden blurred vision, an injury or chemical splash, or redness while wearing contact lenses.</p>`);
  $("resultCard").hidden = false;
  $("resultCard").scrollIntoView({ behavior: "smooth", block: "start" });
}

/* ---------------- static content ---------------- */
setHTML($("condList"), html`${Object.entries(COND).map(([l, c]) => html`<li><b>${c.name}</b>${/^(keratitis|pterygium)$/.test(l) ? "" : " (experimental, not counted)"}: ${c.blurb}</li>`)}`);

(async () => {
  try {
    meta = validateMeta(await fetchJSON("model/model_meta.json?v=3"));
    const rep = await fetchJSON("model/report.json?v=3");
    const m = rep && rep.multi_view_test_phone_sim, s = rep && rep.stage2_test_slitlamp;
    if (!m || !s || !m._any_abnormal) throw new Error("report missing sections");
    const f = (v) => (isNum(v, 0, 1) ? v.toFixed(2) : "–");                 // numbers only, never raw text
    const count = (v) => (Number.isInteger(v) && v >= 0 ? v : "–");
    const rows = meta.labels.map((l) => {
      const a = m[l] || {}, b = s[l] || {};
      return html`<tr><td>${COND[l].name}</td><td>${count(a.n_pos)}</td><td>${f(b.auc)}</td><td>${f(a.auc)}</td><td>${f(a.sensitivity)}</td><td>${f(a.specificity)}</td></tr>`;
    });
    let real = html``;
    try {
      const rc = await fetchJSON("model/real_phone_check.json?v=3"), pc = (v) => (isNum(v, 0, 1) ? Math.round(100 * v) + "%" : "–");
      real = html`<p class="small"><b>Real photos from published articles (${count(rc.photos)} eyes, not used in training this model):</b> of ${count(rc.healthy.eyes)} healthy eyes, ${pc(rc.healthy.flagged)} were wrongly flagged and ${pc(rc.healthy.unclear)} came back as not clear. Pterygium was found in ${pc(rc.pterygium.found)} of tries on ${count(rc.pterygium.eyes)} eyes, corneal infection in ${pc(rc.keratitis.found)} of tries on ${count(rc.keratitis.eyes)} eyes. So about one in three is missed: a clear result never rules out disease. This is a small check, not a clinical trial, and earlier results on these photos helped decide which conditions are counted.</p>`;
    } catch (_) {}
    setHTML($("metrics"), html`<table><caption>Held-out test set (${count(rep.n && rep.n.test)} images not used in training; some may show the same eye or patient as a training image). Sens/Spec at the app's thresholds, on simulated phone photos.</caption>
      <tr><th>Condition</th><th>n</th><th>AUC slit-lamp</th><th>AUC phone-sim</th><th>Sens</th><th>Spec</th></tr>${rows}
      <tr><td><b>Any abnormality</b></td><td></td><td></td><td></td><td>${f(m._any_abnormal.sensitivity)}</td><td>${f(m._any_abnormal.specificity)}</td></tr></table>${real}`);
  } catch (e) {
    $("metrics").textContent = "Test results not available.";
  }
})();
