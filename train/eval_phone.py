"""Run the exported ONNX model on real phone photos exactly as the website does
(centre square crop -> 256x256 -> ImageNet normalisation).

Usage: python eval_phone.py <model_dir> <phone_dir with labels.csv>
"""
import csv, json, os, sys
import numpy as np
import onnxruntime as ort
from PIL import Image


def prep(path, meta, zoom=1.0):
    """Same as the website editor: square of side min(w,h)/zoom around the centre, black outside."""
    im = Image.open(path).convert("RGB")
    s = min(im.size) / zoom
    l, t = (im.width - s) / 2, (im.height - s) / 2
    canvas = Image.new("RGB", (round(s), round(s)))
    canvas.paste(im, (round(-l), round(-t)))
    im = canvas.resize((meta["size"],) * 2, Image.BILINEAR)
    a = (np.asarray(im, np.float32) / 255 - meta["mean"]) / meta["std"]
    return a.transpose(2, 0, 1)[None].astype(np.float32)


def main(model_dir, phone_dir, zoom="1.0"):
    zoom = float(zoom)
    meta = json.load(open(os.path.join(model_dir, "model_meta.json")))
    sess = ort.InferenceSession(os.path.join(model_dir, "model.onnx"))
    labels, thr = meta["labels"], meta["thresholds"]
    res, hits = [], 0
    print(f"--- zoom {zoom}")
    for r in csv.DictReader(open(os.path.join(phone_dir, "labels.csv"))):
        x = prep(os.path.join(phone_dir, r["file"]), meta, zoom)
        p = sess.run(None, {"image": x})[0][0]
        flagged = [l for l, v in zip(labels, p) if v >= thr[l]]
        truth = [l for l in labels if r[l] == "1"]
        ok = set(truth) <= set(flagged) if truth else not flagged
        hits += ok
        top = sorted(zip(labels, p.tolist()), key=lambda z: -z[1])[:3]
        print(f"{r['file']:28s} truth={truth or ['normal']}  flagged={flagged or ['none']}  "
              f"top3={[(l, round(v, 2)) for l, v in top]}  {'OK' if ok else 'MISS'}")
        res.append(dict(file=r["file"], truth=truth, flagged=flagged, probs=dict(zip(labels, p.tolist())), ok=bool(ok)))
    print(f"{hits}/{len(res)} correct (truth labels all flagged; normal = nothing flagged)")
    suffix = "" if zoom == 1.0 else f"_zoom{zoom}"
    json.dump(res, open(os.path.join(model_dir, f"real_phone_check{suffix}.json"), "w"), indent=1)


if __name__ == "__main__":
    main(*sys.argv[1:4])
