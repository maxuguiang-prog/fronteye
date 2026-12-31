"""Internal test: score the held-out SLID images once, with the frozen model.

Writes predictions_test.csv (simulated phone photos, views averaged) and predictions_test_slitlamp.csv, the confusion
matrices rebuilt from them (confusion_test.json), and report.json, which the website shows.

Usage: python evaluate_test.py <data_dir> <out_dir>
"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
import calibrate as C, protocol as P, train as T


def main(data, out):
    fr = P.verify_freeze(out)
    path = os.path.join(out, "predictions_test.csv")
    if os.path.exists(path):
        raise SystemExit(f"{path} exists: this frozen model has already been tested.")
    labels, items = T.load_table(data)
    sp = P.read_splits(out)
    te = [it for it in items if sp[it["file"]]["split"] == "test"]
    if not te:
        raise SystemExit("no test images")
    meta, run = P.load_model(out)
    thr = meta["thresholds"]
    multi, Y = C.scores(run, te)
    slit = C.plain_scores(run, te)
    C.save(path, te, sp, "phone_sim_averaged", labels, multi, thr)
    C.save(os.path.join(out, "predictions_test_slitlamp.csv"), te, sp, "slitlamp", labels, slit, thr)
    summary = dict(split_basis=fr["split_basis"], **P.summarise(P.read_predictions(path)))
    P.dump(os.path.join(out, "confusion_test.json"), summary)
    count = lambda s: sum(r["split"] == s for r in sp.values())
    P.dump(os.path.join(out, "report.json"), dict(
        n=dict(train=count("train"), val=count("val"), test=len(te)), split_basis=fr["split_basis"], frozen_at=fr["frozen_at"],
        thresholds=thr, stage2_test_slitlamp=T.metrics(slit, Y, labels, thr), multi_view_test_phone_sim=C.with_healthy(multi, Y, labels, thr)))
    P.show(summary)
    if fr["split_basis"] != "patient":
        print("NOTE: this split is not by patient. The same patient may be in training and test, so these numbers may be too good.")


if __name__ == "__main__":
    main(*sys.argv[1:3])
