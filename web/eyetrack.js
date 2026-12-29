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
  const gray = new Float32Array(N * N), sat = new Float32Array(N * N), skin = new Float32Array(N * N), redb = new Float32Array(N * N), tmp = new Float32Array(N * N);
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
      redb[i] = (R - B) / 255;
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
    // Score the most likely circles with a small model trained on real eye photos against fingers, skin and objects
    // (train/eye_scorer.py). It replaces fixed rules, which rejected ordinary eyes whose lids cover part of the iris.
    const pool = new Set([...cands].sort((p, q) => q.final - p.final).slice(0, 8));
    for (const c of [...cands].sort((p, q) => q.score - p.score).slice(0, 4)) pool.add(c);
    let best = null;
    const frameMean = ringMean(N / 2, N / 2, 0, 0.75 * N, false);
    for (const c of pool) {
      c.f = features(c, frameMean);
      c.p = scoreEye(c.f);
      if (!best || c.p > best.p) best = c;
    }
    // a larger circle around the same centre that also looks like an eye is the iris; the smaller one is the pupil
    for (const c of pool) {
      if (c.r >= 1.5 * best.r && Math.hypot(c.x - best.x, c.y - best.y) < 0.35 * c.r && c.p >= Math.max(P_DOUBT, 0.5 * best.p)) best = c;
    }
    if (COLLECT) COLLECT.push(...[...pool].map((c) => ({ x: c.x / N, y: c.y / N, r: c.r / N, f: c.f })));
    top = best;
    // Reject a dark hole ringed almost entirely by skin with no colourless sclera on either side:
    // a mole, a nostril, a navel, or a dark object held against the skin. A real eye shows bright,
    // low-colour white (sclera) on at least one side; skin is saturated and orange-red all around.
    const skinSides = ringMean(top.x, top.y, 1.12 * top.r, 1.7 * top.r, true, skin);
    const satL = sideMean(top, sat, -1), satR = sideMean(top, sat, 1);
    const redL = sideMean(top, redb, -1), redR = sideMean(top, redb, 1);
    const satMin = Math.min(satL < 0 ? 9 : satL, satR < 0 ? 9 : satR);
    const redbMin = Math.min(redL < 0 ? 9 : redL, redR < 0 ? 9 : redR);
    const skinHole = lenient && skinSides >= 0.95 && satMin >= 0.25 && redbMin >= 0.15;
    const eyeLike = top.p >= P_EYE && !skinHole;
    let conf = top.p;
    if (!eyeLike && !(lenient && top.p >= P_DOUBT && !skinHole)) conf = Math.min(conf, 0.2);
    // too close: no sclera anywhere near the centre and the frame is mostly iris-coloured
    let tooClose = false;
    if (!eyeLike && conf <= 0.3) {
      const centre = ringMean(N / 2, N / 2, 0, 0.45 * N, false);
      const edge = ringMean(N / 2, N / 2, 0.45 * N, 0.7 * N, true);
      tooClose = (centre < 125 && edge < 130 && edge > 25) || (top.contrast > 0.08 && top.outside < 100 && top.outside > 40);
      // a frame full of skin is a hand or a cheek, not an eye held too close
      if (tooClose && ringMean(N / 2, N / 2, 0, 0.7 * N, false, skin) > SKIN_FRAME) tooClose = false;
    }
    return { found: (eyeLike || (lenient && top.p >= P_DOUBT)) && !skinHole, eyeLike, conf, p: top.p, x: top.x / N, y: top.y / N, r: top.r / N, contrast: top.contrast,
             support: top.score, outside: top.outside, tooClose };
  }

  const SKIN_FRAME = 0.6;

  /** Measurements of one candidate circle (all scaled to roughly 0..1) for the eye scorer. */
  function sideMean(c, buf, dir) {             // left (-1) or right (+1) of the circle, where the white of the eye is
    let s = 0, n = 0;
    const R = Math.ceil(1.5 * c.r), a2 = (1.12 * c.r) ** 2, b2 = (1.5 * c.r) ** 2;
    for (let dy = -R; dy <= R; dy++) for (let dx = 1; dx <= R; dx++) {
      const d2 = dx * dx + dy * dy, x = c.x + dir * dx, y = c.y + dy;
      if (d2 < a2 || d2 > b2 || Math.abs(dy) > dx * 0.6 || x < 0 || y < 0 || x >= N || y >= N) continue;
      s += buf[y * N + x]; n++;
    }
    return n ? s / n : -1;
  }
  function bandMean(c, dir) {             // a band just above (dir -1) or below (+1) the circle
    let s = 0, n = 0;
    const y0 = Math.round(c.y + dir * 1.15 * c.r), y1 = Math.round(c.y + dir * 1.6 * c.r);
    for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) for (let x = Math.round(c.x - 0.7 * c.r); x <= c.x + 0.7 * c.r; x++) {
      if (x < 0 || y < 0 || x >= N || y >= N) continue;
      s += gray[y * N + x]; n++;
    }
    return n ? s / n : 128;
  }
  function darkest(c) {                   // darkest 3x3 average within the inner half of the circle
    let m = 255;
    const R = Math.max(1, Math.floor(0.5 * c.r));
    for (let dy = -R; dy <= R; dy += 2) for (let dx = -R; dx <= R; dx += 2) {
      const x = c.x + dx, y = c.y + dy;
      if (dx * dx + dy * dy > R * R || x < 1 || y < 1 || x >= N - 1 || y >= N - 1) continue;
      const i = y * N + x, v = (gray[i] + gray[i - 1] + gray[i + 1] + gray[i - N] + gray[i + N]) / 5;
      if (v < m) m = v;
    }
    return m;
  }
  function features(c, frameMean) {
    const at = (a, q) => {
      const x = Math.round(c.x + q * c.r * Math.cos(a)), y = Math.round(c.y + q * c.r * Math.sin(a));
      return x < 0 || y < 0 || x >= N || y >= N ? NaN : gray[y * N + x];
    };
    let seen = 0, ok = 0, seenLR = 0, okLR = 0;
    for (let k = 0; k < 24; k++) {
      const a = k * Math.PI / 12, step = (at(a, 1.2) + at(a, 1.3) - at(a, 0.7) - at(a, 0.8)) / 2;
      if (Number.isNaN(step)) continue;
      const lr = Math.abs(Math.cos(a)) > 0.7;
      seen++; if (step > 10) ok++;
      if (lr) { seenLR++; if (step > 10) okLR++; }
    }
    const inside = ringMean(c.x, c.y, 0.3 * c.r, 0.85 * c.r, false);
    const l = sideMean(c, gray, -1), r = sideMean(c, gray, 1);
    const lo = Math.min(l, r), hi = Math.max(l, r);
    let s = 0, s2 = 0, n = 0;
    const R = Math.ceil(0.85 * c.r), r2 = (0.85 * c.r) ** 2;
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const x = c.x + dx, y = c.y + dy;
      if (dx * dx + dy * dy > r2 || x < 0 || y < 0 || x >= N || y >= N) continue;
      const v = gray[y * N + x]; s += v; s2 += v * v; n++;
    }
    const sd = n ? Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2)) : 0;
    const sl = sideMean(c, skin, -1), sr = sideMean(c, skin, 1);
    return [
      Math.min(c.score, 3) / 3, c.contrast, c.outside / 255, c.outsideSat, inside / 255,
      seen ? ok / seen : 0, seenLR ? okLR / seenLR : 0, ringMean(c.x, c.y, 0, 0.85 * c.r, false, skin),
      lo < 0 ? -0.2 : (lo - inside) / 255, lo < 0 ? 0 : lo / Math.max(1, hi), sd / 64,
      (ringMean(c.x, c.y, 0.5 * c.r, 0.85 * c.r, false) - ringMean(c.x, c.y, 0, 0.4 * c.r, false)) / 255,
      c.r / N, Math.min(sl < 0 ? 1 : sl, sr < 0 ? 1 : sr), ringMean(c.x, c.y, 0.3 * c.r, 0.85 * c.r, false, sat),
      frameMean / 255, seen / 24,
      // whiteness of the whites: the less colourful side, and how bright it is against the whole picture
      Math.min(sideMean(c, sat, -1) < 0 ? 1 : sideMean(c, sat, -1), sideMean(c, sat, 1) < 0 ? 1 : sideMean(c, sat, 1)),
      lo < 0 ? 0 : (lo - frameMean) / 255,
      // eyelids above and below versus the cornea; a gap between fingers stays dark above and below
      (bandMean(c, -1) - inside) / 255, (bandMean(c, 1) - inside) / 255,
      // darkest spot inside (pupil) against the cornea's average
      (inside - darkest(c)) / 255,
      // colour: cornea (iris) against the whites, red minus blue
      ringMean(c.x, c.y, 0.3 * c.r, 0.85 * c.r, false, redb) - Math.max(sideMean(c, redb, -1), sideMean(c, redb, 1)),
    ];
  }
  // Eye scorer: a small neural network (23 inputs, 32 hidden units). Weights come from train/eye_scorer.py.
  // On photos it never saw, at P_EYE: the true circle accepted 72% of the time, a wrong circle on an eye 9%, hands and objects 0.06%.
  const SCORER = {"mu":[0.2577,0.21422,0.5407,0.24314,0.32648,0.64706,0.66411,0.36456,0.05454,0.59199,0.48795,0.02729,0.18966,0.28821,0.32409,0.50066,0.86757,0.18888,-0.06077,0.17517,0.19147,0.16159,-0.06064],"sd":[0.19951,0.15377,0.18133,0.16038,0.17867,0.23909,0.26333,0.34726,0.17297,0.34791,0.28866,0.09413,0.09649,0.37006,0.18868,0.17856,0.21075,0.1545,0.13664,0.18115,0.1765,0.12386,0.10633],"w1":[[-0.03475,0.1877,0.02493,-0.13315,0.05882,0.27714,-0.1685,-0.24497,0.06853,-0.08964,-0.19235,0.65488,-0.01882,-0.10416,0.12061,-0.25863,0.39071,0.2123,-0.27829,0.14225,0.2104,0.1771,0.06671],[-0.07005,-0.07089,0.17798,-0.33998,0.23547,0.05797,0.43776,-0.12822,0.02458,0.32091,-0.14227,0.29923,-0.37698,-0.3088,0.18222,-0.09863,0.10688,-0.57481,0.32413,0.00074,0.13746,-0.00856,-0.14925],[0.05641,-0.35738,0.17179,0.1227,0.25548,0.23425,0.46524,0.20295,0.06111,-0.1405,-0.6405,0.21296,0.11845,0.29473,-0.27542,-0.16531,0.27288,0.21847,-0.27016,0.03886,-0.01076,-0.16403,-0.30803],[0.22731,0.28188,-0.26287,0.03357,-0.3229,0.06079,0.09722,-0.41349,-0.01479,-0.25562,-0.11012,0.1887,-0.71547,-0.06284,0.63437,-0.14462,0.20681,0.17836,0.20582,0.03503,-0.05438,-0.27467,-0.17348],[-0.21658,0.14858,0.01824,0.04882,-0.36359,0.2915,-0.0498,0.75976,0.19384,0.61783,0.11207,-0.29631,0.34044,0.21983,-0.0064,0.16314,0.08915,-0.09634,-0.11643,0.41976,0.04748,-0.05774,-0.22582],[-0.05614,0.40296,-0.09916,-0.18622,-0.38343,-0.1328,0.27038,-0.04531,-0.17356,-0.15262,0.2124,-0.3211,-0.10784,0.81764,-0.41073,0.26631,-0.5096,-0.45483,-0.14738,0.24737,-0.7313,0.21236,0.48857],[0.52636,0.21332,0.07773,0.38565,-0.11071,-0.10898,-0.04033,-0.09662,0.1325,-0.16667,0.39791,-0.62695,0.15213,0.24351,-0.05124,-0.35536,0.48539,0.34196,0.40162,-0.07389,-0.23235,-0.02608,-0.35247],[-0.0731,-0.33077,-0.00577,0.22198,0.39889,0.14389,0.42859,-0.5713,-0.25937,-0.26196,0.22999,0.13791,-0.57244,-0.56685,-0.31886,0.09593,-0.22904,-0.03157,-0.11,0.02233,0.13292,-0.13752,-0.31133],[0.20559,0.18718,0.39709,0.40258,0.14813,-0.30903,0.06557,0.28829,0.1957,-0.14011,-0.49801,-0.1062,0.38496,-0.02363,0.51611,0.33127,-0.2399,0.08714,-0.08068,-0.03941,0.09471,-0.67295,0.20897],[-1.0097,-0.0246,-0.01082,0.0433,-0.0359,-0.28985,0.63061,-0.67586,0.31637,0.00159,-0.21776,-0.2279,-0.51912,-1.0003,-0.04934,-0.05996,-0.59591,-0.10869,0.05365,0.13265,-0.03602,0.89642,0.50665],[0.38338,0.20963,0.12912,-0.43203,-0.03905,0.21217,0.3258,-0.56618,-0.03582,0.00619,0.10382,-0.3018,0.07344,0.1032,-0.44083,-0.26988,0.2167,0.20672,-0.24256,-0.27388,-0.24922,-0.26653,-0.32108],[-0.10511,-0.27486,-0.40742,-0.20453,-0.19719,-0.10321,-0.62561,-0.48654,-0.14255,0.17945,0.13263,0.05371,-0.14797,-0.24289,-0.10692,-0.04519,0.4019,-0.72177,-0.47857,0.30253,0.46029,0.64245,-0.08259],[-0.07613,-0.18481,-0.17505,-0.25488,0.24959,0.13846,-0.35902,0.03185,-0.50893,-0.34042,-0.17792,0.15913,-0.38913,-0.08471,0.10522,0.28717,-0.62266,0.0363,-0.34674,0.17056,-0.24863,-0.48587,-0.16304],[-0.25513,-0.17278,-0.19129,0.21588,0.17818,-0.11197,-0.25762,-0.02492,0.07565,0.18354,0.94275,-0.04516,-0.55951,-0.49654,0.13097,0.0785,0.24162,-0.22366,0.1683,0.67556,-0.34207,0.12584,0.06916],[-0.37992,-0.02837,-0.12951,-0.16939,-0.16498,0.39847,0.21278,-0.13556,0.44731,0.19823,-0.03243,0.58023,-0.25493,-0.0986,0.22034,0.01981,0.13976,0.1105,0.12784,-0.06982,0.01292,-0.28418,-0.19188],[-0.02361,-0.18833,-0.21127,0.31522,0.10894,-0.59304,-0.19161,0.15622,0.07944,-0.46089,0.59867,0.20481,-0.25504,0.17587,0.45089,-0.49441,0.75548,0.05682,0.09486,0.02663,-0.19556,0.54098,0.12217],[-1.38784,-0.11305,-0.10557,0.03358,0.09721,-0.19101,-0.06908,0.22994,-0.04307,0.0931,0.25994,-0.44272,0.05425,-0.0934,-0.06481,0.03988,-0.67525,0.2599,0.50273,0.20099,-0.07909,0.13346,0.14272],[0.32097,0.1312,-0.1343,-0.23691,-0.21247,-0.00586,-0.03001,-0.82835,-0.00547,-0.45814,0.39198,-0.10095,0.26003,0.5385,-0.23891,-0.1445,-0.13775,-0.29945,-0.31346,0.19311,-0.36459,-0.1502,0.06234],[0.09597,0.40689,-0.46715,-0.15172,-0.79913,-0.25252,0.50733,0.07597,-0.01298,-0.53712,0.29231,0.50197,-0.00826,-0.25624,-0.24217,-0.34071,-0.06963,0.02415,-0.12717,-0.02669,0.01758,-0.27068,-0.4559],[-0.1949,-0.33361,-0.06341,-0.30625,0.32101,-0.34971,-0.38703,-0.47171,-0.11329,-0.31146,0.02178,0.17602,0.33986,0.23063,0.1629,0.15201,-0.17384,0.1333,0.09822,0.03242,0.46867,-0.12638,0.00899],[0.16768,0.44667,-0.31468,0.04145,-0.66928,-0.08162,-0.17415,0.40349,0.42254,0.20562,-0.07721,0.33507,0.84233,0.13076,0.08176,-0.09782,0.19118,-0.13701,-0.19087,-1.0131,0.13765,0.02214,-0.15112],[-0.36264,-0.47558,-0.4671,0.13468,0.07088,-0.33729,0.18531,-0.10161,0.15733,-0.32419,-0.01011,0.49983,-0.4024,0.03801,-0.68814,-0.12545,0.0902,0.28616,0.03137,-0.28983,0.92207,0.71663,0.11951],[0.17748,0.03436,0.14727,0.07143,0.01024,0.02677,0.1038,0.1511,0.39889,0.15007,0.42438,-0.42784,-0.17015,-0.24946,0.10267,-0.14812,-0.02317,-0.03286,0.65498,-0.61242,-0.30078,-0.14798,0.64984],[-0.33103,0.03717,-0.10934,0.06852,0.05002,-0.13392,0.16062,-0.4336,0.27132,0.27606,-0.50719,-0.07507,-1.17149,-0.02677,0.23845,0.27546,-0.71532,-0.23011,0.16777,0.02472,-0.14455,-0.40196,0.31727],[-0.13092,0.27713,0.11171,0.03652,-0.27891,0.31504,-0.14626,-0.25775,0.05865,-0.10542,0.04853,0.82763,-0.32278,-0.10083,-0.05279,-0.13251,0.31719,0.18397,-0.19394,-0.15146,0.05161,0.18227,0.19474],[-0.02129,-0.04156,0.34777,0.05245,0.10492,0.16948,-0.28232,0.25781,0.11243,-0.16828,-0.26235,0.21098,-1.20097,-0.04813,0.15568,-0.0362,0.157,0.33858,0.27365,0.14727,-0.06792,-0.32001,-0.00727],[0.25078,-0.66796,-0.72635,0.08604,-0.24495,-0.06312,0.03328,-0.19142,-0.06835,0.55507,0.17107,-0.02295,-0.21128,0.31144,0.28318,0.05677,-0.2423,0.07254,-0.11729,0.27545,0.27646,-0.05979,0.123],[0.26629,-0.01647,0.07974,0.05989,0.03089,0.08824,0.01206,0.08329,-0.07359,0.04402,-0.21954,0.18265,0.16206,0.03168,-0.00582,-0.2742,0.31299,-0.13554,-0.2267,0.054,0.09218,-0.00344,-0.01826],[-0.06639,-0.48694,-0.14204,-0.36466,0.49914,-0.33138,0.09066,0.47686,-0.18665,-0.25698,-0.06643,0.00514,-0.44806,-0.7972,0.01533,0.05662,-0.17174,-0.26875,0.24023,0.15953,0.57345,0.33948,0.05601],[-0.57712,-0.12809,0.05205,-0.01803,-0.07357,-0.31792,0.30293,0.08218,-0.01133,-0.12117,0.5838,-0.42413,-0.76598,-0.11007,0.15755,0.00068,0.12542,-0.09449,0.1582,0.1447,0.25563,0.54315,-0.07913],[-0.46751,0.26648,-0.21107,0.13393,-0.37587,-0.12096,-0.12875,0.39712,0.44162,0.28592,0.13657,0.36378,-0.2422,0.10588,0.31241,-0.04186,0.02299,0.50727,-0.19926,0.11,0.10491,-0.6089,-0.22629],[-0.12959,0.24726,-0.02002,0.36372,-0.4041,-0.54915,0.23297,-0.3627,0.20184,0.39221,-0.33071,-0.34707,-0.89518,0.58343,-0.16536,-0.14445,-0.38898,-0.13932,-0.0223,-0.35482,-0.19705,-0.75277,0.36948]],"b1":[0.39443,0.59607,0.46814,-0.05781,0.19662,0.11378,-0.46047,-0.35848,0.57712,-0.02321,0.74464,0.19475,-0.04814,0.42757,-0.02459,0.61492,0.21721,0.08953,-0.20018,0.34135,-0.10993,-0.26722,-0.2174,-0.15575,0.52794,-0.04672,-0.33424,0.47727,0.0139,0.41317,0.49137,0.29536],"w2":[0.72812,0.66383,0.67217,-0.78056,-0.75106,-1.64299,0.96416,-1.12952,0.82114,-1.74103,0.89516,1.02594,-0.90752,-1.00772,0.6935,0.9663,-1.28386,-1.14039,-1.00186,-0.86808,-1.2085,-1.70347,0.94805,-1.39297,0.67674,-1.02647,0.91894,0.43791,-1.17699,-1.07174,-0.7792,-1.19366],"b2":-0.25622};
  const P_EYE = 0.5, P_DOUBT = 0.25, P_AWAY = 0.8;
  function scoreEye(f) {
    if (!SCORER.w1) return 0;
    const z = f.map((v, i) => (v - SCORER.mu[i]) / SCORER.sd[i]);
    let o = SCORER.b2;
    for (let j = 0; j < SCORER.b1.length; j++) {
      let h = SCORER.b1[j];
      for (let i = 0; i < z.length; i++) h += SCORER.w1[j][i] * z[i];
      o += SCORER.w2[j] * Math.max(0, h);
    }
    return 1 / (1 + Math.exp(-o));
  }
  let COLLECT = null;                       // training only: collects candidate measurements
  function collect(on) { COLLECT = on ? [] : null; }
  function collected() { const c = COLLECT; COLLECT = COLLECT ? [] : null; return c; }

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

  /** Search one sub-square (centre cx, cy and size k as fractions of the picture); the answer is in picture fractions. */
  function look(src, sx, sy, side, cx, cy, k, lenient) {
    const s = side * k, x0 = sx + cx * side - s / 2, y0 = sy + cy * side - s / 2;
    load(src, x0, y0, s);
    const e = detect(lenient);
    if (e.x === undefined) return { d: e, gl: 0 };
    return { d: { ...e, tooClose: false, x: (x0 - sx + e.x * s) / side, y: (y0 - sy + e.y * s) / side, r: e.r * s / side, small: true },
             gl: glare(e.x, e.y, 0.8 * e.r) };
  }
  /** Live camera, nothing found in the whole picture: an eye that is small or off to one side needs a closer look.
   *  Two looks per frame keep it fast. The first goes back to where an eye (or a likely one) was last noticed; the
   *  others work through the picture over a few frames. */
  const TILES = [[0.5, 0.5, 0.45], [0.5, 0.5, 0.25], [0.35, 0.4, 0.45], [0.65, 0.6, 0.45], [0.5, 0.5, 0.45], [0.65, 0.4, 0.45], [0.35, 0.6, 0.45]];
  let hint = null, turn = 0;
  function resetSearch() { hint = null; turn = 0; }
  function searchLive(src, sx, sy, side, whole) {
    let best = whole;
    for (let n = 0; n < 2; n++) {
      const [cx, cy, k] = !n && hint ? [hint.x, hint.y, Math.min(0.6, Math.max(0.2, 5 * hint.r))] : TILES[turn++ % TILES.length];
      const hit = look(src, sx, sy, side, cx, cy, k, false);
      hit.mean = whole.mean;
      // the middle of the picture, or a spot where an eye was just seen, is trusted as usual; elsewhere, hands and
      // objects turn up far more often than eyes, so the match must be much surer
      const trusted = !n && hint ? hint.sure : cx === 0.5 && cy === 0.5;
      if (hit.d.found && !trusted && hit.d.p < P_AWAY) hit.d = { ...hit.d, found: false, eyeLike: false };
      if (hit.d.found) { hint = { x: hit.d.x, y: hit.d.y, r: hit.d.r, misses: 0, sure: true }; return hit; }
      if ((hit.d.p || 0) > (best.d.p || 0)) best = { ...hit, d: { ...hit.d, tooClose: whole.d.tooClose } };
    }
    if (best.d.p >= P_DOUBT) hint = { x: best.d.x, y: best.d.y, r: best.d.r, misses: 0, sure: false };
    else if (hint && ++hint.misses > 3) hint = null;
    return best;
  }

  /** Detect in a region; if nothing is found, look again in sub-squares for a small (far-away) eye.
   *  tiles: "centre" (live camera: user aims roughly) or "grid" (uploads: eye can be anywhere). */
  function detectMulti(src, sx, sy, side, tiles = "centre") {
    // An uploaded photo may be an unusual or badly infected eye, so a doubtful match is kept (eyeLike = false)
    // and used only if nothing better turns up. The live camera must be sure before it gives directions.
    const lenient = tiles === "grid";
    const mean = load(src, sx, sy, side);
    const d = detect(lenient);
    const gl = d.found ? glare(d.x, d.y, 0.8 * d.r) : glare();
    if (d.found && d.eyeLike) { if (!lenient) hint = { x: d.x, y: d.y, r: d.r, misses: 0, sure: true }; return { d, mean, gl }; }
    let doubtful = d.found ? { d, mean, gl } : null;
    if (!lenient) return searchLive(src, sx, sy, side, { d, mean, gl });
    const subs = [[0.5, 0.5], [0.3, 0.3], [0.7, 0.3], [0.3, 0.7], [0.7, 0.7], [0.5, 0.3], [0.5, 0.7], [0.3, 0.5], [0.7, 0.5]];
    for (const k of [0.45, 0.25]) {
      for (const [cx, cy] of subs) {
        const hit = look(src, sx, sy, side, cx, cy, k, true);
        if (!hit.d.found) continue;
        hit.mean = mean;
        if (hit.d.eyeLike) return hit;
        doubtful = doubtful || hit;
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
  /** Overwrite every small working copy of the picture, so nothing of the eye stays behind. */
  function wipe() {
    ctx.clearRect(0, 0, N, N); mctx.clearRect(0, 0, M, M);
    for (const a of [gray, sat, skin, redb, tmp]) a.fill(0);
    prevThumb = null; resetSearch();
  }

  /** Full quality report for a square region of src. */
  function analyse(src, sx, sy, side, tiles) {
    const { d, mean, gl } = detectMulti(src, sx, sy, side, tiles);
    const f = eyeFocus(src, sx, sy, side, d);
    return { ...d, mean, glare: gl, focus: f, corneaPx: d.found ? 2 * d.r * side : 0 };
  }

  /** Sharpness of an eye photo. A badly infected cornea is cloudy and has no detail of its own, so the lids and the white
   *  just around it count too (scaled, because lashes and vessels always give more detail): a sharp photo of a cloudy eye
   *  must not be refused as blurred. */
  function eyeFocus(src, sx, sy, side, d) {
    const f = focus(src, sx, sy, side, d);
    return d && d.found ? Math.max(f, 0.22 * focus(src, sx, sy, side, { ...d, r: 1.3 * d.r })) : f;
  }
  return { wipe, eyeFocus, SCORER, collect, collected, N, load, detect, detectMulti, sharpness, glare, focus, analyse, motion, resetMotion, resetSearch };
})();

/* Run as a background worker (new Worker("eyetrack.js")): the page sends a small ImageBitmap of each camera
   frame and gets the reading back, so the camera view and the page never wait for the analysis. */
if (typeof document === "undefined" && typeof self !== "undefined" && typeof self.postMessage === "function") {
  self.onmessage = (e) => {
    const { id, bmp, reset } = e.data || {};
    if (reset) EyeTrack.wipe();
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
