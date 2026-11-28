# Baseline

Sleep, recovery and strain scores for a **Fitbit Air**, as a native iOS app. It reads the band's data from Apple Health and the Google Health API, scores every day against your own 30-day baseline, and keeps everything on the phone.

| Home | Stress and the week | Recovery | Sleep |
|---|---|---|---|
| ![Home](docs/screenshots/home.png) | ![Stress monitor and weekly chart](docs/screenshots/home-stress.png) | ![Recovery](docs/screenshots/recovery.png) | ![Sleep](docs/screenshots/sleep.png) |

| Sleep stages | Strain | Zones | Trends |
|---|---|---|---|
| ![Sleep stages](docs/screenshots/sleep-stages.png) | ![Strain](docs/screenshots/strain.png) | ![Heart-rate zones](docs/screenshots/strain-zones.png) | ![Trends](docs/screenshots/trends.png) |

Screenshots show the built-in demo data.

## What it shows

- **Three scores**: sleep performance (%), recovery (%, green / yellow / red) and strain (0–21, or as a percentage if you prefer).
- **Dashboard**: HRV, resting heart rate, steps, weekly time in heart-rate zones 1–3 and 4–5, weekly strength time, VO₂ max and calories, each against your 30-day norm with a trend arrow.
- **Stress monitor**: a 0–3 level from last night's bedtime to now.
- **Strain & recovery** for the last seven days, plus sleep debt and sleep efficiency.
- **Detail screens**: recovery (HRV, resting HR, respiratory rate, sleep performance), sleep (hours vs. needed, consistency, efficiency, high sleep stress, stages, tonight's need) and strain (heart rate, zones, activities).
- **Trends** over 7, 14 or 30 days.

How each number is calculated: [docs/ALGORITHMS.md](docs/ALGORITHMS.md).

## Where the data comes from

```
Fitbit Air ──▶ Google Health app ──┬──▶ Apple Health ──────────▶ Baseline
                                   └──▶ Google Health API ─────▶ Baseline
```

- **Apple Health** is the quick path: one permission sheet and Baseline has heart rate, resting heart rate, respiratory rate, sleep stages, steps, energy and workouts.
- **Google Health API** is needed for **HRV**. Google's app shares most things with Apple Health but not HRV, and recovery leans on HRV more than anything else. Without it Baseline still shows a recovery figure, labelled as an estimate.

Connect both for the best result. Google Health is then the main source and Apple Health fills gaps.

## Run it on your iPhone

You need a Mac with Xcode 16 or later and an iPhone on iOS 17 or later. A free Apple ID is enough; apps installed that way stop opening after seven days until you run them again from Xcode.

1. Open `baseline-ios/Baseline.xcodeproj` in Xcode.
2. Select the **Baseline** target → **Signing & Capabilities** → choose your team, and change the bundle identifier from `com.example.baseline` to something of your own (for example `com.yourname.baseline`).
3. Plug in your iPhone, pick it as the run destination and press Run.
4. On first launch choose **Look around with demo data** to see every screen straight away, or connect a source.

HealthKit does not exist in the iOS Simulator's sample data, so use demo mode there.

### Connect Apple Health

1. In the **Google Health** app (version 5.05 or later): profile → **Partner apps** → **Apple Health**, and allow the data types.
2. In Baseline: **Connect Apple Health** and allow everything on the sheet.

If readings are missing later, check the iPhone's **Health** app → Sharing → Apps → Baseline.

### Connect Google Health (for HRV)

Google requires every app to bring its own OAuth client, so this takes about ten minutes once. No billing account is needed.

1. Create a project at [console.cloud.google.com/projectcreate](https://console.cloud.google.com/projectcreate).
2. Enable the **Google Health API** in the API Library.
3. Open **Google Auth Platform** and finish **Get started**: any app name, your email, audience **External**.
4. **Audience** → **Test users** → add your own Google account (the one your Fitbit data is in).
5. **Data Access** → **Add or remove scopes** → search "Google Health API" and tick these four read-only scopes:
   - `…/auth/googlehealth.activity_and_fitness.readonly`
   - `…/auth/googlehealth.health_metrics_and_measurements.readonly`
   - `…/auth/googlehealth.sleep.readonly`
   - `…/auth/googlehealth.profile.readonly`
6. **Clients** → **Create client** → application type **iOS** → enter the bundle identifier you chose in Xcode. Copy the client ID (it ends in `.apps.googleusercontent.com`).
7. **Audience** → **Publish app**. While an app is in "Testing", Google's refresh tokens expire after seven days and you would have to sign in again every week.
8. In Baseline: **Settings** → paste the client ID → **Connect**. Google warns that it has not verified the app; that is expected for a personal client. Choose **Advanced** → continue.

The first sync pulls 45 days of history so the baseline is ready immediately.

## How it is built

```
baseline-ios/
├── Baseline.xcodeproj
├── Baseline/                 SwiftUI app (iOS 17+, Swift Charts, HealthKit)
│   ├── Data/                 HealthKit reader, Google sign-in (PKCE, Keychain), app model
│   └── Views/                Home, detail screens, trends, settings
├── BaselineKit/              Swift package with no Apple-only dependencies
│   ├── Sources/BaselineKit/  Models, ScoreEngine, Dashboard, Google Health client, demo data, cache
│   └── Tests/                43 unit tests
└── docs/ALGORITHMS.md
```

The scoring core is a plain Swift package, so it runs and is tested on Linux:

```
cd baseline-ios/BaselineKit && swift test
```

GitHub Actions runs those tests and builds the app for the iOS Simulator on every push that touches `baseline-ios/`.

## What has and has not been verified

- The scoring engine, dashboard maths, cache and Google Health client are unit-tested. The client is tested against mocked responses written from the API's discovery document, not against a live account.
- The app is compiled by CI and the screenshots above come from a simulator run with demo data.
- It has **not** been run against a real Fitbit Air, a real Google Health account or real Apple Health data. Expect to find rough edges on the first real sync: field availability for the Air in particular (VO₂ max, skin temperature) is taken from Google's API description, not observed.
- Scores will not match WHOOP's. The method is similar in spirit, and the personal baseline makes day-to-day movement meaningful, but WHOOP's formulas are private and its strap measures HRV differently.

## Credits

- Recovery, strain and baseline maths adapted from [Pulsr](https://github.com/0xCodez/pulsr) (MIT).
- Google Health API request and response shapes checked against the API discovery document and the [google-health-cli](https://github.com/Google-Health-API/google-health-cli) (Apache-2.0).
- Banister (1991) TRIMP, Karvonen heart-rate reserve, Tanaka (2001) maximum heart rate.

Baseline is a personal project. It is not affiliated with WHOOP, Fitbit or Google, and it is not a medical device.
