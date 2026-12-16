"""Prepare SLID for training.

- Maps the 14 SLID lesion names onto the screening labels below (multi-label; all-zero = normal).
- Resizes every image so its long side is 512 px and caches it as JPEG (fast CPU training).
- Stores the annotated cornea circle (rescaled) so training crops can centre on the cornea.

Usage: python prep.py <slid_dir> <out_dir>
"""
import csv, json, sys, os
from collections import defaultdict
from PIL import Image

LABELS = [
    "keratitis",          # corneal infection / ulcer  -> URGENT
    "corneal_scar",
    "cataract",
    "pterygium",
    "pinguecula",
    "red_eye",            # conjunctival injection
    "subconj_hemorrhage",
    "growth_or_spot",     # corneal/conjunctival tumour, pigmented nevus, conjunctival cyst
    "corneal_dystrophy",
    "lens_implant_or_dislocation",  # intraocular lens, lens dislocation
]
MAP = {
    "Keratitis": ["keratitis"],
    "Corneal scarring": ["corneal_scar"],
    "Cataract": ["cataract"],
    "Lens dislocation/Cataract": ["cataract", "lens_implant_or_dislocation"],
    "Pterygium": ["pterygium"],
    "Pinguecula": ["pinguecula"],
    "Conjunctival injection": ["red_eye"],
    "Subconjunctival hemorrhage": ["subconj_hemorrhage"],
    "Corneal / Conjunctival tumor": ["growth_or_spot"],
    "Pigmented nevus": ["growth_or_spot"],
    "Conjunctival cyst": ["growth_or_spot"],
    "Corneal dystrophy": ["corneal_dystrophy"],
    "Intraocular lens": ["lens_implant_or_dislocation"],
    "Lens dislocation": ["lens_implant_or_dislocation"],
}
LONG = 512


def main(slid, out):
    img_dir = os.path.join(slid, "Original_Slit-lamp_Images")
    os.makedirs(os.path.join(out, "img"), exist_ok=True)
    labels, cornea = defaultdict(set), {}
    with open(os.path.join(slid, "Annotations.csv"), encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            fn = r["filename"]
            a, s = json.loads(r["attributes"]), json.loads(r["shape_coordinates"] or "{}")
            labels[fn]
            if a.get("lesion"):
                labels[fn].update(MAP[a["lesion"]])
            if a.get("region") == "Cornea" and s.get("name") == "circle":
                cornea[fn] = (s["cx"], s["cy"], s["r"])
    rows = []
    for fn in sorted(labels, key=lambda x: int(x.split(".")[0])):
        im = Image.open(os.path.join(img_dir, fn)).convert("RGB")
        w, h = im.size
        k = LONG / max(w, h)
        im = im.resize((round(w * k), round(h * k)), Image.BICUBIC)
        stem = fn.rsplit(".", 1)[0]
        im.save(os.path.join(out, "img", stem + ".jpg"), quality=92)
        cx, cy, r = cornea.get(fn, (w / 2, h / 2, min(w, h) / 3))
        rows.append([stem + ".jpg", round(cx * k), round(cy * k), round(r * k)] +
                    [int(l in labels[fn]) for l in LABELS])
    with open(os.path.join(out, "labels.csv"), "w", newline="") as f:
        wr = csv.writer(f)
        wr.writerow(["file", "cx", "cy", "r"] + LABELS)
        wr.writerows(rows)
    print(len(rows), "images;", {l: sum(r[4 + i] for r in rows) for i, l in enumerate(LABELS)},
          "normal:", sum(1 for r in rows if not any(r[4:])))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
