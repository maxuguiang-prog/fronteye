# Validation protocol

Four stages, in this order. The scripts refuse to run out of order.

| Stage | Command | What it saves |
|---|---|---|
| 1. Split by patient | `python train/train.py --data data/slid_cache --out out --patients patients.csv` | `splits.csv`: file, split, patient |
| 2. Keep every prediction | `python train/calibrate.py data/slid_cache out` | `predictions_train.csv`, `predictions_val.csv`; sets the cut-offs on validation images only |
| 3. Freeze | `python train/freeze.py out` | `freeze.json`: SHA-256 of the model, cut-offs and split. **Commit it**, so the date is on record |
| 3b. Internal test, once | `python train/evaluate_test.py data/slid_cache out` | `predictions_test.csv`, `confusion_test.json`, `report.json` |
| 4. External validation | `python train/external_validate.py out manifest.csv photos/ results_site1` | `predictions_images.csv`, `predictions_eyes.csv`, `results.json` |

`python train/confusion.py <predictions.csv>` rebuilds the confusion matrices from any `predictions_*.csv` in the SLID stages,
or from the external `predictions_images.csv` (which counts photos, not eyes).

Checksums can't stop someone deleting `freeze.json` and starting over. The committed file is the evidence that nobody did.

## Stage 1: SLID has no patient IDs
Checked on 31 December 2026 (repo commit `b1c518b`): `Annotations.csv` has only file name, size and annotation columns, files are
numbered 1 to 2617, and the date in the image files is when they were exported in 2024, not when they were taken.
The IDs have to come from the authors (Xu et al., Eye Center, Second Affiliated Hospital of Zhejiang University). Ask for:

> For each file in `Original_Slit-lamp_Images` (1.png to 2617.png), a random code that is the same for all images of one
> patient, and whether it is the left or right eye. No names, hospital numbers or dates are needed.

Save the reply as `patients.csv` with the columns `file,patient_id`. Every image must have an ID, or training stops.

Without IDs, `--lookalike-split` groups similar-looking images. That is not patient-safe: it makes 1,807 groups from 1,119
patients, so some patients must be in more than one group. `freeze.py` then needs `--allow-lookalike-split`, and the reports say so.

## Stage 4: collecting the photos
The study protocol, consent form and case form are kept outside this repo and need an ethics committee's approval first.
Photos of eyes are health data: use study codes, not names, and never put photos or manifests in this repo, which is public.

Collection can start before the final model exists, because nothing is scored until the end. No study photo may be used
to train or tune a model, or to choose between versions.

1. Photograph with the phone's normal camera: flash on, JPEG (not HEIC), location off, up to five photos per eye.
2. Open `tools/mark_photos.html` in a browser on the study computer. It works offline and blocks all network access. Mark
   the cornea on each photo, enter the diagnosis from the case form, and download `manifest.csv`.
3. Run `python train/check_photos.py manifest.csv photos/` on each batch. It finds bad rows, GPS data and corneas the app would
   refuse, and counts patients per condition. It never runs the model.
4. When collection is finished and the model is frozen, run `external_validate.py` once.

**How many patients, and what counts as a pass.** Not set yet. A biostatistician and the clinician lead decide both before the
protocol is registered. The number depends on the pass mark, the model's true performance, the interval method and the
clustering of eyes within patients. There is no fixed rule such as "88 of 100".

The clinic runs the study: its staff recruit patients, take photos and handle records. The model is run on a clinic computer, and
the developer sees only overall results.

### Manifest
`tools/mark_photos.html` writes this file. One row per photo; `x,y,r` is the cornea circle in pixels of the upright photo.

```
file,patient_id,eye,diagnosed_by,x,y,r,keratitis,corneal_scar,cataract,pterygium,pinguecula,red_eye,subconj_hemorrhage,growth_or_spot,corneal_dystrophy,lens_implant_or_dislocation
site1_0001_a.jpg,site1-0001,left,ophthalmologist,1510,2020,610,1,0,,0,0,1,0,0,0,0
```

### Reading the result
- Each condition has its own table, counted in eyes. Photos of one eye are combined into one answer first.
- **The interval is provisional.** It is a Wilson interval whose width is set by the number of patients, a simple stand-in for a real
  patient-clustered method. Replace it with the method in the registered protocol before scoring any study photo.
- Corneal infection is 1 for confirmed or presumed infection, 0 for a non-infectious ulcer, and empty if the cause is uncertain,
  unless the clinician lead defines it differently.
- "Unsure" counts as not detected, and is also listed separately.
- PPV and NPV depend on how common the condition is among the patients you collected, so they don't carry over to the public.
- The photos come from the phone's camera app and the cornea circle is marked by hand, so FrontEye's camera guidance and automatic
  centring are not tested.
- If you change the model or cut-offs because of these results, these patients are no longer a test set. You need new ones.
