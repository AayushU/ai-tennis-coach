# Baseline

Baseline is a personal, open-source iOS app that shows sleep, recovery and strain scores for a Fitbit Air. It reads the band's data from Apple Health and the Google Health API, scores each day against your own 30-day baseline, and keeps everything on your iPhone.

![Home](screenshots/home.png)

## What it does

- **Three daily scores**: sleep performance, recovery and strain.
- **Dashboard**: heart rate variability, resting heart rate, steps, time in heart-rate zones, VO₂ max and calories, each compared with your 30-day norm.
- **Detail screens and trends** for sleep, recovery and strain over 7, 14 or 30 days.

## How it uses your Google data

When you connect Google Health, Baseline asks for read-only access to your activity, health metrics, sleep and profile data. It uses that data only to calculate and display your scores inside the app, on your device. Baseline has no server: your data is not uploaded, shared or sold.

## More

- [Privacy Policy](PRIVACY.md)
- [Terms of Service](TERMS.md)
- [How the scores are calculated](ALGORITHMS.md)
- [Source code and setup instructions](../README.md)

Questions or problems: [open an issue](https://github.com/AayushU/ai-tennis-coach/issues).
