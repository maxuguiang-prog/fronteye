"""Shared rules for an honest evaluation: patient-level splits, saved predictions, and a frozen model.

splits.csv       file,split,group_id,group_source     one row per image; group_source is "patient" only when the ID came
                                                      from the dataset's owners, otherwise "lookalike" (a guess)
predictions_*.csv one row per image and condition: truth, confidence score, cut-off and decision, with the group ID
freeze.json      SHA-256 of the model, its cut-offs and the split, written once by freeze.py
"""
import collections, csv, hashlib, json, math, os
import numpy as np

FROZEN = ["model.onnx", "model_meta.json", "splits.csv"]
PRED_COLS = ["file", "patient_id", "patient_id_source", "split", "render", "condition", "truth", "score", "cutoff", "predicted"]


# ------------------------------------------------------------------------------------------- patients and splits
def stem(name):
    return os.path.splitext(os.path.basename(name.strip()))[0]


def load_patients(path, files):
    """Patient ID of every file, from a CSV with columns file,patient_id. Stops if any image is missing or ambiguous."""
    ids = {}
    with open(path, encoding="utf-8-sig", newline="") as f:
        rd = csv.DictReader(f)
        if not {"file", "patient_id"} <= set(rd.fieldnames or []):
            raise SystemExit(f"{path} needs the columns file,patient_id")
        for r in rd:
            k, p = stem(r["file"]), (r["patient_id"] or "").strip()
            if not p:
                raise SystemExit(f"{path}: no patient_id for {r['file']}")
            if ids.setdefault(k, p) != p:
                raise SystemExit(f"{path}: {r['file']} is listed under two patients")
    missing = [f for f in files if stem(f) not in ids]
    if missing:
        raise SystemExit(f"{path}: {len(missing)} of {len(files)} images have no patient_id, e.g. {missing[:5]}")
    return [ids[stem(f)] for f in files]


def check_disjoint(splits, groups):
    """Raise if any patient (or look-alike group) is in more than one split."""
    seen = collections.defaultdict(set)
    for s, g in zip(splits, groups):
        seen[g].add(s)
    bad = sorted(g for g, s in seen.items() if len(s) > 1)
    if bad:
        raise ValueError(f"{len(bad)} groups are in more than one split, e.g. {bad[:5]}")


def write_splits(out, files, splits, groups, source):
    check_disjoint(splits, groups)
    with open(os.path.join(out, "splits.csv"), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["file", "split", "group_id", "group_source"])
        w.writerows(zip(files, splits, groups, source))


def read_splits(out):
    with open(os.path.join(out, "splits.csv"), newline="") as f:
        rows = {r["file"]: r for r in csv.DictReader(f)}
    check_disjoint([r["split"] for r in rows.values()], [r["group_id"] for r in rows.values()])
    return rows


def split_basis(rows):
    return "patient" if all(r["group_source"] == "patient" for r in rows.values()) else "lookalike"


# ------------------------------------------------------------------------------------------- freezing
def sha256(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def refuse_if_frozen(out):
    if os.path.exists(os.path.join(out, "freeze.json")):
        raise SystemExit(f"{out} is frozen: its model and cut-offs can't change any more. Use a new output folder (a new "
                         "model needs new, unseen test patients).")


def verify_freeze(out):
    p = os.path.join(out, "freeze.json")
    if not os.path.exists(p):
        raise SystemExit(f"{out} is not frozen. Run freeze.py before looking at any test result.")
    with open(p) as f:
        fr = json.load(f)
    changed = [n for n in FROZEN if fr["sha256"].get(n) != sha256(os.path.join(out, n))]
    if changed:
        raise SystemExit(f"Changed since the freeze: {', '.join(changed)}. Results would not be for the frozen model.")
    return fr


# ------------------------------------------------------------------------------------------- scoring
def logit(p):
    p = np.clip(np.asarray(p, np.float64), 1e-5, 1 - 1e-5)      # same limits as combine() in web/app.js
    return np.log(p / (1 - p))


def sigmoid(z):
    return 1 / (1 + np.exp(-z))


def load_model(folder):
    import onnxruntime as ort
    with open(os.path.join(folder, "model_meta.json")) as f:
        meta = json.load(f)
    sess = ort.InferenceSession(os.path.join(folder, "model.onnx"), providers=["CPUExecutionProvider"])
    return meta, lambda x: sess.run(None, {"image": np.asarray(x, np.float32)})[0]


# ------------------------------------------------------------------------------------------- saved predictions
def write_predictions(path, files, groups, sources, splits, render, labels, P, Y, thr):
    """P: scores, Y: truth (1, 0, or NaN for "not assessed"). One row per image and condition."""
    with open(path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(PRED_COLS)
        for i, name in enumerate(files):
            for j, l in enumerate(labels):
                w.writerow([name, groups[i], sources[i], splits[i], render, l, "" if np.isnan(Y[i, j]) else int(Y[i, j]),
                            f"{P[i, j]:.6f}", f"{thr[l]:.6f}", int(P[i, j] >= thr[l])])


def read_predictions(path):
    with open(path, newline="") as f:
        return list(csv.DictReader(f))


# ------------------------------------------------------------------------------------------- confusion matrices
def wilson(k, n, n_eff):
    """95% Wilson interval for k/n, with the width set by n_eff independent units (patients, not photos)."""
    if not n or not n_eff:
        return None
    p, z = k / n, 1.959964
    d = 1 + z * z / n_eff
    c, h = (p + z * z / (2 * n_eff)) / d, z * math.sqrt(p * (1 - p) / n_eff + z * z / (4 * n_eff ** 2)) / d
    return [max(0.0, c - h), min(1.0, c + h)]


def confusion(truth, pred, groups):
    """2x2 table and rates for one condition. Rows with NaN truth are left out."""
    truth, pred, groups = np.asarray(truth, float), np.asarray(pred, bool), np.asarray(groups)
    ok = ~np.isnan(truth)
    t, p, g = truth[ok] == 1, pred[ok], groups[ok]
    c = dict(tp=int((t & p).sum()), fn=int((t & ~p).sum()), fp=int((~t & p).sum()), tn=int((~t & ~p).sum()))
    for name, num, mask in (("sensitivity", c["tp"], t), ("specificity", c["tn"], ~t), ("ppv", c["tp"], p), ("npv", c["tn"], ~p)):
        n, u = int(mask.sum()), len(set(g[mask]))
        c[name] = num / n if n else None
        c[name + "_ci95"] = wilson(num, n, u)
        if name in ("sensitivity", "specificity"):
            c["patients_with" if name == "sensitivity" else "patients_without"] = u
    return c


def summarise(rows):
    """Everything the multi-label confusion matrices need, rebuilt from the rows of one predictions file."""
    labels = list(dict.fromkeys(r["condition"] for r in rows))
    files = list(dict.fromkeys(r["file"] for r in rows))
    fi, li = {f: i for i, f in enumerate(files)}, {l: j for j, l in enumerate(labels)}
    Y, P, G = np.full((len(files), len(labels)), np.nan), np.zeros((len(files), len(labels)), bool), [""] * len(files)
    for r in rows:
        i, j = fi[r["file"]], li[r["condition"]]
        Y[i, j] = float(r["truth"]) if r["truth"] != "" else np.nan
        P[i, j], G[i] = r["predicted"] == "1", r["patient_id"]
    name = lambda v: " + ".join(l for l, on in zip(labels, v) if on) or "none"
    full = ~np.isnan(Y).any(1)
    combos = collections.Counter((name(Y[i] == 1), name(P[i])) for i in np.nonzero(full)[0])
    Yn, Pn = np.c_[Y == 1, (Y == 0).all(1)], np.c_[P, ~P.any(1)]
    return dict(images=len(files), patients=len(set(G)), per_condition={l: confusion(Y[:, j], P[:, j], G) for l, j in li.items()},
                # row: images that truly have the condition; column: how many of those got each prediction
                truth_by_prediction=dict(labels=labels + ["none"], counts=(Yn.T.astype(int) @ Pn.astype(int)).tolist()),
                label_sets=[dict(truth=t, predicted=p, images=n) for (t, p), n in combos.most_common()])


def show(summary, unit="images"):
    f = lambda v, ci: f"{v:.2f} ({ci[0]:.2f}-{ci[1]:.2f})" if v is not None else "-"
    print(f"{summary['images']} {unit}, {summary['patients']} patients/groups. 95% CI counts patients/groups, not {unit}.")
    print(f"{'condition':28s}{'TP':>5}{'FN':>5}{'FP':>5}{'TN':>5}  {'sensitivity':20s}{'specificity':20s}")
    for l, c in summary["per_condition"].items():
        print(f"{l:28s}{c['tp']:5d}{c['fn']:5d}{c['fp']:5d}{c['tn']:5d}  {f(c['sensitivity'], c['sensitivity_ci95']):20s}{f(c['specificity'], c['specificity_ci95']):20s}")


def dump(path, obj):
    with open(path, "w") as f:
        json.dump(obj, f, indent=1)
