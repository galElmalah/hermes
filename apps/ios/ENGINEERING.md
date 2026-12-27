# Hermes iOS — engineering notes (start here)

Two targets build on this: **App** (screens) and **Widgets**. Everything that is not a view lives in
`CadenceKit` (pure Swift + Foundation, tested); views only lay out view-models and formatted strings.
Contract: docs/MOBILE_API.md + apps/web/worker/routes/*.ts. Design: docs/DESIGN_V2.md.

## CadenceKit API surface

**Client** — `APIClient` (thread-safe class; share one). All methods `async throws`; errors are `APIError`.
```swift
APIClient(baseURL: URL, tokenStore: TokenStore, transport: HTTPTransport = URLSessionTransport(),
          responseCache: ResponseCache? = nil, appVersion: String = CadenceKitInfo.version,
          onUnauthorized: (@Sendable () -> Void)? = nil, onOutcome: (@Sendable (RequestOutcome) -> Void)? = nil)
APIClient.restore(baseURL:tokenStore:transport:responseCache:appVersion:onUnauthorized:onOutcome:) -> APIClient?  // nil = no token
// baseURL is always the fixed server: ServerConfig.production(bundle:) (Info.plist HermesServerURL ←
// HERMES_SERVER_URL in Config/Hermes.xcconfig); app targets use HermesServer.baseURL (Shared/HermesServer.swift),
// which adds the DEBUG-only override `-HermesDebugServerURL <url>` / env HERMES_DEBUG_SERVER_URL.
// The serverURL stored in DeviceCredentials by older installs is ignored.
// Session/reconnect (API/Reconnect.swift): SessionPolicy.signsOut (only .unauthorized), RetryPolicy
// (isRetryable: transport, 5xx, 429; delay 2,4,…,60 s ± 20 %), RecoveryState (degraded → retry loop →
// recovered), LaunchPhase.initial(tokenStore.lookup()) (CredentialLookup .found/.absent/.unavailable).
send<T>(_ endpoint: Endpoint<T>) -> T        cached<T>(_ endpoint: Endpoint<T>) -> Cached<T>?  // .value, .storedAt
// auth
connect(passphrase:deviceName:) -> Device   // stores DeviceCredentials(serverURL, token, …)
signOut() async  (non-throwing; revokes + clears)   authStatus() -> AuthStatus   devices() -> [Device]   revokeDevice(id:)
// snapshot / today / calendar
snapshot() -> MobileSnapshot    refreshSnapshot(into: SnapshotCache, now: Date = Date()) -> MobileSnapshot
today() -> TodayResponse        calendar(from: LocalDate, to: LocalDate) -> CalendarResponse
// workouts
workouts(from:to:) -> [PlannedWorkout]   workout(id:) -> PlannedWorkout   createWorkout(_ WorkoutInput) -> PlannedWorkout
patchWorkout(id:_ WorkoutPatch, scope: SeriesScope? = nil) -> PlannedWorkout   moveWorkout(id:to:)   duplicateWorkout(id:to:)
deleteWorkout(id:scope:) -> [PlannedWorkout] (keep for undo)   restoreWorkouts(_ [PlannedWorkout]) -> [PlannedWorkout]
skipWorkout(id:reason: SkipReason)   unskipWorkout(id:)   quickAdd(date:text:startTime:) -> QuickAddResponse
setWorkoutKey(id:_ Bool)   setWorkoutIntensity(id:_ IntensityClass)   setWorkoutNote(id:_ String?)   // all -> PlannedWorkout
// activities
activities(_ ActivityQuery = .init()) -> ActivityPage   activity(id:) -> ActivityDetail   streams(activityId:maxPoints: = 1200) -> ActivityStreams
fullStreams(activityId:) -> ActivityStreams (1 Hz, for the analysis)   exportGPX(activityId:) -> DownloadedFile
gear() / activityGear(activityId:) -> [GearSummary]   setActivityGear(activityId:gearId:on:) -> [GearSummary]   download(_ Endpoint<EmptyResponse>) -> DownloadedFile
patchActivity(id:_ ActivityPatch) -> Activity   setRPE(activityId:_ Int?)   setFeel(activityId:_ Int?)   setActivityNote(activityId:_ String?)
setActivityKey(activityId:_ Bool)   setActivityIntensity(activityId:_ IntensityClass?)   createManualActivity(_ ManualActivityInput) -> Activity
// trends, week, journal, notes, wellness, events
fitness(from:to:sport:) -> FitnessTrend   weekly(weeks: = 12, end:) -> [WeekSummary]   intensity(weeks:) -> IntensityTrend
peaks(sport:ranges: = ["42d","90d","season","all"]) -> PeaksTrend   wellnessTrend(from:to:) -> WellnessTrend   consistency(days: = 365) -> ConsistencyTrend
week(_ IsoWeek) -> WeekReview   journal(cursor:types:query:limit:) -> JournalPage
dayNote(date:) -> DayNote?   setDayNote(date:body:) -> DayNote? ("" deletes)   weekNote(_:) -> WeekNote?   setWeekNote(_:_ WeekNoteInput) -> WeekNote
wellness(date:) -> WellnessDay   checkIn(date:_ WellnessCheckIn) -> WellnessDay
events(from:to:) -> [Event]   createEvent(_ EventInput)   patchEvent(id:_ EventPatch)   deleteEvent(id:)   phases() -> [Phase]
// settings, garmin, search
settings() -> AthleteSettings   patchSettings(_ SettingsPatch) -> AthleteSettings   garminStatus() -> GarminStatus
syncNow() -> SyncReport   pushWorkout(id:) -> GarminLink   syncLog(limit:) -> SyncLogPage   search(_ String) -> SearchResponse
```
`Endpoints.*` builds the same requests as values (`Endpoints.today()`, `.calendar(from:to:)` …) — use
them with `client.cached(_:)` for offline first paint. GETs are cached automatically when the client
has a `ResponseCache`.

**Errors** — `APIError`: `.unauthorized` (token revoked: the client already cleared the store and
called `onUnauthorized` → show Connect), `.throttled(retryAfter:code:message:)`, `.server(code:message:status:)`
(`invalid_passphrase`, `not_found`, `sync_in_progress`, `garmin_not_connected`, `validation`…),
`.transport(message:offline:)`, `.decoding(detail:)`, `.invalidBaseURL(reason:)`, `.notConnected`.
`.message` is user-presentable; `.isOffline` → keep showing cached data.

**Activity analysis** (`AnalysisModels/`, ports of the web activity page): `LapSets.make(detail, streams:units:preferred:)`
→ `LapSet` (device laps / distance splits / detected intervals, `kinds` work·rest·steady, `options` for the toggle),
`IntervalDetection.detect` (core intervals.ts), `StreamStats.compute` (range figures, NP, decoupling) and
`wPrimeBalance`, `ChartSpan` (a selection), `LapStripModel` (zone-coloured strip), `LapBarModel`, `RangeFiguresModel`
(whole activity / exact lap / free range; typed times, `draggedRange` for hold-and-drag on a chart), `LapsTableModel` (+ Work avg / Total), chart overlays on
`StreamChartModel` (`targetBands`, `zoneShading`, `lapBoundaries`, `zoomed`, W′ balance with `CPModel`),
`GearPickerModel`. Peak rows and execution step rows carry a `span` to select on the chart.

**Models** (`Models/`, names = domain.ts except `AthleteSettings`, renamed to avoid SwiftUI's `Settings`):
`MobileSnapshot` (+`SnapshotStatus/Session/Week/Day/Event/FitnessPoint/WeekTotal`), `TodayResponse`,
`CalendarResponse` (+ helpers `workouts(on:)`, `activities(on:)`, `unplannedActivities(on:)`, `week(containing:)`,
`phase(on:)`, `markers(on:)`, `dayNote(on:)`, `events(on:)`), `PlannedWorkout`, `WorkoutStructure` /
`StructureNode` (flat recursive: `kind` .step/.repeat; builders `.step(id:role:measure:target:)`,
`.repeatBlock(id:count:steps:)`; `StepMeasure.time(_)/.distance(_)/.reps(_)`), `Target`, `Activity`
(+ `locationName`), `ActivityDetail` (`detail.title` works via dynamic member lookup; `facts: ActivityFacts?`
— device/stream extras, every field optional, a malformed object decodes as nil; `swimLengths: [SwimLength]?`),
`ActivityStreams`, `Lap` (incl. max power/speed/cadence, loss, temperature, strokes, running dynamics), `ZoneTime`,
`WeekSummary`, `FitnessDay`, `WeekReview`, trends types, `Event`, `Phase`, `DayMarker`, `DayNote`, `WeekNote`,
`WellnessDay`, `JournalItem`, `SearchItem`, `GarminStatus`, `SyncReport`, `Device`. Inputs: `WorkoutInput`,
`WorkoutPatch`, `ActivityPatch`, `WellnessCheckIn`, `EventInput/Patch`, `WeekNoteInput`, `SettingsPatch`,
`ManualActivityInput`, `ActivityQuery`. In patches `nil` = unchanged, `Nullable.null` = clear, `.value(x)` = set.
Every enum is a `TolerantEnum`: unknown raw values decode as `.unknown`; `Enum.knownCases` for pickers.
Units are SI (s, m, m/s, W, kg). Dates are `LocalDate` strings; do arithmetic with `Day`.

**Dates** — `Day("2026-11-21")`, `Day(date, timeZone:)`, `.string`, `.adding(days:)`, `.days(until:)`,
`.isoWeekday` (1 = Mon), `.isoWeek`, `.weekStart/.weekEnd`, `Day.isoWeekStart(_:)`, `Day.range(_:_:)`,
`.startDate(in:)`. `Instant.parse(_ IsoInstant?) -> Date?`.

**Format** (pure, English, U+2212 minus, U+202F before units, "—" for nil): `number(_:decimals:trim:)`,
`signed`, `percent(_:decimals:signed:)`, `duration(_:style: .clock "1:25" | .hms "1:15:30" | .short "1h 25m" | .compact "45m"/"1:25")`,
`hours`, `distance(_:sport:units:swimYards:)` (km/mi; swim m/yd; row m), `pace(_:sport:units:)` ("4:05 /km",
"1:45 /100m", "1:52.4 /500m"), `speedParts`, `speedOrPace`, `load`, `power`, `heartRate`, `elevation`, `weight`,
`fitness`, `form` (signed), `weekdayShort/Initial`, `dayShort` "Sat 21", `dayMonth` "21 Nov", `dateMedium`
"Sat 21 Nov", `dateLong`, `monthYear`, `relativeDay(_:today:)` "Tomorrow"/"in 36 days", `countdown(daysTo:)`,
`weekLabel` "W47", `weekRange` "16–22 Nov", `clock(_:hour12:)`, `ago(_:now:)`; `Format.dot` = " · ".
Styles: `sport.style` / `.label` / `.symbolName` (SF Symbol), `intensity.style` (`label`, `level`, `bucket`,
`showsDot`, `rampIndex`), `formZone.style` (`label`, `summary`, `position`), `FormZone.of(formPct:)`,
`compliance.deviationLabel`, `priority.label`, `skipReason.label`.

**Widget view-models** (`WidgetModels`, all pure): `today(_ s, fetchedAt:, now:, timeZone:) -> TodayWidgetModel`
(`heading`, `dateText`, `lines`, `primary`, `emptyText`, `headline`, `allDone`, `upNext`, `upNextLabel`,
`inlineText`, `staleText`, `deepLink`) · `week(_:now:timeZone:) -> WeekWidgetModel` (`title`, `doneText`,
`plannedText`, `fraction`, `loadText`, `keyText`, `days: [WeekDayCell]`, `recentWeeks: [WeekBar]`, `isCurrentWeek`)
· `form(_:) -> FormWidgetModel` (`formText`, `zoneText`, `line`, `fitnessText`, `fatigueText`, `rampText`, `series`,
`range`) · `race(_:now:timeZone:) -> RaceWidgetModel?` · `schedule(for:now:timeZone:) -> WidgetSchedule`
(`entryDates`, `reloadAfter`). `ResolvedDay.resolve` rolls a cached snapshot over at local midnight
(tomorrowSessions become today's). `SessionLine` (init from `SnapshotSession`, `PlannedWorkout`+`Activity?`,
or `Activity`) is the row model for widgets **and** app lists. `MobileSnapshot.preview` = sample data.

**Deep links** — `DeepLink`: `.today .calendar(date:) .month .week .workout(id:) .activity(id:) .event(id:)
.template(id:) .checkIn(date:) .newWorkout(date:) .trends`; `.url` → `hermes://workout/wk_1`;
`DeepLink(url:)`, `DeepLink(webPath:)` (maps `SearchItem.href`). The app routes them in `AppModel.open(_:)`
(tab + `[Route]` path): `.onOpenURL` and `IntentNavigator.shared.$pendingLink` (App Intents that open the
app) both feed it (`App/Core/HermesApp.swift`). `hermes://new` → New workout on the calendar tab;
`hermes://checkin/<date>` → Today, scrolled to the check-in (also on a cold launch); `.template` has no
screen yet (calendar + a toast).

**Storage** — `TokenStore` protocol (`load() -> DeviceCredentials?`, `save(_:)`, `clear()`, `token`, `isConnected`);
`KeychainTokenStore(accessGroup:)` (after-first-unlock, this device only; falls back to the default group
when the entitlement is missing) and `InMemoryTokenStore`. `SnapshotCache(directory:)` (`load() -> Entry?`
with `.snapshot/.fetchedAt`, `save(_:fetchedAt:)`, `clear()`) in the App Group container.
`ResponseCache(directory:maxEntries:)`. `AppGroupConfig.fromInfoPlist()` (`appGroup`, `keychainGroup`,
`containerURL`, `defaults`). `SharedPreferences(defaults:)` (`accent`, `units`, `theme`, `apply(_ AthleteSettings)`).

## Shared (both targets) — `Shared/`

`Theme.colors(accent)` → `ThemeColors`: `canvas surface1 surface2 surface3 surfaceActive fg1…fg4 line1…line3
accentColor accentPress accentInk onAccent zone(1…7)` (all adapt to light/dark; generated from app.css by
`scripts/make_assets.py` — never hand-edit `Palette.generated.swift`). `Theme.Space` (xxs 4, xs 8, s 12, m 16,
l 24, xl 32, xxl 48, gutter 16, card 20, section 48), `Theme.Radius` (card 14, control 10, small 6),
`Theme.Typography` (title1/2/3, body, bodySmall, label, caption, statSmall/Medium/Large/Display, numeric —
all stat styles are `monospacedDigit()`), `Theme.Motion` (fast, base, slow, snappy, smooth, gentle,
`resolved(_:reduceMotion:)`). Environment: `@Environment(\.hermesAccent)`; `.hermesAccent(_:)` sets it +
tint; `.hermesCard()`; `ThemePreference.colorScheme`.
Components: `SportGlyph(sport:size:)`, `LabelledStat(label:value:unit:context:size:)`,
`ThinProgressBar(fraction:tint:)` (neutral by default), `IntensityDot(rampIndex:)`, `SessionRow(line:showsTime:)`,
`SectionHeader(title:actionTitle:action:)`, `EmptyState(symbol:title:message:actionTitle:action:)`, `PrimaryButtonStyle`.

## Conventions

- Visual rules (DESIGN_V2): accent only for the one primary action, today/now, selection, the hero
  chart series; never for "done", Load or stat numbers; **no coloured edge stripes anywhere**; no borders
  around cards (surface step instead); sentence-case labels; numbers in SF Pro with tabular digits
  (never monospaced fonts); "Load, Fitness, Fatigue, Form" — never TSS/CTL/ATL/TSB.
- Views never format or compute: add a formatter/view-model to CadenceKit with a test instead.
- After any write: `await model.didWrite()` (snapshot refresh + `WidgetCenter.reloadAllTimelines()` +
  bumps `dataVersion`, so screens with `.task(id: model.dataVersion)` reload). For small writes the
  current screen already shows (autosaved notes, quick log) use `await model.didWriteQuietly()` (snapshot
  + widgets, no screen reload). Intents use `IntentServices.didWrite(client)`.
- Sign-out / 401 (`AppModel.didLoseAuthorization`) clears the token, `SnapshotCache`, both
  `ResponseCache`s (app caches + the widget's `WidgetResponses/` in the App Group) and `CheckInStore`, then
  reloads every widget timeline. Anything new the phone stores per account must be cleared there too.
- Widgets: build from `SnapshotEntry.snapshot` with `WidgetModels`; `.containerBackground(c.canvas, for: .widget)`
  is mandatory on iOS 17; `placeholder(in:)` uses `MobileSnapshot.preview` (no network).
- `ActivityKit` also declares `Activity`: if you import it, write `CadenceKit.Activity`.
- New endpoint or field: add it to the model (one `public var` per line), capture a fixture
  (`scripts/capture_fixtures.py`), list it in `Fixtures/index.json`, add the decoder entry in
  `FixtureDecodingTests.swift`, run `scripts/check_fixtures.py --strict`.
- Before handing off: `SWIFT_BIN=… scripts/linux-test.sh` (CadenceKit build in Swift 5 and strict Swift 6
  mode, tests, fixture check, and the stub type-check of both SwiftUI targets). CadenceKit and both
  targets must stay warning-free.

## Type-checking the SwiftUI targets without Xcode

`scripts/typecheck-stubs.sh` compiles `scripts/stubs/*.swift` (SwiftUI, Charts, MapKit, WidgetKit,
AppIntents, Combine, UIKit, BackgroundTasks, CoreLocation — declarations only) into modules and runs
`swiftc -typecheck` over the app target (`App/**` + `Shared/**`) and the widget target (`Widgets/**` +
`Shared/**` minus `Shared/Intents/AppOnly/**`), mirroring `project.yml`, against the real CadenceKit.
`#Preview` blocks are rewritten to stub calls (`stubs/prepare_sources.py`) so their bodies are checked.
Rules when it fails:
- An error in app code that is a real mistake (wrong name/label/optionality/async, missing import, a
  view builder with > 10 children or a `for` loop): fix the app code.
- An API the stubs do not declare yet: add it to the stub **with Apple's exact signature** (labels,
  defaults, generics, `@MainActor`, `@available(iOS 18.0, *)` for iOS 18 APIs, and to the iOS 18 list in
  the script). Never bend app code to a guessed stub; if unsure what the SDK accepts, write the plainest
  form of the API in the app instead.
- Linux ignores `@available(iOS …)`; the script's textual check stands in for it.
