"""Cut the example smartphone photos out of Figures 3 and 4 of Li et al., Front Cell Dev Biol 2025
(PMC12141289, CC BY 4.0) to use as a tiny REAL-phone sanity-check set (never for training).

Usage: python crop_figs.py <fig_dir> <out_dir>
"""
import csv, os, sys
import numpy as np
from PIL import Image

FIGS = {
    "fcell-13-1600202-g003.jpg": ["normal", "keratitis", "conjunctivitis", "pterygium"],
    "fcell-13-1600202-g004.jpg": ["keratitis", "keratitis", "pterygium", "pterygium", "pterygium"],
}
LABELS = ["keratitis", "corneal_scar", "cataract", "pterygium", "pinguecula", "red_eye",
          "subconj_hemorrhage", "growth_or_spot", "corneal_dystrophy", "lens_implant_or_dislocation"]
TO_LABEL = {"normal": [], "keratitis": ["keratitis"], "pterygium": ["pterygium"], "conjunctivitis": ["red_eye"]}


def runs(mask, min_len):
    out, start = [], None
    for i, v in enumerate(list(mask) + [False]):
        if v and start is None:
            start = i
        elif not v and start is not None:
            if i - start >= min_len:
                out.append((start, i))
            start = None
    return out


def main(src, dst):
    os.makedirs(dst, exist_ok=True)
    rows = []
    for fn, names in FIGS.items():
        im = Image.open(os.path.join(src, fn)).convert("RGB")
        a = np.asarray(im).astype(np.int16)
        W = a.shape[1]
        band = a[:, int(0.04 * W):int(0.29 * W)]
        nonwhite = (band.min(axis=2) < 225).mean(axis=1) > 0.6
        ys = runs(nonwhite, 50)
        assert len(ys) == len(names), (fn, ys)
        for k, ((y0, y1), name) in enumerate(zip(ys, names)):
            colmask = (a[y0:y1, : int(0.31 * W)].min(axis=2) < 225).mean(axis=0) > 0.6
            xs = max(runs(colmask, 50), key=lambda r: r[1] - r[0])
            pad = 2
            crop = im.crop((xs[0] + pad, y0 + pad, xs[1] - pad, y1 - pad))
            out = f"{fn.split('-')[-1][:4]}_{k + 1}_{name}.jpg"
            crop.save(os.path.join(dst, out), quality=95)
            rows.append([out] + [int(l in TO_LABEL[name]) for l in LABELS])
            print(out, crop.size)
    with open(os.path.join(dst, "labels.csv"), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["file"] + LABELS)
        w.writerows(rows)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
