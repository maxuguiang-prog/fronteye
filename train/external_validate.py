"""Stage 4: test the frozen model on new smartphone photos of new patients, each condition on its own.

See docs/external-validation.md for how to collect the photos. The manifest is a CSV with one row per photo:
  file, patient_id, eye (left/right), diagnosed_by, x, y, r    cornea circle in pixels of the upright photo
  and one column per condition: 1 = present, 0 = absent, empty = not assessed (left out of that condition's result)

Photos of the same eye are combined with the website's own rule (web/app.js: scoreViews and combine): two framings per
photo, or five for a single photo; "yes" needs the average over the cut-off and 70% of views agreeing. An "unsure" eye
counts as not detected, and is also counted separately. The website finds the cornea by itself and refuses poor photos;
here the circle is given by hand, so this tests the model and its decision rule, not the camera guidance.

Usage: python external_validate.py <frozen_dir> <manifest.csv> <photo_dir> <new_result_dir>
"""
import collections, csv, datetime, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
from PIL import Image, ImageOps
import protocol as P

QUALIFIED = {"ophthalmologist", "optometrist"}
CROP = 1 / 0.37                                                                                       # TARGET_R in app.js
NUDGES = [(0, 0, 1), (.05, .03, .9), (-.05, -.03, 1.12), (.03, -.05, 1.06), (-.03, .05, .95)]        # NUDGES in app.js
AGREE_YES, AGREE_MAYBE, MAX_PHOTOS = 0.7, 0.4, 5


def load_manifest(path, photo_dir, labels, known_patients):
    with open(path, encoding="utf-8-sig", newline="") as f:
        rd = csv.DictReader(f)
        missing = {"file", "patient_id", "eye", "diagnosed_by", "x", "y", "r", *labels} - set(rd.fieldnames or [])
        if missing:
            raise SystemExit(f"{path}: missing columns {sorted(missing)}")
        rows = [{k: (v or "").strip() for k, v in r.items() if k} for r in rd]
    bad, seen, truth, eyes = [], {}, {}, collections.Counter()
    for n, r in enumerate(rows, 2):
        say = lambda m: bad.append(f"line {n} ({r['file']}): {m}")
        if not r["patient_id"]:
            say("no patient_id")
        elif r["patient_id"] in known_patients:
            say(f"patient {r['patient_id']} was used to develop the model (if it's another person, add a site prefix to the ID)")
        if r["eye"] not in ("left", "right"):
            say("eye must be left or right")
        if r["diagnosed_by"].lower() not in QUALIFIED:
            say(f"diagnosed_by must be one of {sorted(QUALIFIED)}")
        if any(r[l] not in ("0", "1", "") for l in labels):
            say("conditions must be 1, 0 or empty")
        try:
            r["circle"] = tuple(float(r[k]) for k in "xyr")
            if not (np.isfinite(r["circle"]).all() and r["circle"][2] > 0):
                raise ValueError
        except ValueError:
            say("x, y, r must be numbers, r above 0")
        key = (r["patient_id"], r["eye"])
        eyes[key] += 1
        if eyes[key] == MAX_PHOTOS + 1:
            say(f"more than {MAX_PHOTOS} photos of one eye; the website uses {MAX_PHOTOS}")
        if truth.setdefault(key, [r[l] for l in labels]) != [r[l] for l in labels]:
            say("photos of the same eye have different diagnoses")
        p = os.path.join(photo_dir, r["file"])
        if not os.path.isfile(p):
            say("photo not found")
        elif seen.setdefault(P.sha256(p), r["file"]) != r["file"] or sum(q["file"] == r["file"] for q in rows) > 1:
            say("the same photo is listed twice")
    if bad or not rows:
        raise SystemExit(f"{path}: " + ("\n  ".join(["not usable:"] + bad[:30]) if bad else "no photos"))
    return rows


def view(im, circle, nudge, meta):
    x, y, r = circle
    dx, dy, k = nudge
    side = r * CROP
    left, top, s = x - side / 2 + side * (dx + (1 - k) / 2), y - side / 2 + side * (dy + (1 - k) / 2), side * k
    c = im.crop((round(left), round(top), round(left + s), round(top + s))).resize((meta["size"],) * 2, Image.BILINEAR)
    return ((np.asarray(c, np.float32) / 255 - meta["mean"]) / meta["std"]).transpose(2, 0, 1)


def decide(p, thr):
    """combine() in web/app.js: p is views x conditions, returns the averaged score and yes/unsure/no."""
    m, agree = P.sigmoid(P.logit(p).mean(0)), (p >= thr).mean(0)
    return m, ["yes" if a >= t and g >= AGREE_YES else "unsure" if a >= t or g >= AGREE_MAYBE else "no" for a, t, g in zip(m, thr, agree)]


def main(frozen, manifest, photo_dir, out):
    fr = P.verify_freeze(frozen)
    if os.path.exists(out):
        raise SystemExit(f"{out} exists. Each validation goes in a new folder, so no result is overwritten.")
    meta, run = P.load_model(frozen)
    labels, thr = meta["labels"], np.array([meta["thresholds"][l] for l in meta["labels"]])
    rows = load_manifest(manifest, photo_dir, labels, {r["group_id"] for r in P.read_splits(frozen).values()})
    eyes = collections.defaultdict(list)
    for r in rows:
        eyes[r["patient_id"], r["eye"]].append(r)
    val = lambda r: np.array([float(r[l]) if r[l] else np.nan for l in labels])
    img, eye = [], []
    for key, shots in eyes.items():
        ps = []
        for i, r in enumerate(shots):
            im = ImageOps.exif_transpose(Image.open(os.path.join(photo_dir, r["file"]))).convert("RGB")
            nudges = NUDGES if len(shots) == 1 else [NUDGES[0], NUDGES[1 + i % 4]]
            ps.append(run(np.stack([view(im, r["circle"], k, meta) for k in nudges])))
            img.append((r, P.sigmoid(P.logit(ps[-1]).mean(0))))
        eye.append((key, val(shots[0]), len(shots), *decide(np.concatenate(ps), thr)))
    os.makedirs(out)
    P.write_predictions(os.path.join(out, "predictions_images.csv"), [r["file"] for r, _ in img], [r["patient_id"] for r, _ in img],
                        ["patient"] * len(img), ["external"] * len(img), "phone", labels, np.stack([p for _, p in img]),
                        np.stack([val(r) for r, _ in img]), meta["thresholds"])
    with open(os.path.join(out, "predictions_eyes.csv"), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["patient_id", "eye", "photos", "condition", "truth", "score", "cutoff", "decision"])
        for (pid, side), y, n, m, st in eye:
            for j, l in enumerate(labels):
                w.writerow([pid, side, n, l, "" if np.isnan(y[j]) else int(y[j]), f"{m[j]:.6f}", f"{thr[j]:.6f}", st[j]])
    Y, S, G = np.stack([e[1] for e in eye]), np.array([e[4] for e in eye]), [e[0][0] for e in eye]
    per = {}
    for j, l in enumerate(labels):
        per[l] = P.confusion(Y[:, j], S[:, j] == "yes", G)
        per[l].update(unsure_with_condition=int(((S[:, j] == "unsure") & (Y[:, j] == 1)).sum()),
                      unsure_without=int(((S[:, j] == "unsure") & (Y[:, j] == 0)).sum()), not_assessed=int(np.isnan(Y[:, j]).sum()))
    summary = dict(images=len(eye), patients=len(set(G)), per_condition=per)
    P.dump(os.path.join(out, "results.json"), dict(
        run_at=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"), model=fr["sha256"], frozen_at=fr["frozen_at"],
        manifest_sha256=P.sha256(manifest), photos=len(rows), eyes=len(eye), patients=len(set(G)), per_condition=per))
    P.show(summary, "eyes")


if __name__ == "__main__":
    main(*sys.argv[1:5])
