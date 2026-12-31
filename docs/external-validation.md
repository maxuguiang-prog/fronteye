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
Before the first photo:
- Get ethics approval and written consent. Photos of eyes are health data: use codes, not names, and keep them out of this repo.
- Freeze the model. Write down the conditions, the target sensitivity and specificity, and the number of patients.

Collecting:
- **Patients:** none who are in SLID or in any phone photos used for training. Include healthy eyes and look-alike conditions, and take patients
  one after another as they come, not picked as clear examples.
- **Photos:** taken with a phone and its flashlight, as the app does. Up to five per eye. Several phone models, and a range of skin tones, ages and lighting.
- **Diagnosis:** by an ophthalmologist or optometrist who examined the patient and did not see the app's result. A second reader
  is better, with disagreements settled before scoring. Leave a condition empty if it was not assessed. Never enter 0 for "don't know".
- **Photos that fail:** record how many eyes couldn't be photographed well enough. The script sees only the photos you give it.

Rough number of patients *with* a condition needed for a 95% interval, if sensitivity is about 0.90:

| Interval | Patients with the condition |
|---|---|
| ±0.10 | 35 |
| ±0.05 | 139 |

The same numbers apply to patients *without* it, for specificity. A condition with only a handful of patients has no usable result.

### Manifest
One row per photo; `x,y,r` is the cornea circle in pixels of the upright photo.

```
file,patient_id,eye,diagnosed_by,x,y,r,keratitis,corneal_scar,cataract,pterygium,pinguecula,red_eye,subconj_hemorrhage,growth_or_spot,corneal_dystrophy,lens_implant_or_dislocation
site1_0001_a.jpg,site1-0001,left,ophthalmologist,1510,2020,610,1,0,,0,0,1,0,0,0,0
```

### Reading the result
- Each condition has its own table, counted in eyes. The interval's width is set by the number of patients, since eyes of one patient are alike.
- "Unsure" counts as not detected, and is also listed separately.
- PPV and NPV depend on how common the condition is among the patients you collected, so they don't carry over to the public.
- The cornea circle is marked by hand, so the camera guidance and the automatic centring are not tested.
- If you change the model or cut-offs because of these results, these patients are no longer a test set. You need new ones.
