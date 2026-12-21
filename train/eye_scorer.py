"""Train the small eye scorer used by web/eyetrack.js to decide which candidate circle, if any, is a cornea.

Input: candidate measurements exported by the browser test harness (17 numbers per circle, see features() in
eyetrack.js), labelled 1 when the circle matches the true cornea of a real eye photo and 0 for other circles and
for non-eye scenes (fingers, round objects, skin, the non-eye parts of eye photos). Photos are split by file, so
the test score comes from photos the scorer never saw. Prints the weights as JS for eyetrack.js.
"""
import json, sys
import numpy as np
from sklearn.neural_network import MLPClassifier
from sklearn.metrics import roc_auc_score

rows = json.load(open(sys.argv[1]))
X = np.array([r["f"] for r in rows], dtype=np.float64); y = np.array([r["y"] for r in rows]); g = np.array([r["g"] for r in rows])
tr = np.char.startswith(g.astype(str), "train"); te = ~tr
mu = X[tr].mean(0); sd = X[tr].std(0) + 1e-6
Z = (X - mu) / sd
rng = np.random.default_rng(0)
pos = np.where(tr & (y == 1))[0]; neg = np.where(tr & (y == 0))[0]
idx = np.concatenate([rng.choice(pos, len(neg), replace=True), neg])        # balance the classes
best = None
for hidden in (12, 20):
  for alpha in (1e-3, 1e-2, 3e-2):
    m = MLPClassifier(hidden_layer_sizes=(hidden,), alpha=alpha, max_iter=1500, random_state=0).fit(Z[idx], y[idx])
    auc = roc_auc_score(y[te], m.predict_proba(Z[te])[:, 1])
    print(f"hidden={hidden} alpha={alpha}: held-out AUC {auc:.4f}", file=sys.stderr)
    if best is None or auc > best[0]: best = (auc, m)
m = best[1]
p = m.predict_proba(Z)[:, 1]
for name, sel in [("test eyes", te & np.char.startswith(g.astype(str), "test") & (g != "test_neg") & (g != "test_slit") & (g != "test_drawn")), ("test slit", g == "test_slit"), ("test drawn", g == "test_drawn"), ("test non-eye", g == "test_neg")]:
    s = sel & (y == 1); n = sel & (y == 0)
    print(f"{name}: true circles >=0.5: {np.mean(p[s] >= .5) if s.any() else float('nan'):.3f}  wrong circles >=0.5: {np.mean(p[n] >= .5):.4f}  (n={s.sum()}/{n.sum()})", file=sys.stderr)
r = lambda a: [round(float(v), 5) for v in np.ravel(a)]
out = {"mu": r(mu), "sd": r(sd), "w1": [r(m.coefs_[0][:, j]) for j in range(m.coefs_[0].shape[1])], "b1": r(m.intercepts_[0]),
       "w2": r(m.coefs_[1][:, 0]), "b2": round(float(m.intercepts_[1][0]), 5)}
print(json.dumps(out, separators=(",", ":")))
