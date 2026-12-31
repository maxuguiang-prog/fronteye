"""Train a front-of-eye multi-label screening classifier and adapt it to smartphone flash photos.

Stage 1  : ImageNet MobileNetV3 -> SLID slit-lamp images (moderate augmentation).
Stage 2  : fine-tune on the same images rendered as *simulated phone-flashlight photos*
           (white-balance shift, flash glare, defocus, low resolution, JPEG, noise, vignette),
           optionally mixed with REAL labelled phone photos (--phone-csv), lower LR.
Splits   : by patient, from --patients (CSV: file,patient_id). SLID publishes no patient IDs, so ask its authors.
           --lookalike-split is the old stand-in: it groups similar-looking images, and can NOT keep a patient
           in one split (it makes 1,807 groups from SLID's 1,119 patients).
Outputs  : out/model.onnx, out/model_meta.json (labels, thresholds, preprocessing), out/splits.csv, out/val_report.json
Next     : calibrate.py (cut-offs) -> freeze.py -> evaluate_test.py. Test images are never scored here.

Usage:
  python train.py --data ../data/slid_cache --out ../out --patients patients.csv [--phone-csv my_phone.csv --phone-dir imgs]
"""
import argparse, csv, io, json, math, os, random, time
import numpy as np
import torch, torch.nn as nn, torch.nn.functional as F
from PIL import Image, ImageDraw, ImageFilter
import timm
from sklearn.metrics import roc_auc_score
import protocol

SIZE = 256
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)
ARCH = "mobilenetv3_large_100"
WEIGHTS = None            # local copy of the ImageNet weights (--weights) for machines that can't download them
HEALTHY_WEIGHT = 5        # only 9% of SLID is healthy; showing those eyes more often stops "everything is abnormal"


def pretrained(**kw):
    if WEIGHTS:
        kw["pretrained_cfg_overlay"] = dict(file=WEIGHTS)
    return timm.create_model(ARCH, pretrained=True, **kw)


# ----------------------------------------------------------------------------- data
def load_table(data):
    with open(os.path.join(data, "labels.csv")) as f:
        rd = csv.reader(f)
        head = next(rd)
        rows = list(rd)
    labels = head[4:]
    items = []
    for r in rows:
        im = Image.open(os.path.join(data, "img", r[0])).convert("RGB")
        im.load()
        items.append(dict(file=r[0], img=im, cx=float(r[1]), cy=float(r[2]), r=float(r[3]),
                          y=np.array([int(v) for v in r[4:]], np.float32)))
    return labels, items


def load_phone_csv(path, img_dir, labels):
    """CSV: file,<label columns...> (1/0). Eye should be roughly centred; cornea ~1/3 of the frame."""
    items = []
    with open(path) as f:
        for r in csv.DictReader(f):
            if not (r.get("patient_id") or "").strip():
                raise SystemExit(f"{path}: every photo needs a patient_id, so these patients can be kept out of later tests")
            im = Image.open(os.path.join(img_dir, r["file"])).convert("RGB")
            k = 512 / max(im.size)
            im = im.resize((round(im.width * k), round(im.height * k)), Image.BICUBIC)
            w, h = im.size
            items.append(dict(file=r["file"], img=im, cx=w / 2, cy=h / 2, r=min(w, h) / 3,
                              y=np.array([float(r.get(l, 0) or 0) for l in labels], np.float32),
                              real_phone=True, patient=r["patient_id"].strip()))
    return items


def crop_eye(it, rng, train):
    """Square crop centred on the cornea, side = cornea radius x factor (shows lids + sclera)."""
    im, cx, cy, r = it["img"], it["cx"], it["cy"], it["r"]
    if train:
        # wide on purpose: the phone's eye finder is sometimes 30% out on size, and the answer must not depend on that
        fac = rng.uniform(1.9, 4.0)
        cx += rng.uniform(-0.35, 0.35) * r
        cy += rng.uniform(-0.35, 0.35) * r
        ang = rng.uniform(-20, 20)
    else:
        fac, ang = 2.7, 0.0
    half = r * fac / 2
    if ang:
        im = im.rotate(ang, resample=Image.BILINEAR, center=(cx, cy), fillcolor=(0, 0, 0))
    out = im.crop((round(cx - half), round(cy - half), round(cx + half), round(cy + half)))
    out = out.resize((SIZE, SIZE), Image.BILINEAR)
    if train and rng.random() < 0.5:
        out = out.transpose(Image.FLIP_LEFT_RIGHT)
    return out


def basic_jitter(a, rng):
    a = a * rng.uniform(0.8, 1.2) + rng.uniform(-0.06, 0.06)
    g = a.mean(axis=2, keepdims=True)
    a = g + (a - g) * rng.uniform(0.75, 1.25)
    return a


def phone_sim(a, rng):
    """Render a slit-lamp crop (float HxWx3 in [0,1]) as a handheld phone-flashlight photo."""
    H, W, _ = a.shape
    # white balance / phone tone curve
    a = a * np.array([rng.uniform(0.85, 1.18), rng.uniform(0.9, 1.1), rng.uniform(0.78, 1.12)], np.float32)
    a = np.clip(a, 0, 1) ** rng.uniform(0.7, 1.35)
    a = basic_jitter(a, rng)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    # flash fall-off: centre lit, edges darker
    if rng.random() < 0.8:
        d = ((xx - W / 2) ** 2 + (yy - H / 2) ** 2) / (0.5 * W) ** 2
        a = a * (1 - rng.uniform(0.15, 0.5) * np.clip(d, 0, 1.5))[..., None]
    # specular flash reflection(s) on the cornea
    if rng.random() < 0.75:
        for _ in range(rng.choice([1, 1, 2])):
            px, py = W / 2 + rng.uniform(-0.18, 0.18) * W, H / 2 + rng.uniform(-0.18, 0.18) * H
            s = rng.uniform(0.012, 0.045) * W
            spot = np.exp(-(((xx - px) ** 2 + (yy - py) ** 2) / (2 * s * s)))
            a = a + spot[..., None] * rng.uniform(0.7, 1.3)
    a = np.clip(a, 0, 1)
    im = Image.fromarray((a * 255).astype(np.uint8))
    # defocus / hand shake
    if rng.random() < 0.5:
        im = im.filter(ImageFilter.GaussianBlur(rng.uniform(0.3, 2.0)))
    # lower effective resolution (eye fills a small part of the phone frame)
    if rng.random() < 0.6:
        k = rng.uniform(0.25, 0.7)
        im = im.resize((max(32, int(W * k)), max(32, int(H * k))), Image.BILINEAR).resize((W, H), Image.BILINEAR)
    a = np.asarray(im, np.float32) / 255
    if rng.random() < 0.5:
        a = a + np.random.default_rng(rng.randrange(1 << 30)).normal(0, rng.uniform(0.005, 0.03), a.shape).astype(np.float32)
    im = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8))
    if rng.random() < 0.7:
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=rng.randint(35, 90))
        im = Image.open(buf).convert("RGB")
    return np.asarray(im, np.float32) / 255


class EyeDS(torch.utils.data.Dataset):
    def __init__(self, items, mode, seed=0):
        self.items, self.mode, self.seed, self.epoch = items, mode, seed, 0

    def __len__(self):
        return len(self.items)

    def __getitem__(self, i):
        it = self.items[i]
        rng = random.Random((self.seed, self.epoch, i).__hash__())
        train = self.mode in ("train", "phone_train")
        im = crop_eye(it, rng, train)
        a = np.asarray(im, np.float32) / 255
        if self.mode == "train":
            a = basic_jitter(a, rng)
            if rng.random() < 0.5:
                a = phone_sim(a, rng)
        elif self.mode in ("phone_train", "phone_eval") and not it.get("real_phone"):
            a = phone_sim(a, rng)
        elif self.mode == "phone_train":
            a = basic_jitter(a, rng)
        a = (np.clip(a, 0, 1) - MEAN) / STD
        return torch.from_numpy(a.transpose(2, 0, 1).copy()), torch.from_numpy(it["y"])


# ----------------------------------------------------------------------------- grouping split
@torch.no_grad()
def lookalike_groups(items, target_groups=1400):
    m = pretrained(num_classes=0).eval()
    ds = EyeDS(items, "eval")
    dl = torch.utils.data.DataLoader(ds, batch_size=64, num_workers=0)
    feats = torch.cat([F.normalize(m(x), dim=1) for x, _ in dl])
    sim = feats @ feats.T
    n = len(items)

    def make_groups(t):
        parent = list(range(n))

        def find(a):
            while parent[a] != a:
                parent[a] = parent[parent[a]]
                a = parent[a]
            return a

        ii, jj = torch.nonzero(torch.triu(sim, 1) > t, as_tuple=True)
        for a, b in zip(ii.tolist(), jj.tolist()):
            parent[find(a)] = find(b)
        # also link consecutive file numbers that are fairly similar (same visit, different gaze)
        for a in range(n - 1):
            if sim[a, a + 1] > t - 0.08:
                parent[find(a)] = find(a + 1)
        g = {}
        for a in range(n):
            g.setdefault(find(a), []).append(a)
        return list(g.values())

    # SLID has 1,383 eyes: pick the loosest threshold that yields <= ~1,400 groups, but never let one
    # group swallow more than 3% of the data (that would just be "all slit-lamp photos look alike").
    lo, hi = 0.70, 0.99
    for _ in range(14):
        mid = (lo + hi) / 2
        g = make_groups(mid)
        if len(g) > target_groups and max(map(len, g)) < 0.03 * n:
            hi = mid
        else:
            lo = mid
    groups = make_groups(lo)
    thr = lo
    if max(map(len, groups)) >= 0.03 * n:   # lo hit the giant-group limit: use the last safe threshold
        thr, groups = hi, make_groups(hi)
    print(f"group threshold {thr:.3f}; largest group {max(map(len, groups))}")
    return groups


def patient_groups(ids):
    g = {}
    for i, p in enumerate(ids):
        g.setdefault(p, []).append(i)
    return list(g.values())


def assign_split(groups, items, labels, seed=0):
    """Whole groups go to train/val/test (about 70/15/15 for every label)."""
    n = len(items)
    # greedy stratified assignment: rarest label first, keep ~70/15/15 per label
    rng = random.Random(seed)
    rng.shuffle(groups)
    Y = np.stack([it["y"] for it in items])
    # "normal" (no lesion) is stratified like a label too, so val/test contain healthy eyes
    Y = np.concatenate([Y, (Y.max(1, keepdims=True) == 0).astype(np.float32)], axis=1)
    labels = list(labels) + ["_normal"]
    tot = Y.sum(0) + 1e-6
    target = {"train": 0.70, "val": 0.15, "test": 0.15}
    have = {k: np.zeros(len(labels)) for k in target}
    cnt = {k: 0 for k in target}
    split = [None] * n
    rarity = lambda g: min([tot[j] for j in np.nonzero(Y[g].sum(0))[0]] or [1e9])
    for g in sorted(groups, key=rarity):
        gy = Y[g].sum(0)
        def deficit(k):
            return float(((target[k] * tot - have[k]) / tot * (gy > 0)).sum())
        k = max(target, key=deficit)
        have[k] += gy
        cnt[k] += len(g)
        for a in g:
            split[a] = k
    print(f"groups: {len(groups)} from {n} images; split sizes:", cnt,
          "normals per split:", {k: int(have[k][-1]) for k in target})
    return split


# ----------------------------------------------------------------------------- train / eval
def run_epoch(model, dl, opt, sched, crit, smooth=0.05, mixup=0.2):
    """Label smoothing + mixup keep the network from memorising (and becoming over-confident on) slit-lamp images."""
    model.train()
    tl, nb = 0.0, 0
    for x, y in dl:
        y = y * (1 - smooth) + smooth / 2
        if mixup and random.random() < 0.6:
            lam = float(np.random.beta(mixup, mixup))
            idx = torch.randperm(x.size(0))
            x = lam * x + (1 - lam) * x[idx]
            y = lam * y + (1 - lam) * y[idx]
        loss = crit(model(x), y)
        opt.zero_grad()
        loss.backward()
        opt.step()
        sched.step()
        tl += loss.item()
        nb += 1
    return tl / max(nb, 1)


@torch.no_grad()
def predict(model, items, mode, tta=True):
    model.eval()
    dl = torch.utils.data.DataLoader(EyeDS(items, mode, seed=123), batch_size=64, num_workers=0)
    P, Y = [], []
    for x, y in dl:
        p = torch.sigmoid(model(x))
        if tta:
            p = (p + torch.sigmoid(model(torch.flip(x, dims=[3])))) / 2
        P.append(p.numpy())
        Y.append(y.numpy())
    return np.concatenate(P), np.concatenate(Y)


def metrics(P, Y, labels, thr):
    out = {}
    for j, l in enumerate(labels):
        y, p = Y[:, j], P[:, j]
        pos = int(y.sum())
        auc = float(roc_auc_score(y, p)) if 0 < pos < len(y) else None
        pr = p >= thr[l]
        tp, fn = int((pr & (y == 1)).sum()), int((~pr & (y == 1)).sum())
        tn, fp = int((~pr & (y == 0)).sum()), int((pr & (y == 0)).sum())
        out[l] = dict(n_pos=pos, auc=auc, sensitivity=tp / max(tp + fn, 1), specificity=tn / max(tn + fp, 1))
    any_y = Y.max(1)
    any_p = np.array([[P[i, j] >= thr[l] for j, l in enumerate(labels)] for i in range(len(P))]).any(1)
    out["_any_abnormal"] = dict(sensitivity=float((any_p & (any_y == 1)).sum() / max((any_y == 1).sum(), 1)),
                                specificity=float((~any_p & (any_y == 0)).sum() / max((any_y == 0).sum(), 1)))
    aucs = [v["auc"] for k, v in out.items() if not k.startswith("_") and v["auc"] is not None]
    out["_macro_auc"] = float(np.mean(aucs))
    return out


def pick_thresholds(P, Y, labels, target_sens):
    thr = {}
    for j, l in enumerate(labels):
        y, p = Y[:, j], P[:, j]
        if y.sum() == 0:
            thr[l] = 0.5
            continue
        ts = target_sens.get(l)
        if ts:  # highest threshold that still reaches the target sensitivity
            ps = np.sort(p[y == 1])
            k = int(math.floor((1 - ts) * len(ps)))
            thr[l] = float(max(min(ps[k] - 1e-4, 0.6), 0.02))
        else:   # middle of the range whose F1 is within 2% of the best: robust to over-confident scores
            grid = np.linspace(0.05, 0.95, 91)
            f1 = np.array([2 * ((p >= t) & (y == 1)).sum() / max((p >= t).sum() + y.sum(), 1) for t in grid])
            thr[l] = float(np.clip(np.median(grid[f1 >= 0.98 * f1.max()]), 0.15, 0.75))
    return thr


def fit(model, items, mode, epochs, lr, pos_weight, workers, tag):
    ds = EyeDS(items, mode, seed=hash(tag) & 0xffff)
    w = [HEALTHY_WEIGHT if it["y"].max() == 0 else 1.0 for it in items]
    sampler = torch.utils.data.WeightedRandomSampler(w, len(items), replacement=True)
    dl = torch.utils.data.DataLoader(ds, batch_size=32, sampler=sampler, num_workers=workers,
                                     drop_last=True)
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=0.02)
    steps = epochs * len(dl)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=lr, total_steps=steps, pct_start=0.15)
    crit = nn.BCEWithLogitsLoss(pos_weight=pos_weight)
    for ep in range(epochs):
        ds.epoch = ep          # new random framing every epoch
        t = time.time()
        loss = run_epoch(model, dl, opt, sched, crit)
        print(f"[{tag}] epoch {ep + 1}/{epochs} loss {loss:.4f} ({time.time() - t:.0f}s)", flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--epochs1", type=int, default=10)
    ap.add_argument("--epochs2", type=int, default=6)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--phone-csv")
    how = ap.add_mutually_exclusive_group(required=True)
    how.add_argument("--patients", help="CSV with file,patient_id for every image: split by patient")
    how.add_argument("--lookalike-split", action="store_true", help="no patient IDs: split by similar-looking images (not patient-safe)")
    ap.add_argument("--phone-dir")
    ap.add_argument("--init", help="start from an existing checkpoint (skip stage 1)")
    ap.add_argument("--weights", help="local ImageNet weights file for the backbone")
    a = ap.parse_args()
    global WEIGHTS
    WEIGHTS = a.weights
    torch.manual_seed(0); random.seed(0); np.random.seed(0)
    os.makedirs(a.out, exist_ok=True)
    protocol.refuse_if_frozen(a.out)

    labels, items = load_table(a.data)
    files = [it["file"] for it in items]
    real = load_phone_csv(a.phone_csv, a.phone_dir, labels) if a.phone_csv else []
    if a.patients:
        ids = protocol.load_patients(a.patients, files)
        groups = patient_groups(ids)
    else:
        print("WARNING: splitting by look-alike images. The same patient can be in training and test.")
        groups, ids = lookalike_groups(items), [None] * len(items)
        for k, g in enumerate(groups):
            for i in g:
                ids[i] = f"lookalike-{k:04d}"
    split = assign_split(groups, items, labels)
    source = "patient" if a.patients else "lookalike"
    protocol.write_splits(a.out, files + [it["file"] for it in real], split + ["train"] * len(real),
                          ids + [it["patient"] for it in real], [source] * len(files) + ["patient"] * len(real))
    tr = [it for it, s in zip(items, split) if s == "train"]
    va = [it for it, s in zip(items, split) if s == "val"]
    with open(os.path.join(a.out, "split.json"), "w") as f:
        json.dump({it["file"]: s for it, s in zip(items, split)}, f)

    Y = np.stack([it["y"] for it in tr])
    # no push towards "abnormal", except a mild one for infection, where a miss costs the most
    pos_weight = torch.tensor([1.5 if l == "keratitis" else 1.0 for l in labels], dtype=torch.float32)

    model = pretrained(num_classes=len(labels), drop_rate=0.3, drop_path_rate=0.1)
    ck1 = os.path.join(a.out, "stage1.pt")
    if a.init:
        model.load_state_dict(torch.load(a.init, map_location="cpu"))
    else:
        fit(model, tr, "train", a.epochs1, 1.5e-3, pos_weight, a.workers, "stage1-slitlamp")
        torch.save(model.state_dict(), ck1)

    # stage 2: phone-domain fine-tuning (simulated phone photos + any real phone photos)
    tr2 = list(tr)
    if real:
        tr2 += real * 4  # oversample real phone images
        print("real phone images added:", len(real))
    fit(model, tr2, "phone_train", a.epochs2, 4e-4, pos_weight, a.workers, "stage2-phone")
    torch.save(model.state_dict(), os.path.join(a.out, "stage2_phone.pt"))

    # thresholds on validation (phone-simulated); keratitis tuned for high sensitivity
    Pv, Yv = predict(model, va, "phone_eval")
    thr = pick_thresholds(Pv, Yv, labels, {"keratitis": 0.90})
    report = dict(n={k: split.count(k) for k in ("train", "val", "test")}, thresholds=thr, val_phone_sim=metrics(Pv, Yv, labels, thr))
    protocol.dump(os.path.join(a.out, "val_report.json"), report)
    m = report["val_phone_sim"]
    print(f"validation: macroAUC {m['_macro_auc']:.3f}  keratitis AUC {m['keratitis']['auc']:.3f}")

    # export
    model.eval()

    class WithSigmoid(nn.Module):
        def __init__(s, m):
            super().__init__(); s.m = m
        def forward(s, x):
            return torch.sigmoid(s.m(x))

    onnx_path = os.path.join(a.out, "model.onnx")
    torch.onnx.export(WithSigmoid(model), torch.zeros(1, 3, SIZE, SIZE), onnx_path, input_names=["image"],
                      output_names=["probs"], opset_version=17, dynamic_axes={"image": {0: "b"}, "probs": {0: "b"}},
                      dynamo=False)
    meta = dict(arch=ARCH, size=SIZE, mean=MEAN.tolist(), std=STD.tolist(), labels=labels, thresholds=thr,
                crop="square centred on cornea, side ~2.7x cornea radius", trained=time.strftime("%Y-%m-%d"))
    with open(os.path.join(a.out, "model_meta.json"), "w") as f:
        json.dump(meta, f, indent=1)
    print("exported", onnx_path)


if __name__ == "__main__":
    main()
