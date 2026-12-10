# Pilot Study Archive (`P_00`–`P_16`, Archived 2026-12-10)

This directory archives all telemetry collected in AWS (`s3://adas-gaze-study-logs-334333507672/logs/latest/` and DynamoDB `adas-gaze-study-sessions-334333507672`, `ap-northeast-2`) prior to freezing the **`v3_split`** formal empirical protocol (`P_20+`).

## 1. Contents

- `pilot_study_db.sqlite` — Reproducible SQLite 3 database containing 4 tables: `sessions` (17 rows), `trials` (420 rows), `surveys` (273 rows), and `archive_metadata`.
- `sessions/` — Raw participant JSON bundles (`P_00.json`–`P_16.json`).
- `dynamodb_sessions_snapshot.json` — Raw DynamoDB `Scan` snapshot of block-level summaries.
- `pilot_trials.csv` — Flattened trial-level dataset with `cohort` classification (420 rows).
- `pilot_surveys.csv` — Flattened progressive 0–10 survey dataset with `cohort` classification (273 rows).

## 2. Cohort Inventory & Summary Metrics

The 17 archived sessions span **3 incompatible pilot iterations** and therefore **must not be pooled** for formal hypothesis testing:

| Cohort | Participants | Complete | Protocol & Key Differences |
| :--- | :--- | ---: | :--- |
| **`v1_2part`** *(Nov 16 – Dec 8)* | `P_00, P_01, P_02, P_03, P_06, P_07, P_08` | 4 real webcam *(+1 E2E `P_00`, +1 simulation `P_01`, +1 incomplete `P_02`)* | Part 1 blind audio (no hazard cars, 4 zones: L/R/Rear/Front) + Part 2 Mono Persistent vs. Gaze-Contingent 3D (no Stereo Persistent block). |
| **`v2_pre1510`** *(Dec 9, 12:15–14:52 KST)* | `P_09, P_10*, P_04, P_05, P_11` | 4 *(`P_10` incomplete + 200 s RT pause outlier)* | Unified 3-block (`Mono`, `Stereo`, `3D Gaze`), **visible red-ring hazard cars in mirrors**, webcam gaze + retries across all 3 blocks. |
| **`v2_post1510`** *(Dec 9, 15:31–16:04 KST)* | `P_12, P_13, P_14, P_15, P_16` | 5 | Unified 3-block after `735c881` deploy: Mono/Stereo used **1-shot key/click**, 3D used **webcam gaze + retries**, **visible hazard cars still present**. |

### Observed Trial & Survey Results by Cohort

- **`v1_2part` (Part 1, blind audio, no cars, 56 trials/condition):**
  - Accuracy: Mono `39.3%` (RT `1945 ms`) < Stereo `53.6%` (RT `2010 ms`) < 3D Spatial `62.5%` (RT `1517 ms`).
  - Directional Clarity (0–10): Mono `4.14` < Stereo `5.93` < 3D Spatial `6.79`.
- **`v2_pre1510` (5 participants, 24–30 trials/condition, visible cars + all webcam gaze):**
  - 1st-Try / Resolved Accuracy: Mono `54.2% / 95.8%`, Stereo `33.3% / 80.0%`, 3D Gaze `43.3% / 83.3%`.
  - Mean Alarm Duration / Wasted: Mono `3086 ms` (`1609 ms` wasted), Stereo `3307 ms` (`1115 ms` wasted), 3D Gaze `1830 ms` (`0 ms` wasted).
- **`v2_post1510` (`P_12`–`P_16`, 30 trials/condition, visible cars + key/click vs. webcam asymmetry):**
  - 1st-Try / Resolved Accuracy: Mono `76.7% / 76.7%`, Stereo `93.3% / 93.3%`, 3D Gaze `50.0% / 73.3%` (`P_13`–`P_16` Stereo Resolved `95.8%`, 3D Resolved `75.0%`).
  - Mean RT: Mono `1888 ms`, Stereo `1603 ms`, 3D Gaze `1338 ms` (median `1006 ms`).
  - Mean Alarm Duration / Wasted: Mono `3253 ms` (`1057 ms` wasted), Stereo `3104 ms` (`1501 ms` wasted), 3D Gaze `2101 ms` (`0 ms` wasted).
  - Survey Means (`P_12`–`P_16`): Clarity (Stereo `9.40`, 3D `7.80`, Mono `4.70`); Annoyance lower-is-better (Stereo `2.40`, 3D `3.90`, Mono `4.60`); Effort lower-is-better (Stereo `4.00`, Mono `5.40`, 3D `5.60`); Trust (Stereo `7.50`, 3D `6.10`, Mono `4.00`).

## 3. Forensic Diagnosis: Why These Runs Are Archived as Pilot Data

1. **Visible Red-Ring Hazard Cars Confounded Audio Localization:** `GameEngine.spawnStudyHazardCar` rendered a visible vehicle + red ring (`0xf87171`) in the mirrors on every trial. In `v2_post1510`, Mono (`pan = 0`, 33.3% audio chance) scored `76.7%` overall (`100%` on `LEFT_MIRROR`, `80%` on `REAR_MIRROR`), confirming participants solved trials visually via the mirrors rather than by audio.
2. **Input-Modality Asymmetry in `v2_post1510`:** Mono and Stereo accepted instant 1-shot key/click inputs while 3D Gaze required webcam eye-tracking dwell, invalidating direct accuracy/RT comparisons across those blocks.
3. **MediaPipe `REAR_MIRROR` Gaze Failures:** In `v2_post1510`, 6 of 8 timeouts (`75%`) in `GAZE_CONTINGENT_3D` occurred on `REAR_MIRROR` (`P_12`, `P_13`, and `P_14` each went `0/2` on Rear gaze), forcing 4.2 s timeout alarms that inflated annoyance/effort ratings (`P_12`/`P_13` annoyance `6.0` vs. `P_14`/`P_16` `1.0` when Rear worked).
4. **Misleading UI Labels in Pre-Fix Builds:** Prior `StudyCompleteView` displayed `Resolved` (`100%`) beside `1st-Glance` (`4/6`) and summed `wrong_attempts_count` (e.g., `5 wrong` gaze glances across retries) next to per-trial badges.

## 4. How We Use This Archive & Next Protocol (`v3_split`)

- **Methodological Record:** Retained in Git and `pilot_study_db.sqlite` as documented Pilot Rounds 1–3 motivating our hardware-aligned protocol refinements; excluded from formal `v3 Formal` inference in `AdminDashboard` (`cohortFilter = 'V3'`).
- **Frozen `v3_split` Protocol (`P_20+`):**
  1. **Car-Free Highway:** All study hazard cars and ambient mirror traffic are removed during study blocks so localization relies purely on audio.
  2. **Part 1 — Symmetric `A/S/D` Audio Localization (3 × 6 trials):** `MONO_BASELINE`, `STEREO_BASELINE`, and `SPATIAL_3D` (`LEFT_MIRROR`, `REAR_MIRROR`, `RIGHT_MIRROR`), all using identical 1-shot `A`/`S`/`D` (or click) input.
  3. **Part 2 — Symmetric Gaze-Contingent Closed-Loop (2 × 6 trials):** `TRADITIONAL_PERSISTENT` (3.0 s fixed persistent alarm) vs. `GAZE_CONTINGENT_3D` (immediate gaze-triggered auto-mute), both using webcam eye-tracking with upgraded geometric + pitch-normalized `REAR_MIRROR` detection.
