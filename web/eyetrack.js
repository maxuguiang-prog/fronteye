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
    const eyeLike = top.p >= P_EYE;
    let conf = top.p;
    if (!eyeLike && !(lenient && top.p >= P_DOUBT)) conf = Math.min(conf, 0.2);
    // too close: no sclera anywhere near the centre and the frame is mostly iris-coloured
    let tooClose = false;
    if (!eyeLike && conf <= 0.3) {
      const centre = ringMean(N / 2, N / 2, 0, 0.45 * N, false);
      const edge = ringMean(N / 2, N / 2, 0.45 * N, 0.7 * N, true);
      tooClose = (centre < 125 && edge < 130 && edge > 25) || (top.contrast > 0.08 && top.outside < 100 && top.outside > 40);
      // a frame full of skin is a hand or a cheek, not an eye held too close
      if (tooClose && ringMean(N / 2, N / 2, 0, 0.7 * N, false, skin) > SKIN_FRAME) tooClose = false;
    }
    return { found: eyeLike || (lenient && top.p >= P_DOUBT), eyeLike, conf, p: top.p, x: top.x / N, y: top.y / N, r: top.r / N, contrast: top.contrast,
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
  // Eye scorer: a small neural network (23 inputs, 20 hidden units). Weights come from train/eye_scorer.py.
  // On held-out photos at P_EYE: the cornea found in the right place in 84% of frames, 0.7% of finger/object frames accepted.
  const SCORER = {"mu":[0.28904,0.2123,0.53597,0.30764,0.32367,0.65206,0.68427,0.56364,0.09113,0.65898,0.41617,0.02946,0.20241,0.42901,0.43823,0.4807,0.86134,0.25153,-0.02331,0.17762,0.18757,0.13204,-0.02744],"sd":[0.25066,0.17874,0.20431,0.17636,0.16141,0.24619,0.25094,0.37703,0.22093,0.34235,0.27212,0.09117,0.10388,0.42375,0.16546,0.17694,0.21529,0.17936,0.13531,0.21675,0.19981,0.10922,0.12302],"w1":[[1.09949,0.45704,0.09065,0.75226,-0.11998,0.13402,0.01457,1.6048,0.49551,-0.34746,0.22102,0.89108,1.55671,0.43136,-0.41295,-0.12839,-0.1804,-0.18486,0.11634,0.36401,-0.4482,-0.90743,-0.04984],[-0.15533,-0.26679,-0.44544,-0.47141,-0.1482,-0.14235,-0.32256,0.39151,-0.13804,-0.58041,0.09097,0.19989,1.58226,0.35449,0.91693,-0.93951,-0.58406,-0.40584,-0.14743,-0.49674,0.745,0.47749,1.39424],[0.48933,0.10781,0.14896,0.13955,-0.21427,-0.41508,0.26539,-0.05459,-0.10387,-0.1725,0.09147,1.4963,-0.93588,-0.70192,0.0244,-0.67252,0.2565,0.03486,0.08416,0.55516,-0.33475,-1.1825,0.65225],[0.35965,0.46052,0.00866,0.47508,-0.0604,-0.35987,0.15252,-0.25513,-0.79985,0.83389,-1.11077,0.36603,0.4321,-0.86817,-0.31302,0.17465,-0.36469,-0.36229,0.76105,0.33546,1.08678,-1.0616,-0.10481],[0.33456,-0.0272,0.48111,-0.82314,0.41108,-0.2512,-0.4651,1.41123,0.06802,0.60231,-0.09512,0.69964,1.18987,0.43287,-0.87904,0.60157,-0.17946,0.12465,-0.54616,0.66871,-0.23623,-0.36213,-0.36352],[0.17752,-0.16123,0.05862,-2.08153,0.15136,-0.09577,-0.1551,-0.73707,-0.05273,-0.04516,-0.86505,1.16297,-0.30441,-0.32454,0.62255,0.31215,-0.44651,0.25082,-0.34573,1.12966,0.55002,1.09628,0.82518],[-1.65914,0.61652,0.45935,0.43521,0.07337,0.04805,-0.30258,0.18977,-0.00997,0.48426,-1.47651,-0.47843,-0.52387,-0.14741,0.60202,-0.87632,0.46839,-0.31585,0.13688,-0.5123,-0.16402,1.01903,1.16167],[0.43427,1.10334,-0.11969,-0.56945,-1.11149,-0.11841,-0.53737,0.36361,0.62795,0.00397,0.44528,0.20145,-0.05069,0.60006,0.66906,-0.82283,-0.43655,-0.49595,0.38186,-0.90994,0.2582,-0.45048,2.00248],[0.51549,0.09739,0.17836,0.28124,0.26428,-0.24841,0.638,0.01764,-0.09324,-0.71706,-0.2828,1.85508,0.23811,0.27869,0.46811,0.27473,0.45278,-0.10407,0.04215,-0.05718,0.2315,-0.44635,0.02976],[-0.5581,-0.67678,0.26609,-0.38298,1.34589,0.39001,0.18096,-0.24798,-0.07325,0.2051,0.81969,0.51392,-0.18396,-0.80647,0.40454,0.2039,-0.04117,0.56194,-0.16669,0.71446,0.16688,-0.91533,1.08661],[-0.09484,0.83291,0.43613,-0.42193,-0.55902,-0.09602,-0.04523,-1.2364,0.21516,-0.12067,0.18062,-0.57929,0.3074,1.81096,-0.15935,0.1958,0.3996,0.95755,0.0518,-0.15256,-0.85284,-0.37915,-0.25883],[1.09312,-1.05527,0.1083,0.0893,1.49248,0.24643,-0.18555,0.23831,-0.71707,-0.06944,-0.88601,0.15679,0.51525,0.21554,0.59803,-0.61197,0.25471,-0.82661,0.27702,0.16112,-0.61852,0.09037,0.27146],[0.21333,0.10811,0.37495,0.37228,-0.19893,0.88307,-0.18274,0.28819,-0.02211,0.36048,-0.49049,-0.3904,0.66608,0.0392,0.28787,0.23643,0.24071,-0.7082,0.58199,1.31196,-0.71754,0.95063,-0.91334],[0.09384,-1.30518,-0.5868,0.23115,0.71545,0.22801,-0.02009,0.87071,-0.54908,0.23304,-1.29648,-0.32327,-0.41836,0.57635,0.46404,-0.91683,0.75707,-0.45238,0.75904,0.96035,-0.10685,0.98407,0.18514],[0.3496,-0.23532,0.12669,0.76768,0.24826,0.55644,0.42324,0.45681,-0.18444,0.01609,-1.45357,1.63026,-0.53628,-0.25409,0.12367,0.26367,-0.20948,-0.70016,-0.20258,-0.32658,-0.24415,-2.22944,0.6844],[-1.80847,-0.18436,0.13017,-1.05117,0.4788,-0.23462,-0.05728,0.17575,0.43901,-1.10031,-0.19411,-0.10312,-2.83546,0.46357,0.84922,0.53626,-0.82198,0.00941,0.33922,-0.3025,0.08437,-0.36133,-0.38932],[-2.13652,0.24738,0.47407,0.56566,0.33582,0.09408,-0.25667,-0.34106,-0.25677,-0.00207,-1.24198,-0.57227,1.15359,-0.20124,-0.30098,0.07953,0.24098,-0.40257,0.05464,-0.26533,-0.05099,0.89862,0.22137],[-0.69995,0.44916,-0.38278,-1.15504,-1.03707,0.48054,0.12352,-0.29213,0.24431,-0.06188,0.14823,1.21966,0.59886,0.06862,-0.20702,-0.13206,0.28281,-0.5206,0.51945,-0.60345,-0.00307,-0.77812,-0.23675],[0.79447,0.15732,0.1774,-0.29199,0.49573,-0.27346,0.12615,-0.41265,0.09926,0.26341,0.62612,-0.50192,1.06356,-0.02423,0.72235,-0.07718,-0.00148,0.05096,-0.51507,-0.45701,0.32439,-0.86845,1.71612],[0.13495,-0.45144,-0.69522,-0.62238,-0.53587,0.20748,0.22403,-0.66796,-0.29966,-0.26642,-0.38509,0.3088,0.44129,0.5481,0.48963,-0.42276,-0.30252,0.04997,-0.21631,-0.92374,0.806,0.10764,1.58043]],"b1":[-0.65806,-1.56833,-0.15399,-0.11055,-0.2519,-2.00521,0.02185,1.30674,1.41337,0.99776,-1.26259,1.14249,0.85583,-1.06832,-1.687,-0.28712,0.08868,0.15612,0.22958,0.87798],"w2":[-2.89057,-2.8584,-2.22617,-2.28285,-2.72865,3.10328,-3.09802,2.85447,2.10693,-2.17955,-3.23287,2.32068,2.29792,-3.16876,-3.80147,-4.35549,-2.58596,-1.80551,-2.51567,1.77644],"b2":0.16709};
  const P_EYE = 0.7, P_DOUBT = 0.3, P_AWAY = 0.98;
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

  /** Full quality report for a square region of src. */
  function analyse(src, sx, sy, side, tiles) {
    const { d, mean, gl } = detectMulti(src, sx, sy, side, tiles);
    const f = focus(src, sx, sy, side, d);
    return { ...d, mean, glare: gl, focus: f, corneaPx: d.found ? 2 * d.r * side : 0 };
  }

  return { SCORER, collect, collected, N, load, detect, detectMulti, sharpness, glare, focus, analyse, motion, resetMotion, resetSearch };
})();

/* Run as a background worker (new Worker("eyetrack.js")): the page sends a small ImageBitmap of each camera
   frame and gets the reading back, so the camera view and the page never wait for the analysis. */
if (typeof document === "undefined" && typeof self !== "undefined" && typeof self.postMessage === "function") {
  self.onmessage = (e) => {
    const { id, bmp, reset } = e.data || {};
    if (reset) { EyeTrack.resetMotion(); EyeTrack.resetSearch(); }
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
