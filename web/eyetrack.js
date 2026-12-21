/* EyeTrack: finds the cornea (dark disc ringed by brighter sclera) in a frame and measures photo quality.
   Fast radial-symmetry voting: every strong edge whose brightness rises outward votes for a centre one
   radius "inward"; the (centre, radius) with the most circumference support wins. ~10 ms per frame. */
"use strict";
const EyeTrack = (() => {
  const N = 128;
  const IN_PAGE = typeof document !== "undefined";
  const mkCanvas = (w) => { if (!IN_PAGE) return new OffscreenCanvas(w, w); const k = document.createElement("canvas"); k.width = k.height = w; return k; };
  const cv = mkCanvas(N);
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  const gray = new Float32Array(N * N), sat = new Float32Array(N * N), skin = new Float32Array(N * N), tmp = new Float32Array(N * N);
  // vote counts are whole numbers, so integer arrays give the same sums faster
  const acc = new Int32Array(N * N), box = new Int32Array(N * N), hsum = new Int32Array(N * N);
  // mild preference for a central position, worked out once instead of for every pixel at every radius
  const CENTRE = new Float64Array(N * N);
  for (let i = 0; i < N * N; i++) CENTRE[i] = 1 - 0.35 * Math.hypot((i % N) / N - 0.5, ((i / N) | 0) / N - 0.5);

  function blur(a) {               // 3x3 box blur, in place
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = y * N + x, l = x ? i - 1 : i, r = x < N - 1 ? i + 1 : i;
      tmp[i] = (a[l] + a[i] + a[r]) / 3;
    }
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = y * N + x, u = y ? i - N : i, d = y < N - 1 ? i + N : i;
      a[i] = (tmp[u] + tmp[i] + tmp[d]) / 3;
    }
  }

  /** Draw region (sx,sy,side) of src into the N x N work buffer. Returns mean brightness 0..255. */
  function load(src, sx, sy, side, filter) {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, N, N);
    ctx.filter = filter || "none";
    ctx.drawImage(src, sx, sy, side, side, 0, 0, N, N);
    ctx.filter = "none";
    const d = ctx.getImageData(0, 0, N, N).data;
    let s = 0;
    for (let i = 0; i < N * N; i++) {
      const R = d[i * 4], G = d[i * 4 + 1], B = d[i * 4 + 2];
      const v = 0.299 * R + 0.587 * G + 0.114 * B;
      const mx = Math.max(R, G, B);
      gray[i] = v; s += v;
      skin[i] = R > 60 && R - B > 0.18 * R && R - G > 0.06 * R && G >= B * 0.95 ? 1 : 0;   // skin-coloured
      sat[i] = mx > 0 ? (mx - Math.min(R, G, B)) / mx : 0;
    }
    return s / (N * N);
  }

  /** Cornea in the loaded buffer: {x, y, r} as fractions of the region side, conf 0..1. */
  function detect(lenient = false) {
    const g = Float32Array.from(gray);
    // clip flash glare so the specular spot doesn't dominate the edges
    for (let i = 0; i < g.length; i++) if (g[i] > 235) g[i] = 235;
    blur(g); blur(g);
    const ex = [], ey = [], ux = [], uy = [];
    const mags = new Float32Array(N * N);
    const hist = new Uint32Array(256);
    for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) {
      const i = y * N + x;
      const gx = g[i - N + 1] + 2 * g[i + 1] + g[i + N + 1] - g[i - N - 1] - 2 * g[i - 1] - g[i + N - 1];
      const gy = g[i + N - 1] + 2 * g[i + N] + g[i + N + 1] - g[i - N - 1] - 2 * g[i - N] - g[i - N + 1];
      const m = Math.hypot(gx, gy);
      mags[i] = m;
      hist[Math.min(255, m | 0)]++;
    }
    let cum = 0, mt = 255;
    const want = 0.12 * (N - 2) * (N - 2);           // keep the strongest 12% of edges
    for (let k = 255; k >= 0; k--) { cum += hist[k]; if (cum >= want) { mt = k; break; } }
    mt = Math.max(mt, 10);
    for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) {
      const i = y * N + x, m = mags[i];
      if (m < mt) continue;
      // ignore edges of black padding (outside the photo) — it looks like a dark disc
      if (Math.min(gray[i - 2 * N] ?? 255, gray[i + 2 * N] ?? 255, gray[i - 2] ?? 255, gray[i + 2] ?? 255, gray[i]) < 6) continue;
      const gx = g[i - N + 1] + 2 * g[i + 1] + g[i + N + 1] - g[i - N - 1] - 2 * g[i - 1] - g[i + N - 1];
      const gy = g[i + N - 1] + 2 * g[i + N] + g[i + N + 1] - g[i - N - 1] - 2 * g[i - N] - g[i - N + 1];
      ex.push(x); ey.push(y); ux.push(gx / m); uy.push(gy / m);
    }
    const cands = [];
    for (let r = 10; r <= 62; r += 2) {
      let best = { score: 0, x: 0, y: 0, r };
      acc.fill(0);
      for (let k = 0; k < ex.length; k++) {
        const cx = Math.round(ex[k] - r * ux[k]), cy = Math.round(ey[k] - r * uy[k]);
        if (cx >= 0 && cy >= 0 && cx < N && cy < N) acc[cy * N + cx] += 1;
      }
      // 5x5 window sum (tolerates small radius error / ellipse): running sums along rows, then down columns
      for (let y = 0; y < N; y++) {
        const b = y * N;
        let s = acc[b] + acc[b + 1];
        for (let x = 0; x < N; x++) {
          if (x + 2 < N) s += acc[b + x + 2];
          if (x >= 3) s -= acc[b + x - 3];
          hsum[b + x] = s;
        }
      }
      for (let i = 0; i < N; i++) box[i] = hsum[i] + hsum[i + N] + hsum[i + 2 * N];
      for (let y = 1; y < N; y++) {
        const b = y * N, add = y + 2 < N ? (y + 2) * N : -1, sub = y >= 3 ? (y - 3) * N : -1;
        for (let x = 0; x < N; x++) {
          let v = box[b - N + x];
          if (add >= 0) v += hsum[add + x];
          if (sub >= 0) v -= hsum[sub + x];
          box[b + x] = v;
        }
      }
      const circ = 2 * Math.PI * r;
      for (let i = 0; i < N * N; i++) {
        if (box[i] < 6) continue;
        // fraction of circumference supported, mild preference for central position
        const sc = (box[i] / circ) * CENTRE[i];
        if (sc > best.score) best = { score: sc, x: i % N, y: (i / N) | 0, r };
      }
      if (best.score > 0) cands.push(best);
    }
    // re-rank: the cornea is a dark disc with bright sclera on BOTH sides (the pupil has iris beside it)
    let top = null;
    for (const c of cands) {
      const inside = ringMean(c.x, c.y, 0.3 * c.r, 0.85 * c.r, false);
      const outside = ringMean(c.x, c.y, 1.12 * c.r, 1.5 * c.r, true);
      c.contrast = (outside - inside) / 255;
      c.outside = outside;
      c.outsideSat = ringMean(c.x, c.y, 1.12 * c.r, 1.5 * c.r, true, sat);
      // sclera beside a cornea is bright and near-white under flash; iris beside a pupil is darker or coloured
      const scleraOk = (outside > 105 ? 1 : outside > 80 ? 0.5 : 0.15) * (c.outsideSat < 0.4 ? 1 : c.outsideSat < 0.5 ? 0.5 : 0.2);
      c.final = Math.min(c.score, 0.8) * Math.max(0, c.contrast) * (0.7 + 0.6 * c.r / 62) * scleraOk;
      if (!top || c.final > top.final) top = c;
    }
    if (!top) return { found: false, conf: 0 };
    // pupil-vs-iris: if a clearly larger, roughly concentric disc is also well supported, it's the cornea
    for (const c of cands) {
      if (c.r >= 1.5 * top.r && Math.hypot(c.x - top.x, c.y - top.y) < 0.35 * c.r &&
          c.score > 0.45 * top.score && c.contrast > 0.05) top = c;
    }
    let conf = Math.max(0, Math.min(1, top.final * 8));
    // hard requirements measured on real phone photos: cornea vs sclera contrast >= 0.18, sclera >= 100
    const scleraBeside = top.contrast >= 0.18 && top.outside >= 100;
    if (!scleraBeside) conf = Math.min(conf, 0.25);
    // fingers, knuckles and the gaps between them also have dark/bright edges: reject anything not built like an eye
    // (lenient: keep the position but report eyeLike = false, so the app can ask the user instead)
    const eyeLike = conf > 0.3 && looksLikeEye(top);
    if (conf > 0.3 && !eyeLike && !lenient) conf = 0.2;
    // too close: no sclera anywhere near the centre and the frame is mostly iris-coloured
    let tooClose = false;
    if (conf <= 0.3) {
      const centre = ringMean(N / 2, N / 2, 0, 0.45 * N, false);
      const edge = ringMean(N / 2, N / 2, 0.45 * N, 0.7 * N, true);
      tooClose = (centre < 125 && edge < 130 && edge > 25) || (top.contrast > 0.08 && top.outside < 100 && top.outside > 40);
      // a frame full of skin is a hand or a cheek, not an eye held too close
      if (tooClose && ringMean(N / 2, N / 2, 0, 0.7 * N, false, skin) > SKIN_FRAME) tooClose = false;
    }
    return { found: conf > 0.3, eyeLike, conf, x: top.x / N, y: top.y / N, r: top.r / N, contrast: top.contrast,
             support: top.score, outside: top.outside, tooClose };
  }

  const SKIN_FRAME = 0.6;

  /** Is this dark disc built like a cornea? Limits were set on real phone eye photos against fingers, skin and
   *  round objects: it must be darker than its surroundings almost all the way round (a finger or a gap between
   *  fingers is only darker on two sides), have brighter white on BOTH sides, not be skin-coloured or pale,
   *  and contain detail (pupil, iris, flash reflection) rather than one flat colour. */
  function looksLikeEye(c) {
    const at = (a, q) => {
      const x = Math.round(c.x + q * c.r * Math.cos(a)), y = Math.round(c.y + q * c.r * Math.sin(a));
      return x < 0 || y < 0 || x >= N || y >= N ? NaN : gray[y * N + x];
    };
    let seen = 0, ok = 0;
    for (let k = 0; k < 24; k++) {
      const a = k * Math.PI / 12, step = (at(a, 1.2) + at(a, 1.3) - at(a, 0.7) - at(a, 0.8)) / 2;
      if (Number.isNaN(step)) continue;
      seen++; if (step > 10) ok++;
    }
    if (seen < 8 || ok / seen < 0.78) return false;
    const inside = ringMean(c.x, c.y, 0.3 * c.r, 0.85 * c.r, false);
    if (inside > 110 || ringMean(c.x, c.y, 0, 0.85 * c.r, false, skin) > 0.85) return false;
    for (const dir of [-1, 1]) {
      let s = 0, n = 0;
      const R = Math.ceil(1.5 * c.r);
      for (let dy = -R; dy <= R; dy++) for (let dx = 1; dx <= R; dx++) {
        const d = Math.hypot(dx, dy), x = c.x + dir * dx, y = c.y + dy;
        if (d < 1.12 * c.r || d > 1.5 * c.r || Math.abs(dy) > dx * 0.6 || x < 0 || y < 0 || x >= N || y >= N) continue;
        s += gray[y * N + x]; n++;
      }
      if (!n || s / n - inside < 20) return false;
    }
    let s = 0, s2 = 0, n = 0;
    const R = Math.ceil(0.85 * c.r);
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const x = c.x + dx, y = c.y + dy;
      if (Math.hypot(dx, dy) > 0.85 * c.r || x < 0 || y < 0 || x >= N || y >= N) continue;
      const v = gray[y * N + x]; s += v; s2 += v * v; n++;
    }
    return Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2)) >= 12;
  }

  function ringMean(cx, cy, r0, r1, sidesOnly, buf = gray) {
    let s = 0, n = 0;
    const R = Math.ceil(r1), a2 = r0 * r0, b2 = r1 * r1;
    // only rows and columns inside the picture, and squared distances (no square roots): same result, far faster
    const y0 = Math.max(-R, -cy), y1 = Math.min(R, N - 1 - cy), x0 = Math.max(-R, -cx), x1 = Math.min(R, N - 1 - cx);
    for (let dy = y0; dy <= y1; dy++) {
      const row = (cy + dy) * N + cx, dy2 = dy * dy, ady = Math.abs(dy);
      for (let dx = x0; dx <= x1; dx++) {
        const d2 = dx * dx + dy2;
        if (d2 < a2 || d2 > b2) continue;
        if (sidesOnly && ady > Math.abs(dx) * 0.6) continue;   // sclera is left/right of cornea
        s += buf[row + dx]; n++;
      }
    }
    return n ? s / n : 0;
  }

  /** Laplacian variance inside a disc (fractions of side): higher = sharper. Uses the raw buffer. */
  function sharpness(cxf = 0.5, cyf = 0.5, rf = 0.37) {
    let s = 0, s2 = 0, n = 0;
    const cx = cxf * N, cy = cyf * N, rr = (rf * N) ** 2;
    for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > rr) continue;
      const i = y * N + x;
      const v = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - N] - gray[i + N];
      s += v; s2 += v * v; n++;
    }
    return n ? s2 / n - (s / n) ** 2 : 0;
  }

  function glare(cxf = 0.5, cyf = 0.5, rf = 0.37) {
    let g = 0, n = 0;
    const cx = cxf * N, cy = cyf * N, rr = (rf * N) ** 2;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > rr) continue;
      n++; if (gray[y * N + x] > 248) g++;
    }
    return n ? g / n : 0;
  }

  /** Focus of the cornea itself: re-sample a square of 2.4 x radius around the detection (so the measure
   *  is relative to the eye's size, not the frame), return Laplacian variance. d is in fractions of side. */
  function focus(src, sx, sy, side, d, filter) {
    const r = (d && d.found ? d.r : 0.3) * side, cx = sx + (d && d.found ? d.x : 0.5) * side, cy = sy + (d && d.found ? d.y : 0.5) * side;
    const s = 2.4 * r;
    load(src, cx - s / 2, cy - s / 2, s, filter);
    return sharpness(0.5, 0.5, 0.42);
  }

  /** Detect in a region; if nothing is found, look again in sub-squares for a small (far-away) eye.
   *  tiles: "centre" (live camera: user aims roughly) or "grid" (uploads: eye can be anywhere). */
  let altSize = false;
  function detectMulti(src, sx, sy, side, tiles = "centre") {
    // An uploaded photo may be an unusual or badly infected eye, so a doubtful match is kept (eyeLike = false)
    // and used only if nothing better turns up. The live camera must be sure before it gives directions.
    const lenient = tiles === "grid";
    const mean = load(src, sx, sy, side);
    const d = detect(lenient);
    const gl = d.found ? glare(d.x, d.y, d.r) : glare();
    if (d.found && d.eyeLike) return { d, mean, gl };
    let doubtful = d.found ? { d, mean, gl } : null;
    const subs = tiles === "grid"
      ? [[0.5, 0.5], [0.3, 0.3], [0.7, 0.3], [0.3, 0.7], [0.7, 0.7], [0.5, 0.3], [0.5, 0.7], [0.3, 0.5], [0.7, 0.5]]
      : [[0.5, 0.5]];
    // live camera: try one size of sub-square per frame, alternating, so a frame with no eye costs 2 searches, not 3
    const sizes = lenient ? [0.45, 0.25] : [(altSize = !altSize) ? 0.45 : 0.25];
    for (const k of sizes) {
      for (const [cx, cy] of subs) {
        const s = side * k, x0 = sx + cx * side - s / 2, y0 = sy + cy * side - s / 2;
        load(src, x0, y0, s);
        const e = detect(lenient);
        if (e.found) {
          const g2 = glare(e.x, e.y, e.r);
          const hit = { d: { ...e, x: (x0 - sx + e.x * s) / side, y: (y0 - sy + e.y * s) / side, r: e.r * s / side, small: true }, mean, gl: g2 };
          if (e.eyeLike) return hit;
          doubtful = doubtful || hit;
        }
      }
    }
    return doubtful || { d, mean, gl };
  }

  /** How much the picture changed since the last call (mean brightness change, 0-255, on a 32 x 32 thumbnail). */
  const M = 32, mcv = mkCanvas(M), mctx = mcv.getContext("2d", { willReadFrequently: true });
  let prevThumb = null;
  function motion(src, sx, sy, side) {
    mctx.drawImage(src, sx, sy, side, side, 0, 0, M, M);
    const d = mctx.getImageData(0, 0, M, M).data, t = new Float32Array(M * M);
    let diff = 0;
    for (let i = 0; i < M * M; i++) {
      t[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
      if (prevThumb) diff += Math.abs(t[i] - prevThumb[i]);
    }
    const out = prevThumb ? diff / (M * M) : 0;
    prevThumb = t;
    return out;
  }
  function resetMotion() { prevThumb = null; }

  /** Full quality report for a square region of src. */
  function analyse(src, sx, sy, side, tiles) {
    const { d, mean, gl } = detectMulti(src, sx, sy, side, tiles);
    const f = focus(src, sx, sy, side, d);
    return { ...d, mean, glare: gl, focus: f, corneaPx: d.found ? 2 * d.r * side : 0 };
  }

  return { N, load, detect, detectMulti, sharpness, glare, focus, analyse, motion, resetMotion };
})();

/* Run as a background worker (new Worker("eyetrack.js")): the page sends a small ImageBitmap of each camera
   frame and gets the reading back, so the camera view and the page never wait for the analysis. */
if (typeof document === "undefined" && typeof self !== "undefined" && typeof self.postMessage === "function") {
  self.onmessage = (e) => {
    const { id, bmp, reset } = e.data || {};
    if (reset) EyeTrack.resetMotion();
    if (!bmp) return;
    let q;
    try {
      const w = Math.min(bmp.width, bmp.height);
      q = EyeTrack.analyse(bmp, 0, 0, w);
      q.motion = EyeTrack.motion(bmp, 0, 0, w);
    } catch (err) { q = { error: String(err && err.message || err) }; }
    bmp.close();
    self.postMessage({ id, q });
  };
}
