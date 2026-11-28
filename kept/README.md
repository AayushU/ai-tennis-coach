# Kept

A photo sorting and journaling app for iPhone, iPad and Mac. "Kept" is a working
title; rename it freely.

It is an original app in the same category as existing "sort your camera roll,
keep a photo journal" apps. The name, icon, interface and code are its own.

## Status

Read this before anything else.

| Part | State |
| --- | --- |
| `KeptCore` (logic library) | Compiles. 64 unit tests pass (Swift 6.0, Linux). |
| `Kept` (SwiftUI app, about 4,200 lines) | Syntax-checked only. **Never compiled against Apple's SDKs and never run.** |
| `Kept.xcodeproj` | Hand-written. Structure validated by a parser, never opened in Xcode. |

The app was written on Linux, where SwiftUI, PhotoKit, Vision, SwiftData and
StoreKit do not exist. One read-through review has been done and its findings
fixed, but a review is not a compiler. Expect to fix some compile errors on the first build in
Xcode, and expect real-device behaviour (gesture feel, scan speed on a large
library, iCloud sync timing) to need tuning. Nothing here has been through App
Review.

## What it does

| Feature | Platforms | Where |
| --- | --- | --- |
| Swipe to keep or delete, with undo and a review tray | iPhone, iPad | `Views/SwipeSortView.swift` |
| Clean Up: duplicates, screenshots, blurry shots, big videos | Mac | `Views/CleanUpView.swift` |
| Journal: a paper-style page per day with photos, stickers, tape and text | all | `Views/Journal*`, `Views/Page*` |
| Suggested days: trips, first visits, birthdays, unusually busy days | all | `KeptCore/DayAnalyzer.swift` |
| Footprints: a map of where photos were taken | all | `Views/FootprintsView.swift` |
| Discover: search by what is in a photo | Mac | `Views/DiscoverView.swift` |
| Archive: copy old originals to your own drive, verify, then remove | Mac | `Views/ArchiveView.swift` |
| Journal sync through the user's iCloud | all | `Services/JournalStore.swift` |
| Handoff: continue the open page on another device | all | `Views/PageEditorView.swift` |
| One-time Pro purchase, daily free allowance | all | `Services/Store.swift` |

Two rules hold everywhere:

- **Nothing is deleted without confirmation.** Swipes and selections only fill a
  queue. Deleting takes an explicit confirm in the app, then the system's own
  prompt, and the items go to Recently Deleted for 30 days.
- **Analysis stays on the device.** Hashing, blur scoring, classification and
  search use on-device frameworks. There is no server and no account. Two things
  do use the network: iCloud, for the user's own journal, and Apple's geocoder,
  which receives a coordinate (never a photo) to turn it into a place name.

## Build

Requires Xcode 16 or later, iOS 17+, macOS 14+.

1. Open `Kept.xcodeproj`.
2. Select the Kept target, then Signing & Capabilities, and choose your team.
3. Change the bundle identifier `app.kept.Kept` and the iCloud container
   `iCloud.app.kept.Kept` (in both files under `Config/`) to ones you own.
4. To test purchases locally: Product, Scheme, Edit Scheme, Run, Options, and set
   StoreKit Configuration to `Config/Products.storekit`.
5. Run on "My Mac" or an iPhone.

iCloud needs a paid developer account. Without one, delete the three iCloud and
push keys from both entitlements files; the journal then stays on the device and
everything else works.

If the project file does not open, create a new Multiplatform App project named
Kept, replace its source folder with `Kept/`, add `KeptCore` through File, Add
Package Dependencies, Add Local, and copy the build settings from the bottom of
`Kept.xcodeproj/project.pbxproj`.

Run the logic tests without Xcode:

```bash
cd KeptCore
```

```bash
swift test
```

## Layout

```
KeptCore/     Pure Swift. Every decision the app makes, testable anywhere.
Kept/         The app. Services talk to Apple frameworks; Views are SwiftUI.
Config/       Info.plist additions, entitlements, StoreKit test products.
```

`KeptCore` holds the parts worth being sure about:

- `Duplicates.swift` groups exact and near duplicates across the whole library
  without comparing every pair. A test checks it finds exactly what brute force
  finds.
- `ImageMetrics.swift` has the perceptual hash and the blur score.
- `JournalPage.swift` is the page document and its merge, so edits made on two
  devices both survive. Tests check the merge is order-independent.
- `PageComposer.swift` lays out a first draft of a page. Tests check nothing
  lands off the paper.
- `DayAnalyzer.swift`, `Geo.swift`, `Search.swift`, `Archive.swift`,
  `Cleanup.swift` cover suggestions, map clustering, search ranking, archive
  planning, and the deletion queue, quota and entitlement rules.

## Known gaps

- **Search is label-based.** Discover uses the system image classifier plus word
  embeddings, so "cat on the sofa" finds photos labelled with both a cat and a
  couch. It does not understand relationships the way an image-text embedding
  model would. Swapping one in means replacing `SearchEngine` and the label pass
  in `LibraryIndexer`.
- **Sync conflicts.** Pages merge item by item when both copies are on the
  device (a page open while a remote edit arrives, or two pages created for the
  same day). Two offline edits to the same stored page fall back to CloudKit's
  last-writer-wins.
- **File sizes** come from an undocumented property on `PHAssetResource`. It is
  widely used, but it is not public API.
- **Pro gating is a guess.** Free tier: 30 swipes a day on iPhone and iPad, 30
  deletions a day on Mac. Pro removes both limits and unlocks Archive. Prices
  live in App Store Connect; the product identifiers are in
  `KeptCore/Cleanup.swift`.
- **Clean Up, Discover and Archive are Mac-only** by choice. The code is not
  Mac-specific apart from Archive's folder bookmark, so enabling them on iPad is
  a small change in `AppSection.available`.
- No localisation, no onboarding beyond the permission screen, no page export.
