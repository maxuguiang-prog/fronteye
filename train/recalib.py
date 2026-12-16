"""Re-pick decision thresholds for a trained checkpoint, and diagnose false alarms on normal eyes.

Rule (robust to an over-confident model): for each label take every threshold whose F1 on validation is within
2% of the best, and use the MIDDLE of that range instead of its edge. Keratitis keeps its >= 90% sensitivity target.

Usage: python recalib.py <data_dir> <out_dir>   (uses out_dir/stage2_phone.pt and out_dir/split.json)
"""
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np, torch, timm
import train as T


def robust_thresholds(P, Y, labels, sens_target):
    thr = {}
    grid = np.linspace(0.05, 0.95, 91)
    for j, l in enumerate(labels):
        y, p = Y[:, j], P[:, j]
        if l in sens_target:
            ps = np.sort(p[y == 1])
            k = int(np.floor((1 - sens_target[l]) * len(ps)))
            thr[l] = float(np.clip(ps[k] - 1e-4, 0.02, 0.6))
            continue
        f1 = np.array([2 * ((p >= t) & (y == 1)).sum() / max((p >= t).sum() + y.sum(), 1) for t in grid])
        ok = grid[f1 >= 0.98 * f1.max()]
        thr[l] = float(np.clip(np.median(ok), 0.15, 0.75))
    return thr


def main(data, out):
    labels, items = T.load_table(data)
    split = json.load(open(os.path.join(out, "split.json")))
    va = [it for it in items if split[it["file"]] == "val"]
    te = [it for it in items if split[it["file"]] == "test"]
    m = timm.create_model(T.ARCH, pretrained=False, num_classes=len(labels))
    m.load_state_dict(torch.load(os.path.join(out, "stage2_phone.pt"), map_location="cpu"))
    Pv, Yv = T.predict(m, va, "phone_eval")
    Pt, Yt = T.predict(m, te, "phone_eval")
    old = json.load(open(os.path.join(out, "model_meta.json")))["thresholds"]
    new = robust_thresholds(Pv, Yv, labels, {"keratitis": 0.90})
    for name, thr in [("old", old), ("new", new)]:
        mt = T.metrics(Pt, Yt, labels, thr)
        normal = Yt.max(1) == 0
        flags = np.array([[Pt[i, j] >= thr[l] for j, l in enumerate(labels)] for i in range(len(Pt))])
        culprits = {l: int(flags[normal, j].sum()) for j, l in enumerate(labels)}
        print(f"[{name}] normals in test: {int(normal.sum())}; any-abnormal sens {mt['_any_abnormal']['sensitivity']:.2f} "
              f"spec {mt['_any_abnormal']['specificity']:.2f}; normal eyes flagged by: { {k: v for k, v in culprits.items() if v} }")
        print("   per-label sens/spec:", {l: (round(mt[l]['sensitivity'], 2), round(mt[l]['specificity'], 2)) for l in labels})
    np.savez(os.path.join(out, "test_preds.npz"), P=Pt, Y=Yt, Pv=Pv, Yv=Yv)
    print("new thresholds:", {k: round(v, 3) for k, v in new.items()})
    json.dump(new, open(os.path.join(out, "thresholds_robust.json"), "w"), indent=1)


if __name__ == "__main__":
    main(*sys.argv[1:3])
