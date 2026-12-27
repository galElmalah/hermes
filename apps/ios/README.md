# Hermes for iOS

Native iPhone app and widgets for Hermes. It talks to the same Cloudflare Worker as the web app,
authenticated with a revocable **device token** (docs/MOBILE_API.md). iOS 17+, SwiftUI, WidgetKit,
no third-party dependencies.

**Just want to use it?** Install it from TestFlight instead of building: email
[galelmalah@gmail.com](mailto:galelmalah@gmail.com?subject=Hermes%20TestFlight%20access) with your
Apple ID email for an invite (see the main README, *iPhone app*).

```
apps/ios/
  project.yml            XcodeGen spec (app "Hermes" + widget extension "HermesWidgets")
  Config/Hermes.xcconfig  team, bundle id, App Group, keychain group (generic defaults)
  Config/Local.xcconfig   your overrides of the above (gitignored; create it)
  CadenceKit/            Swift package: models, API client, storage, formatting, view-models, tests
  App/                   app target: Today, Calendar, Nutrition, Trends, More (Activities, Weight, Athlete, Gear, Journal,
                         Settings, Garmin, Devices)
  Widgets/               widget extension: Today, Week, This week, Form, Next race, Check-in, Add-workout control (iOS 18)
  Shared/                compiled into both targets: Theme, data colours, components, charts, App Intents
  UITests/               simulator UI tests against a local server (HermesUITests target)
  scripts/               linux-test.sh, typecheck-stubs.sh (+ stubs/), fixture capture/check, contract smoke, assets
  ENGINEERING.md         API surface and conventions (start here when changing code)
```

## Build status

Checked against commit `a8d1333` (version 0.1.0, build 15) on 2026-12-27. **Unconfirmed** in this file
marks something the repository cannot prove; replace it with the facts when you know them.

- **Xcode has built this app.** The commit history records TestFlight builds 4, 5, 6 and 14
  (`7d481bc`, `2c701f0`, `bbc2c63`, `0f6ef1f`), and a TestFlight upload needs an Xcode archive signed for
  distribution. No build log or Xcode version is stored in the repository.
- **Unconfirmed: build 15.** `a8d1333` sets the build number to 15, but nothing records that it was
  archived or uploaded. It adds the This week bar, sheet and widget.
- **Unconfirmed: the Xcode version used.** Apple requires
  [Xcode 26 or later](https://developer.apple.com/news/upcoming-requirements/?id=04282026a) for uploads,
  so the December builds were probably made with it.

## Open and run on a Mac

1. **Xcode 16 or newer** (Swift 6 compiler, iOS 18 SDK; deployment target stays iOS 17.0); Xcode 26 or
   newer to upload to TestFlight. Then `brew install xcodegen`. **Unconfirmed:** the oldest Xcode that
   works. The iOS 18 APIs sit behind `#if compiler(>=6.0)` so that Xcode 15 can skip them, but no Xcode 15
   build is recorded.
2. Create `Config/Local.xcconfig` (gitignored; `Config/Hermes.xcconfig` includes it last) with your
   `HERMES_TEAM_ID` (Xcode → Settings → Accounts), `HERMES_BUNDLE_ID`, `HERMES_APP_GROUP` (must start
   with `group.`) and `HERMES_KEYCHAIN_GROUP`. Both targets read them. Optionally `HERMES_SERVER_URL`
   to pre-fill the connect screen in a build that is only for you (leave it empty for TestFlight).
3. `cd apps/ios && xcodegen && open Hermes.xcodeproj` (re-run `xcodegen` after pulling changes to
   `project.yml` or adding files; Info.plists and entitlements are generated, see `.gitignore`).
4. **Signing & Capabilities**, both targets (`Hermes`, `HermesWidgets`): the team comes from the
   xcconfig, signing is automatic. Check that each lists *App Groups* (`$(HERMES_APP_GROUP)`) and
   *Keychain Sharing* (`$(HERMES_KEYCHAIN_GROUP)`); with a paid team Xcode registers both ids. **Unconfirmed:**
   without a team the app may still run in the simulator (the keychain then falls back to the app's own group and
   the App Group container to Application Support), but the widget cannot read the token and shows
   "Connect in the app". If Xcode refuses to build without a team, set one — that is a signing issue,
   not a code issue.
5. Build the **Hermes** scheme for an iPhone simulator (⌘B). If it does not compile, see
   "Known risks". Then Run, connect (below), and walk through `Widgets/README.md`'s
   device checklist. To debug widgets, run the **HermesWidgets** scheme (Xcode asks for the host app).
6. Widgets: long-press the Home Screen → ＋ → Hermes. Controls (iOS 18): Control Center → ＋.

To archive for TestFlight, raise `CURRENT_PROJECT_VERSION` in `Config/Hermes.xcconfig` first. The project
signs automatically; for a manually signed archive, pass `CODE_SIGN_STYLE=Manual`, `HERMES_APP_PROFILE` and
`HERMES_WIDGETS_PROFILE` to `xcodebuild`. **Unconfirmed:** which of the two the TestFlight builds used; no
archive script or export options are in the repository.

### Known risks

**Compile-time.** These were the places most likely to fail in a first Xcode build. The TestFlight
builds mean they compiled with the Xcode version used for them. They are still where to look first if
another version reports errors:

1. **Swift Charts axes and selection**: `Shared/Charts/ChartAxes.swift`, `Shared/Charts/TrackChart.swift`,
   `App/Features/Trends/TrendsSections.swift`. **Unconfirmed:** the charts added in build 15,
   `App/Features/Week/ThisWeekSheet.swift`.
2. **MapKit content builders**: `App/Features/Activities/ActivityMap.swift`.
3. **App Intents metadata**, which only Xcode's extractor checks: `Shared/Intents/HermesIntents.swift`,
   `Shared/Intents/AppOnly/HermesShortcuts.swift`. Every phrase must contain `\(.applicationName)`; errors
   show as "Invalid phrase" or metadata build errors.
4. **Concurrency diagnostics** (warnings in the project's Swift 5 mode): `App/Core/HermesApp.swift`,
   `Widgets/Timeline/SnapshotLoader.swift`, `Shared/Intents/HermesIntents.swift`. SDK annotations differ
   between Xcode versions.
5. **"Unable to type-check this expression in reasonable time"** in a large `body`. Fix by extracting a
   subview.
6. **`@Observable` on a generic class**: `App/Core/Remote.swift`. **Unconfirmed** with Xcode 16.0–16.2,
   which ship an older macro.

**Run-time.** A successful build does not prove these, and the repository has no record of the results.
All are **unconfirmed** until someone checks them on a device:

7. **Sharing between app and widgets**: the token in the shared keychain (`KeychainTokenStore`) and the
   snapshot in the App Group. If it fails, widgets show "Connect in the app" while the app is signed in.
8. **Background refresh and widget reload budgets**: iOS decides when they run.
9. **iOS 18 control**: `Widgets/QuickAddControl.swift` opening `hermes://new` from Control Center.
10. **Siri phrases** being recognised.
11. **Barcode scanning** (`App/Features/Nutrition/BarcodeScanner.swift`): needs a supported device and camera
    access; elsewhere, including the simulator, the app asks for the number instead.

## Connect to your server

Hermes is self-hosted, so the first screen asks for your server's address (your Worker, e.g.
`hermes.yourname.workers.dev`) and its passphrase. The address is saved in the App Group (`ServerStore`)
so the widgets and App Intents use the same server, and pre-fills the screen the next time you sign in.
A build may carry a default (`HERMES_SERVER_URL` → Info.plist `HermesServerURL`); a saved address wins.
After signing in the app opens straight into the tabs on every launch; only a 401 from the server
(device revoked, passphrase changed) or "Sign out" brings the passphrase screen back. Offline,
timeouts and 5xx keep the cached data on screen ("Offline — showing saved data") and are retried with
backoff, when the network path returns (NWPathMonitor) and when the app comes to the foreground.

Local development (Debug builds only; compiled out of Release, whose Info.plist also drops the
local-network ATS exception): launch with `-HermesDebugServerURL http://localhost:5173` (or env
`HERMES_DEBUG_SERVER_URL`); the app shares it with the widgets through the App Group. Start and seed the
server as in the main README (*Run it locally*: `.dev.vars` with `DEMO_MODE=1`, migrations, `pnpm dev`,
`seed-demo.mjs`); the seeded passphrase is `hermes-demo`. Plain HTTP is allowed only for
localhost, `*.local` and private-network addresses.

UI tests (`HermesUITests` target, simulator): nine test files covering sign-in and recovery, activities,
athlete, calendar, workouts and nutrition, against a local server. Pass
`TEST_RUNNER_HERMES_UITEST_SERVER_URL` and `TEST_RUNNER_HERMES_UITEST_PASSPHRASE` to
`xcodebuild … -scheme Hermes test`; without them the tests are skipped. Some files also need ids from your
seeded data (such as `TEST_RUNNER_HERMES_UITEST_LAPS_ACTIVITY_ID`) and skip without them; the comment at the
top of each file in `UITests/` lists its variables. Optional: `TEST_RUNNER_HERMES_UITEST_CONTROL_URL` (a
switchable proxy with `/down` and `/up`) and `TEST_RUNNER_HERMES_UITEST_SCREENSHOTS`. **Unconfirmed:** whether
they pass on build 15.

The app exchanges the passphrase for a device token (`POST /api/auth/devices`) and keeps it in the
shared keychain; the passphrase is not stored. The token expires 30 days after sign-in (server-side);
the next request then gets a 401 and the app shows the passphrase screen, like a revocation. Sign out (More → "Sign out of this iPhone") revokes the
token on the server and removes everything the phone keeps for the account: the token, the snapshot and
cached responses (app and widget), and the widget's check-in record; the widgets then show "Connect in
the app". Revoking the device from the web app, or changing the passphrase, does the same on the
phone's next request (HTTP 401).

## CadenceKit on its own

```
cd apps/ios/CadenceKit
swift build && swift test                       # unit tests: formatting, decoding every fixture, widget models, client
HERMES_BASE_URL=http://localhost:5173 HERMES_PASSPHRASE=hermes-demo swift test --filter IntegrationTests
```

Works on macOS and on Linux (swift.org toolchain; networking via FoundationNetworking). The
integration suite creates its own device, reads every endpoint, performs reversible writes and
revokes the token — run it against a dev/demo server.

`scripts/typecheck-stubs.sh` (needs a Swift toolchain, no Xcode) type-checks the app and widget
targets against the stub SDK in `scripts/stubs/`. **It currently fails**; see "Verified vs unverified".

Tools that need only Python 3 (no Swift):

| script | what it does |
|---|---|
| `scripts/capture_fixtures.py --base URL [--out DIR] [--writes]` | logs in (device token, cookie fallback), saves trimmed real responses of every endpoint to `CadenceKit/Tests/CadenceKitTests/Fixtures/` (per sport it keeps the richest activity: located outdoor sessions and pool swims first; `--writes` only on a throwaway DB) |
| `scripts/check_fixtures.py [--strict]` | parses the Swift models into `CadenceKit/models.manifest.json` and checks every fixture field by field (required vs optional, JSON types, integer fields, enum values, unmodelled keys) |
| `scripts/contract_smoke.py --base URL` | replays 53 of the client's requests with the exact paths and bodies `Endpoints` builds and checks each response against the Swift types |
| `scripts/make_assets.py` | converts the web OKLCH tokens (apps/web/src/styles/app.css) to sRGB colour sets, `Shared/Palette.generated.swift` and the app icon (Pillow) |

## Verified vs unverified

**Verified on Linux** at `a8d1333` with the swift.org 6.2.1 toolchain (2026-12-27):
- `swift build` of CadenceKit passes in Swift 5 language mode, and in Swift 6 mode with
  `-strict-concurrency=complete -warnings-as-errors`.
- `swift test`: 420 tests, 0 failures. That is 417 unit tests plus the 3 live IntegrationTests, which ran
  against a freshly seeded demo server on port 5173.
- `check_fixtures.py --strict`: 82 fixtures against 208 model structs and 66 enums, 0 errors, 0 warnings.
- `contract_smoke.py`: 53 requests, 0 failures.

**Failing on Linux: the stub type-check** (`scripts/typecheck-stubs.sh`). The stubs have not kept up with the
app: they lack, among others, `UIViewRepresentable`, the UIKit gesture recognisers and VisionKit, and the
script does not know the `UITests` folder. These errors are gaps in the check, not evidence that the app
fails to build. `scripts/linux-test.sh` runs everything in order and stops at this step, so run
`contract_smoke.py` separately. Until the stubs are updated, check SwiftUI changes with an Xcode build.

**Shown by the TestFlight history, not re-checked here:** an Xcode archive, `xcodegen` and distribution
signing, up to build 14.

**Unconfirmed (needs a Mac or a device):** build 15 in Xcode, the UI tests, the run-time items under
"Known risks", and how the screens and widgets look and behave. Work through the device checklist in
`Widgets/README.md` and record the build number and date here.
