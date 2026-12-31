"""Choose decision thresholds the way the website decides: several views of the same eye, averaged.

The website takes five photos, scores each in two framings and averages. Here every validation eye is rendered
VIEWS times as a simulated phone photo with a slightly different framing, and the scores are averaged the same way.
Thresholds are set on the validation split so that at most about 3% of healthy eyes and 4% of eyes with other
conditions are flagged, per condition. The test split is not touched here: see freeze.py and evaluate_test.py.

Conditions with no real phone photos to check them on are marked "experimental": the website lists their score but
never counts them as a finding.

Every score used is saved: predictions_train.csv and predictions_val.csv.

Usage: python calibrate.py <data_dir> <out_dir>    (uses model.onnx and splits.csv there; rewrites model_meta.json)
"""
import os, random, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np, torch
from PIL import Image
import protocol as P, train as T

VIEWS = 6
CHECKED_ON_PHONES = ["keratitis", "pterygium"]


class Views(torch.utils.data.Dataset):
    def __init__(self, items): self.items = items
    def __len__(self): return len(self.items) * VIEWS
    def __getitem__(self, i):
        it, rng = self.items[i // VIEWS], random.Random(i * 7 + 1)
        r, half = it["r"], it["r"] * rng.uniform(2.3, 3.2) / 2
        cx, cy = it["cx"] + rng.uniform(-0.15, 0.15) * r, it["cy"] + rng.uniform(-0.15, 0.15) * r
        im = it["img"].crop((round(cx - half), round(cy - half), round(cx + half), round(cy + half))).resize((T.SIZE,) * 2, Image.BILINEAR)
        a = T.phone_sim(np.asarray(im, np.float32) / 255, rng)
        return torch.from_numpy(((np.clip(a, 0, 1) - T.MEAN) / T.STD).transpose(2, 0, 1).copy())


def scores(run, items):
    """Averaged score of VIEWS simulated phone photos per image, and the truth. run: protocol.load_model()"""
    p = np.concatenate([run(x.numpy()) for x in torch.utils.data.DataLoader(Views(items), batch_size=64, num_workers=3)])
    return P.sigmoid(P.logit(p).reshape(len(items), VIEWS, -1).mean(1)), np.stack([it["y"] for it in items])


def plain_scores(run, items):
    """Score of the unaltered slit-lamp image, averaged with its mirror image."""
    dl = torch.utils.data.DataLoader(T.EyeDS(items, "eval"), batch_size=64)
    return np.concatenate([(run(x.numpy()) + run(torch.flip(x, dims=[3]).numpy())) / 2 for x, _ in dl])


def save(path, items, sp, render, labels, scores_, thr):
    rows = [sp[it["file"]] for it in items]
    P.write_predictions(path, [it["file"] for it in items], [r["group_id"] for r in rows], [r["group_source"] for r in rows],
                        [r["split"] for r in rows], render, labels, scores_, np.stack([it["y"] for it in items]), thr)


def with_healthy(Pt, Yt, labels, thr):
    met = T.metrics(Pt, Yt, labels, thr)
    well, use = Yt.max(1) == 0, [labels.index(l) for l in CHECKED_ON_PHONES]
    F = Pt[well] >= np.array([thr[l] for l in labels])
    met["_healthy"] = dict(n=int(well.sum()), any_flag=float(F.any(1).mean()), counted_flag=float(F[:, use].any(1).mean())) if well.any() else dict(n=0)
    return met


def pick(Pv, Yv, labels):
    well, thr = Yv.max(1) == 0, {}
    for j, l in enumerate(labels):
        other = (Yv[:, j] == 0) & ~well
        thr[l] = float(np.clip(max(np.quantile(Pv[well, j], 0.97), np.quantile(Pv[other, j], 0.96)) + 1e-3, 0.2, 0.9))
    return thr


def main(data, out):
    P.refuse_if_frozen(out)
    labels, items = T.load_table(data)
    sp = P.read_splits(out)
    meta, run = P.load_model(out)
    part = {s: [it for it in items if sp[it["file"]]["split"] == s] for s in ("train", "val")}
    Pv, Yv = scores(run, part["val"])
    thr = pick(Pv, Yv, labels)
    meta.update(thresholds=thr, experimental=[l for l in labels if l not in CHECKED_ON_PHONES], trained=time.strftime("%Y-%m-%d"))
    P.dump(os.path.join(out, "model_meta.json"), meta)
    save(os.path.join(out, "predictions_val.csv"), part["val"], sp, "phone_sim_averaged", labels, Pv, thr)
    save(os.path.join(out, "predictions_train.csv"), part["train"], sp, "phone_sim_averaged", labels, scores(run, part["train"])[0], thr)
    print("validation, with the new cut-offs:")
    P.show(P.summarise(P.read_predictions(os.path.join(out, "predictions_val.csv"))))


if __name__ == "__main__":
    main(*sys.argv[1:3])
