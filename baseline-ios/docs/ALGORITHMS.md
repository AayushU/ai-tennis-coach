# How Baseline calculates its scores

Every formula lives in [`BaselineKit/Sources/BaselineKit/ScoreEngine.swift`](../BaselineKit/Sources/BaselineKit/ScoreEngine.swift) and is covered by the tests next to it. Keep this page and that file in sync.

WHOOP does not publish its formulas, so nothing here is a copy of them. The recovery, strain and baseline maths start from [Pulsr](https://github.com/0xCodez/pulsr)'s MIT-licensed engine, which uses published sports-science methods, and were then adapted for a Fitbit tracker. Expect the same shape and direction as WHOOP's numbers, not the same digits.

## Inputs

| Signal | From Google Health API | From Apple Health | Used for |
|---|---|---|---|
| HRV during sleep | `daily-heart-rate-variability` (RMSSD) | `heartRateVariabilitySDNN`, if another device wrote it | Recovery |
| Resting heart rate | `daily-resting-heart-rate` | `restingHeartRate` | Recovery, strain, stress |
| Respiratory rate | `daily-respiratory-rate` | `respiratoryRate` during sleep | Recovery |
| Sleep stages | `sleep` | `sleepAnalysis` | Sleep, recovery |
| Heart rate, per minute | `heart-rate` roll-up, 60 s windows | `heartRate`, 1-minute averages | Strain, zones, stress |
| Steps, 5-minute buckets | `steps` roll-up, 300 s windows | `stepCount` | Dashboard, telling movement from stress |
| Energy | `total-calories`, `active-energy-burned` | `activeEnergyBurned`, `basalEnergyBurned` | Dashboard |
| Workouts | `exercise` | workouts | Activity strain, strength time |
| VO₂ max, SpO₂, skin temperature | `daily-vo2-max`, `daily-oxygen-saturation`, `daily-sleep-temperature-derivations` | `vo2Max`, `oxygenSaturation` | Dashboard |

When both sources are connected, Google Health wins field by field and Apple Health fills the gaps. Two exceptions: the larger step total is kept (the phone counts steps while the band is off), and an RMSSD reading always beats an SDNN one.

A night belongs to the day it ended on. A "nap" that overlaps the night is a second record of the same night (two devices, or one device through two services) and is ignored. A sleep shorter than three hours, or one Google marks as a nap, counts as a nap. Days run midnight to midnight in the phone's time zone.

## Baselines

For each day, the previous 30 days give a mean and standard deviation. While there are few nights the baseline is pulled toward a population prior carrying the weight of four nights:

- ln(HRV): ln 40 ms for RMSSD (ln 45 for SDNN), SD 0.30
- Resting heart rate: 60 ± 5 bpm
- Respiratory rate: 15 ± 1 breaths/min

RMSSD and SDNN are different statistics, so an HRV baseline only ever uses nights of the same kind. Recovery is marked *calibrating* until seven HRV nights exist.

## Recovery (0–100 %)

```
z_hrv   =  (ln HRV − mean) / SD                 clamped to ±3
z_rhr   = −(RHR − mean) / SD                    clamped to ±3
z_resp  = −|resp − mean| / SD                   clamped to −3…0
z_sleep =  (sleep performance − 0.75) / 0.12    clamped to −3…2

with HRV:     composite = (0.60·z_hrv + 0.10·z_rhr + 0.05·z_resp + 0.25·z_sleep) / (sum of the weights present)
              recovery  = 100 / (1 + e^−(1.2·composite + 0.65))        clamped to 1…99

without HRV:  composite = (0.55·z_rhr + 0.05·z_resp + 0.40·z_sleep) / (sum of the weights present)
              recovery  = 100 / (1 + e^−(0.95·composite + 0.62))       clamped to 1…99
```

A zero or negative HRV reading is treated as a sensor dropout and ignored. A night with every signal on its baseline and 75 % sleep performance lands near 66 %. Green is 67 % and up, yellow 34–66 %, red below 34 %.

If a night has no HRV, the result is labelled an estimate. With neither HRV nor resting heart rate there is no recovery score.

The weights, slopes and offsets are fitted to 254 days of one person's WHOOP export, using WHOOP's own HRV, resting heart rate, respiratory rate and sleep performance as inputs and its recovery as the target:

| | Average error against WHOOP | Same colour zone |
|---|---|---|
| With HRV | 6 points | 81 % of days |
| Without HRV | 10 points | not measured |

In that history resting heart rate and respiratory rate add almost nothing once HRV is known, so they keep only a small weight. The fit is one person's data: treat it as a good starting point, not a universal constant. The constants are `ScoreEngine.RecoveryWeights`.

## Strain (0–21)

Heart rate is reduced to one value per minute. Gaps of up to ten minutes are filled by straight-line interpolation; longer gaps (band off the wrist) add nothing.

```
HRR    = (HR − RHR) / (HRmax − RHR)          only minutes with HRR ≥ 0.25 add load
TRIMP += HRR · a · e^(b·HRR)                 Banister 1991; a, b = 0.64, 1.92 (male), 0.86, 1.67 (female), midpoint if unset
strain = 21 · (1 − e^(−TRIMP / 125))
```

If the source gives no resting heart rate for a day, strain and stress use the average of the last 14 reported values, or failing that the 5th percentile of that day's heart rate. HRmax is 208 − 0.7 × age (Tanaka 2001), raised to the highest one-minute heart rate in the stored history if that is higher, unless you set it yourself in Settings. An hour at 80 % of heart-rate reserve scores about 14; a day with no exercise scores 3–6.

Zones 1–5 start at 50, 60, 70, 80 and 90 % of heart-rate reserve (Karvonen). An activity's strain is the same formula over the minutes inside that workout.

The strain target follows recovery: 14–18 on a green day, 10–14 on yellow, 4–10 on red.

## Sleep

```
need = goal (default 7 h 45)
     + 0.06 h × (yesterday's strain − 10)     if that strain was above 10
     + sleep debt
     − yesterday's naps                       never below 75 % of the goal

debt after a night = 0.5 × previous debt + 0.5 × (need before debt − time asleep)     clamped to 0…1 h 30
```

Debt builds from short nights, is paid down by sleeping more than you needed, and fades by half each night.

```
hours vs. needed = min(1, asleep / need)
efficiency       = asleep / (first fall-asleep to final wake-up)
consistency      = 1 − mean(|bedtime Δ|, |wake time Δ| against the previous 4 nights) / 240 min
high sleep stress = share of the night at a stress level of 2 or more

core  = min(hours vs. needed, 0.7) / 0.7
extra = max(0, hours vs. needed − 0.7) / 0.3

performance = 100 · (0.56·core + 0.08·extra + 0.22·consistency + 0.04·efficiency + 0.03·(1 − high sleep stress))
```

Time differences are measured the short way round the clock, so 23:50 and 00:10 are 20 minutes apart.

The shape and weights are fitted to 260 nights of one person's WHOOP export. Two things in that history set the shape:

- WHOOP's score rises steeply until about 70 % of the stated need is met and only slowly after that, so the hours term has two slopes.
- WHOOP gave no night above 90 %, so a perfect night here scores 93 rather than 100.

Using WHOOP's own hours, consistency and efficiency, the formula lands within 3.5 points of WHOOP's score on an average night. On 45 nights scored from this app's own inputs the average error was 4 points. The 240-minute consistency span comes from the same export, where it reproduces WHOOP's consistency figure to within 8 points. The constants are in `ScoreEngine.sleepPerformance`.

## Stress (0–3)

Each minute of heart rate becomes a level, and levels are averaged into five-minute buckets:

```
span   = 0.35 × (HRmax − RHR)
asleep:  level = 3 × clamp((HR − (RHR − 10)) / span)
awake:   level = 3 × clamp((HR − (RHR − 2)) / span × (1 − 0.5 × motion))
motion = clamp(steps per minute / 80)
```

A bucket is labelled *activity* when it falls inside a workout or the cadence is 60 steps a minute or more, and is left out of the day's average. Below 1 is low, 1–2 medium, 2 and above high.

This is heart rate only. WHOOP also uses continuous HRV, which a Fitbit Air does not expose during the day, so daytime readings here are coarser.

## Dashboard comparisons

The small figure under each value is the mean of the previous 30 days. For the weekly rows (zones 1–3, zones 4–5, strength time) the value is the trailing seven days and the comparison is the mean of the three seven-day windows before that. The arrow is green when the change is in the helpful direction, orange when it is not, and a grey dot when the two figures print the same.

## Not a medical device

These scores are estimates for training and curiosity. They do not diagnose anything.
