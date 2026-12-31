"""Stage 3: freeze the model and its cut-offs. Run once, after calibrate.py and before any test result is looked at.

Writes freeze.json with the SHA-256 of the model, model_meta.json (which holds the cut-offs) and splits.csv. After this,
train.py and calibrate.py refuse to touch the folder, and the test scripts refuse to run if a file changed.
Commit freeze.json, so that its date is on record.

Usage: python freeze.py <out_dir> [--allow-lookalike-split]
"""
import argparse, datetime, os
import protocol as P


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--allow-lookalike-split", action="store_true",
                    help="freeze a model whose split is not by patient; its internal test result can't be called patient-independent")
    a = ap.parse_args()
    P.refuse_if_frozen(a.out)
    if not os.path.exists(os.path.join(a.out, "predictions_val.csv")):
        raise SystemExit("No predictions_val.csv: run calibrate.py first, so that the cut-offs are final.")
    basis = P.split_basis(P.read_splits(a.out))
    if basis != "patient" and not a.allow_lookalike_split:
        raise SystemExit("This split is not based on patient IDs. Retrain with --patients, or pass --allow-lookalike-split.")
    fr = dict(frozen_at=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"), split_basis=basis,
              cutoffs=P.load_model(a.out)[0]["thresholds"], sha256={n: P.sha256(os.path.join(a.out, n)) for n in P.FROZEN})
    P.dump(os.path.join(a.out, "freeze.json"), fr)
    print("frozen", fr["frozen_at"], "split basis:", basis)


if __name__ == "__main__":
    main()
