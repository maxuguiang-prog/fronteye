"""Tests of the evaluation rules. No dataset, GPU or real model needed.  Usage: python -m pytest train/test_protocol.py"""
import csv, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np, pytest
from PIL import Image
import external_validate as X, freeze, protocol as P

L = ["keratitis", "pterygium"]


def write(path, rows):
    with open(path, "w", newline="") as f:
        csv.writer(f).writerows(rows)
    return str(path)


def test_patients_match_across_extensions_and_every_image_needs_one(tmp_path):
    p = write(tmp_path / "p.csv", [["file", "patient_id"], ["1.png", "A"], ["2.png", "A"], ["3.png", "B"]])
    assert P.load_patients(p, ["1.jpg", "2.jpg", "3.jpg"]) == ["A", "A", "B"]
    with pytest.raises(SystemExit, match="1 of 2 images have no patient_id"):
        P.load_patients(p, ["1.jpg", "4.jpg"])
    with pytest.raises(SystemExit, match="two patients"):
        P.load_patients(write(tmp_path / "q.csv", [["file", "patient_id"], ["1.png", "A"], ["1.jpg", "B"]]), ["1.jpg"])


def test_a_patient_in_two_splits_is_refused(tmp_path):
    with pytest.raises(ValueError, match="more than one split"):
        P.write_splits(tmp_path, ["1", "2"], ["train", "test"], ["A", "A"], ["patient"] * 2)


def test_patient_split_keeps_patients_whole():
    T = pytest.importorskip("train")
    rng = np.random.default_rng(0)
    ids = [f"p{i}" for i in rng.integers(0, 120, 400)]
    items = [dict(y=y.astype(np.float32)) for y in rng.random((400, 2)) < 0.2]
    split = T.assign_split(T.patient_groups(ids), items, L)
    P.check_disjoint(split, ids)
    assert set(split) == {"train", "val", "test"} and 0.6 < split.count("train") / 400 < 0.8


def test_confusion_from_saved_predictions(tmp_path):
    nan = np.nan
    scores = np.array([[.9, .1], [.8, .7], [.1, .9], [.2, .1], [.9, .2]])
    truth = np.array([[1, 0], [1, 1], [1, nan], [0, 0], [0, 0]])
    f = str(tmp_path / "pred.csv")
    P.write_predictions(f, list("abcde"), ["A", "A", "B", "C", "D"], ["patient"] * 5, ["test"] * 5, "phone", L, scores, truth, dict.fromkeys(L, .5))
    s = P.summarise(P.read_predictions(f))
    k, p = s["per_condition"]["keratitis"], s["per_condition"]["pterygium"]
    assert (k["tp"], k["fn"], k["fp"], k["tn"], k["patients_with"]) == (2, 1, 1, 1, 2)
    assert (p["tp"], p["fn"], p["fp"], p["tn"]) == (1, 0, 0, 3)          # image c was not assessed for pterygium
    assert s["truth_by_prediction"]["labels"] == L + ["none"]
    assert s["truth_by_prediction"]["counts"][0] == [2, 2, 0]             # of 3 keratitis images: 2 and 2 flagged, none empty
    assert sum(c["images"] for c in s["label_sets"]) == 4


def test_interval_counts_patients_not_photos():
    many = P.confusion([1] * 10, [1] * 9 + [0], list(range(10)))["sensitivity_ci95"]
    one = P.confusion([1] * 10, [1] * 9 + [0], [0] * 10)["sensitivity_ci95"]
    assert one[1] - one[0] > many[1] - many[0]
    assert np.allclose(many, [0.5958, 0.9821], atol=1e-3)                 # textbook Wilson 9/10


def test_website_decision_rule():
    thr = np.array([.5])
    assert X.decide(np.array([[.9]] * 7 + [[.4]] * 3), thr)[1] == ["yes"]
    assert X.decide(np.array([[.99]] * 6 + [[.4]] * 4), thr)[1] == ["unsure"]
    assert X.decide(np.array([[.1]] * 7 + [[.6]] * 3), thr)[1] == ["no"]


@pytest.fixture
def frozen(tmp_path, monkeypatch):
    d = tmp_path / "out"
    d.mkdir()
    (d / "model.onnx").write_bytes(b"model")
    (d / "predictions_val.csv").write_text("x")
    P.dump(d / "model_meta.json", dict(labels=L, thresholds=dict.fromkeys(L, .5), size=8, mean=[0] * 3, std=[1] * 3))
    P.write_splits(d, ["1.jpg", "2.jpg"], ["train", "test"], ["A", "B"], ["patient"] * 2)
    # stand-in model: keratitis score = red, pterygium score = green
    monkeypatch.setattr(P, "load_model", lambda o: (json.load(open(os.path.join(o, "model_meta.json"))), lambda x: x[:, :2].mean((2, 3))))
    monkeypatch.setattr(sys, "argv", ["freeze.py", str(d)])
    freeze.main()
    return d


def test_freeze_blocks_changes(frozen):
    P.verify_freeze(frozen)
    with pytest.raises(SystemExit, match="is frozen"):
        P.refuse_if_frozen(frozen)
    with pytest.raises(SystemExit, match="is frozen"):
        freeze.main()
    m = json.load(open(frozen / "model_meta.json"))
    m["thresholds"]["keratitis"] = .4
    P.dump(frozen / "model_meta.json", m)
    with pytest.raises(SystemExit, match="Changed since the freeze: model_meta.json"):
        P.verify_freeze(frozen)


def test_lookalike_split_is_not_frozen_silently(frozen):
    (frozen / "freeze.json").unlink()
    P.write_splits(frozen, ["1.jpg"], ["train"], ["lookalike-0001"], ["lookalike"])
    with pytest.raises(SystemExit, match="not based on patient IDs"):
        freeze.main()


HEAD = ["file", "patient_id", "eye", "diagnosed_by", "x", "y", "r"] + L


def photos(tmp_path):
    d = tmp_path / "photos"
    d.mkdir()
    for n, c in dict(a1=(250, 10, 10), a2=(240, 10, 10), b=(10, 250, 10), c=(12, 11, 10)).items():
        Image.new("RGB", (100, 100), c).save(d / (n + ".png"))
    return str(d)


def test_external_validation_end_to_end(frozen, tmp_path):
    c = ["ophthalmologist", 50, 50, 15]
    m = write(tmp_path / "m.csv", [HEAD, ["a1.png", "S1", "left", *c, 1, 0], ["a2.png", "S1", "left", *c, 1, 0],
                                   ["b.png", "S2", "left", *c, 0, ""], ["c.png", "S3", "right", *c, 1, 0]])
    out = tmp_path / "ext"
    X.main(str(frozen), m, photos(tmp_path), str(out))
    r = json.load(open(out / "results.json"))
    k, p = r["per_condition"]["keratitis"], r["per_condition"]["pterygium"]
    assert (r["photos"], r["eyes"], r["patients"]) == (4, 3, 3)
    assert (k["tp"], k["fn"], k["fp"], k["tn"]) == (1, 1, 0, 1)            # two photos of one eye count once
    assert (p["tn"], p["not_assessed"]) == (2, 1)
    assert len(P.read_predictions(out / "predictions_images.csv")) == 4 * len(L)
    with pytest.raises(SystemExit, match="exists"):
        X.main(str(frozen), m, str(tmp_path / "photos"), str(out))


@pytest.mark.parametrize("row,why", [
    (["a1.png", "A", "left", "ophthalmologist", 50, 50, 15, 1, 0], "used to develop the model"),
    (["a1.png", "S1", "left", "friend", 50, 50, 15, 1, 0], "diagnosed_by"),
    (["a1.png", "", "left", "optometrist", 50, 50, 15, 1, 0], "no patient_id"),
    (["zz.png", "S1", "left", "optometrist", 50, 50, 15, 1, 0], "photo not found"),
    (["a1.png", "S1", "left", "optometrist", "", 50, 15, 1, 0], "must be numbers"),
    (["a1.png", "S1", "left", "optometrist", 50, 50, 15, "maybe", 0], "must be 1, 0 or empty")])
def test_unusable_external_rows_are_refused(frozen, tmp_path, row, why):
    with pytest.raises(SystemExit, match=why):
        X.main(str(frozen), write(tmp_path / "m.csv", [HEAD, row]), photos(tmp_path), str(tmp_path / "ext"))


def test_check_photos_counts_patients_and_finds_locations(frozen, tmp_path):
    import check_photos as K
    d, c = photos(tmp_path), ["ophthalmologist", 50, 50, 15]
    m = write(tmp_path / "m.csv", [HEAD, ["a1.png", "S1", "left", *c, 1, 0], ["a2.png", "S1", "right", *c, 1, ""], ["b.png", "S2", "left", *c, 0, 0]])
    rows, problems, small, count = K.check(m, d, L)
    assert count == dict(keratitis=(1, 1), pterygium=(0, 2)) and not problems and len(small) == 3
    e = Image.Exif()
    e.get_ifd(0x8825)[1] = "N"
    Image.new("RGB", (100, 100)).save(os.path.join(d, "g.jpg"), exif=e)
    m = write(tmp_path / "n.csv", [HEAD, ["g.jpg", "S1", "left", "optometrist", 500, 50, 95, 1, 0]])
    _, problems, small, _ = K.check(m, d, L)
    assert "GPS" in problems[0] and "outside" in problems[1] and not small
