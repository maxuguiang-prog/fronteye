"""Choose decision thresholds the way the website decides: several views of the same eye, averaged.

The website takes five photos, scores each in two framings and averages. Here every validation eye is rendered
VIEWS times as a simulated phone photo with a slightly different framing, and the scores are averaged the same way.
Thresholds are set on the validation split so that at most about 3% of healthy eyes and 4% of eyes with other
conditions are flagged, per condition; the test split is only used for the report.

Conditions with no real phone photos to check them on are marked "experimental": the website lists their score but
never counts them as a finding.

Usage: python calibrate.py <data_dir> <out_dir>    (uses out_dir/stage2_phone.pt and split.json; rewrites
       model_meta.json and report.json there)
"""
import json, os, random, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np, torch, timm
from PIL import Image
import train as T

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


@torch.no_grad()
def scores(model, items):
    model.eval()
    z = torch.cat([model(x) for x in torch.utils.data.DataLoader(Views(items), batch_size=64, num_workers=3)])
    return 1 / (1 + np.exp(-z.numpy().reshape(len(items), VIEWS, -1).mean(1))), np.stack([it["y"] for it in items])


def main(data, out):
    labels, items = T.load_table(data)
    split = json.load(open(os.path.join(out, "split.json")))
    m = timm.create_model(T.ARCH, pretrained=False, num_classes=len(labels))
    m.load_state_dict(torch.load(os.path.join(out, "stage2_phone.pt"), map_location="cpu"))
    Pv, Yv = scores(m, [it for it in items if split[it["file"]] == "val"])
    Pt, Yt = scores(m, [it for it in items if split[it["file"]] == "test"])
    well = Yv.max(1) == 0
    thr = {}
    for j, l in enumerate(labels):
        other = (Yv[:, j] == 0) & ~well
        thr[l] = float(np.clip(max(np.quantile(Pv[well, j], 0.97), np.quantile(Pv[other, j], 0.96)) + 1e-3, 0.2, 0.9))
    met = T.metrics(Pt, Yt, labels, thr)
    well = Yt.max(1) == 0
    use = [labels.index(l) for l in CHECKED_ON_PHONES]
    F = np.array([[Pt[i, j] >= thr[l] for j, l in enumerate(labels)] for i in range(len(Pt))])
    met["_healthy"] = dict(n=int(well.sum()), any_flag=float(F[well].any(1).mean()), counted_flag=float(F[well][:, use].any(1).mean()))
    for l in labels:
        print(f"{l:28s} thr {thr[l]:.2f}  n={met[l]['n_pos']:3d}  sens {met[l]['sensitivity']:.2f}  spec {met[l]['specificity']:.3f}  auc {met[l]['auc']:.3f}")
    print("healthy test eyes:", met["_healthy"])
    p = os.path.join(out, "model_meta.json")
    meta = json.load(open(p))
    meta.update(thresholds=thr, experimental=[l for l in labels if l not in CHECKED_ON_PHONES], trained=time.strftime("%Y-%m-%d"))
    json.dump(meta, open(p, "w"), indent=1)
    p = os.path.join(out, "report.json")
    rep = json.load(open(p))
    rep.update(thresholds=thr, multi_view_test_phone_sim=met)
    json.dump(rep, open(p, "w"), indent=1)


if __name__ == "__main__":
    main(*sys.argv[1:3])
