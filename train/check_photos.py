"""Check a batch of study photos and its manifest.csv while collecting. Never runs the model, so it can be used at any time.

Reports unusable rows, photos that contain a location, corneas the app would find too small, and how many patients
each condition has so far.

Usage: python check_photos.py <manifest.csv> <photo_dir> [model_meta.json]
"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import json
from PIL import Image, ImageOps
import external_validate as X

TARGET = 100       # patients with, and patients without, each main condition (docs/external-validation.md)
MAIN = ("keratitis", "pterygium")
MIN_R = 90         # the app refuses a cornea under 180 px across
META = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "web", "model", "model_meta.json")


def check(manifest, photo_dir, labels):
    rows = X.load_manifest(manifest, photo_dir, labels, set())
    problems, small = [], []
    for r in rows:
        try:
            with Image.open(os.path.join(photo_dir, r["file"])) as im:
                if im.getexif().get_ifd(0x8825):
                    problems.append(f"{r['file']}: contains the place it was taken (GPS). Remove it, and turn off location for the camera")
                w, h = ImageOps.exif_transpose(im).size
        except OSError:
            problems.append(f"{r['file']}: can't be opened as a photo")
            continue
        x, y, c = r["circle"]
        if not (0 <= x < w and 0 <= y < h):
            problems.append(f"{r['file']}: the cornea circle is outside the photo")
        if c < MIN_R:
            small.append(r["file"])
    count = {l: tuple(len({r["patient_id"] for r in rows if r[l] == v}) for v in "10") for l in labels}
    return rows, problems, small, count


def main(manifest, photo_dir, meta=META):
    with open(meta) as f:
        labels = json.load(f)["labels"]
    rows, problems, small, count = check(manifest, photo_dir, labels)
    print(f"{len(rows)} photos, {len({(r['patient_id'], r['eye']) for r in rows})} eyes, {len({r['patient_id'] for r in rows})} patients")
    print(f"{'condition':28s}{'patients with':>15}{'without':>9}")
    for l, (a, b) in count.items():
        print(f"{l:28s}{a:15d}{b:9d}" + (f"   main condition, target {TARGET} of each" if l in MAIN else ""))
    if small:
        print(f"{len(small)} photos have a cornea under {2 * MIN_R} px across, which the app would refuse: {', '.join(small[:10])}")
    if problems:
        raise SystemExit("PROBLEMS:\n  " + "\n  ".join(problems))
    print("No problems found.")


if __name__ == "__main__":
    main(*sys.argv[1:4])
