import SwiftUI
import CadenceKit

/// One completed activity: hero (+ gear) → plan vs actual → map → charts (lap strip, lap bar, range
/// figures) → all metrics → laps → zones → peaks → strength → your log. Offline: cached detail
/// first. Secondary sections are collapsible (`CollapsibleSection`; essentials open, details closed).
/// A lap, a peak, an execution step or a table row selects its span on the charts (and the map).
@MainActor
struct ActivityScreen: View {
    let id: String
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var store: ActivityStore

    init(id: String) {
        self.id = id
        _store = State(initialValue: ActivityStore(id: id))
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Space.xl) {
                    if store.detail.isOffline {
                        OfflineNotice(storedAt: store.detail.storedAt)
                    }
                    if let vm = store.vm {
                        ActivityHero(vm: vm, gear: store.gearModel, onGear: { store.showsGearPicker = true })
                        if let execution = vm.execution {
                            // per-step plan vs actual replaces the single compliance figure
                            ExecutionSection(model: execution, section: .activityExecution,
                                             plannedWorkout: vm.plan.map { ($0.workoutId, $0.workoutTitle) },
                                             selectedSpan: store.range,
                                             onSelectStep: store.chart == nil ? nil : { span in store.showOnChart(span) })
                        } else if let plan = vm.plan {
                            PlanVersusActual(plan: plan)
                        }
                        if let chart = store.chart, let route = chart.route {
                            ActivityRouteSection(store: store, route: route, sport: vm.sport, title: vm.title)
                        }
                        if let chart = store.chart, !chart.tracks.isEmpty {
                            ActivityChartsSection(store: store)
                                .id(ActivityStore.chartAnchor)
                        } else if store.isLoadingStreams {
                            ChartPlaceholder()
                        }
                        if let d = store.detail.value { VsLastTimeSection(detail: d) }
                        if !vm.metricGroups.isEmpty {
                            CollapsibleSection(.activityMetrics, title: "All metrics",
                                               summary: SectionSummary.count(vm.metricGroups.reduce(0) { $0 + $1.items.count }, "metric")) {
                                ActivityMetricsSection(groups: vm.metricGroups)
                            }
                        }
                        if let table = store.lapsTable {
                            ActivityLapsSection(store: store, table: table)
                        } else if let laps = vm.laps {
                            CollapsibleSection(.activityLaps, title: "Laps", summary: SectionSummary.count(laps.rows.count, "lap")) {
                                LapsTableView(table: laps)
                            }
                        }
                        Group {  // ViewBuilder blocks take at most 10 children on older toolchains
                            if !vm.zones.isEmpty {
                                ActivityZonesSection(zones: vm.zones)
                            }
                            if !vm.peaks.isEmpty || !vm.efforts.isEmpty {
                                ActivityPeaksSection(peaks: vm.peaks, efforts: vm.efforts, selected: store.range,
                                                     onSelect: store.chart == nil ? nil : { span in store.showOnChart(span) })
                            }
                            if !vm.strength.isEmpty {
                                StrengthSection(rows: vm.strength)
                            }
                        }
                        ActivityLogSection(store: store)
                    } else if store.detail.failedEmpty {
                        FailedBlock(error: store.detail.error) { Task { await load() } }
                    } else {
                        LoadingBlock()
                    }
                }
                .padding(.horizontal, Theme.Space.gutter)
                .padding(.vertical, Theme.Space.l)
            }
            .onChange(of: store.chartFocusRequest) { _, _ in
                // next runloop: a tap that stopped a decelerating scroll would swallow an immediate scrollTo
                Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(60))
                    withAnimation(Theme.Motion.smooth) { proxy.scrollTo(ActivityStore.chartAnchor, anchor: .top) }
                }
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .screenBackground()
        .navigationTitle(store.vm?.title ?? "Activity")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ActivityToolbar(store: store) }
        .sheet(isPresented: Binding(get: { store.showsGearPicker }, set: { store.showsGearPicker = $0 })) {
            GearPickerSheet(store: store)
        }
        .refreshable { await load() }
        .task(id: model.dataVersion) { await load() }
        .onDisappear {
            guard let client = model.client else { return }
            Task { await store.flushNote(client: client, model: model) }
        }
    }

    private func load() async {
        guard let client = model.client else { return }
        await store.load(client: client, units: model.units)
    }
}

/// Space reserved for the charts while streams load (no layout jump).
@MainActor
private struct ChartPlaceholder: View {
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
            .fill(Theme.colors(accent).surface1)
            .frame(height: 220)
            .overlay(ProgressView())
            .accessibilityLabel("Loading charts")
    }
}

/// The activity's actions: share the route as GPX, compare with another session.
@MainActor
private struct ActivityToolbar: ToolbarContent {
    let store: ActivityStore
    @Environment(AppModel.self) private var model

    var body: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            if let file = store.gpxFile {
                ShareLink(item: file, preview: SharePreview(file.lastPathComponent)) {
                    Label("Share GPX", systemImage: "square.and.arrow.up")
                }
                .accessibilityIdentifier("activity-share-gpx")
            } else if store.chart?.route != nil {
                Button {
                    guard let client = model.client else { return }
                    Task { await store.prepareGPX(client: client, model: model) }
                } label: {
                    if store.isPreparingGPX {
                        ProgressView()
                    } else {
                        Label("Export GPX", systemImage: "square.and.arrow.up")
                    }
                }
                .accessibilityIdentifier("activity-share-gpx")
                .disabled(store.isPreparingGPX)
            }
            if store.vm != nil && store.detail.value?.hasStreams == true {
                Menu {
                    // Compare… (another agent owns the compare screen; it opens with the previous
                    // similar session preselected when there is one)
                    NavigationLink(value: Route.compare(a: store.id, b: store.detail.value?.previousSimilar?.id)) {
                        Label("Compare\u{2026}", systemImage: "square.split.2x1")
                    }
                    .accessibilityIdentifier("activity-compare")
                } label: {
                    Label("More", systemImage: "ellipsis.circle")
                }
                .accessibilityIdentifier("activity-more")
            }
        }
    }
}

/// Detail + streams + the editable log for one activity, and the shared analysis state: the
/// scrubbing cursor, the committed selection (a lap, a peak, an execution step, a typed or dragged range), the
/// lap set (device laps, splits, detected intervals) and the chart options.
@MainActor
@Observable
final class ActivityStore {
    static let chartAnchor = "activity-charts"

    let id: String
    let detail = Remote<ActivityDetail>()
    private(set) var vm: ActivityDetailModel? = nil
    private(set) var chart: StreamChartModel? = nil
    private(set) var streams: ActivityStreams? = nil
    private(set) var isLoadingStreams = false
    /// shared scrubbing position (seconds) — read only by the chart and map sections
    var selection: Double? = nil

    // analysis
    /// the committed selection; nil = the whole activity
    private(set) var range: ChartSpan? = nil
    /// the range under a hold-and-drag, until the finger lifts and it becomes `range`
    private(set) var draggedRange: ChartSpan? = nil
    /// a zoomed copy of the chart (nil = the whole activity)
    private(set) var zoomedChart: StreamChartModel? = nil
    private(set) var zoom: ChartSpan? = nil
    private(set) var lapSet: LapSet = .empty
    private(set) var strip: LapStripModel? = nil
    private(set) var lapsTable: LapsTableModel? = nil
    private(set) var figures: RangeFiguresModel? = nil
    private(set) var bands: [StreamMetric: [TargetBand]] = [:]
    private(set) var zoneBounds: [StreamMetric: [Double]] = [:]
    private(set) var cpModel: CPModel? = nil
    var showsPlan = true
    var showsZones = false
    var hiddenTracks: Set<StreamMetric> = [.wbal]
    /// bumped to bring the chart into view (a selection made elsewhere on the page)
    private(set) var chartFocusRequest = 0
    private var preferredLapMode: LapMode? = nil

    // gear + export
    private(set) var gearModel: GearPickerModel? = nil
    private var assignedGear: [GearSummary] = []
    private var allGear: [GearSummary] = []
    var showsGearPicker = false
    private(set) var gpxFile: URL? = nil
    private(set) var isPreparingGPX = false

    // the log, edited locally then saved
    var rpe: Int? = nil
    var feel: Int? = nil
    var note: String = ""
    private(set) var savedNote: String = ""
    private(set) var noteState: NoteSaveState = .idle
    private var seededLog = false
    private var units: UnitSystem = .metric

    init(id: String) { self.id = id }

    var readout: StreamReadout? {
        guard let x = selection else { return nil }
        return (zoomedChart ?? chart)?.readout(at: x)
    }

    /// The chart on screen (zoomed or whole).
    var shownChart: StreamChartModel? { zoomedChart ?? chart }

    /// Position (in the lap set) of the lap the selection is exactly.
    var selectedLap: Int? { figures?.lapPosition }

    func load(client: APIClient, units: UnitSystem) async {
        self.units = units
        await detail.load(cached: { client.cached(Endpoints.activity(id: id)) },
                          fetch: { try await client.activity(id: id) })
        rebuild()
        guard let d = detail.value else { return }
        async let gear: Void = loadGear(client: client)
        if d.hasStreams && streams == nil {
            if d.sport == .bike, cpModel == nil {
                // the athlete's CP model (90-day bests) for the W′ balance track; never blocks the page
                if let hit = client.cached(Endpoints.peaks(sport: .bike, ranges: ["90d", "all"])) {
                    cpModel = CPModel(hit.value.estimate.criticalPower)
                } else if let p = try? await client.peaks(sport: .bike, ranges: ["90d", "all"]) {
                    cpModel = CPModel(p.estimate.criticalPower)
                }
            }
            if let hit = client.cached(Endpoints.fullStreams(activityId: id)) {
                await setStreams(hit.value, detail: d)
            }
            isLoadingStreams = streams == nil
            do {
                let s = try await client.fullStreams(activityId: id)
                if s != streams { await setStreams(s, detail: d) }
            } catch {
                // charts stay hidden; the rest of the page works
            }
            isLoadingStreams = false
        } else if streams != nil {
            rebuildAnalysis()
        }
        _ = await gear
    }

    private func setStreams(_ s: ActivityStreams, detail d: ActivityDetail) async {
        let units = self.units
        let cp = cpModel
        let preferred = preferredLapMode
        let built = await Task.detached(priority: .userInitiated) { () -> (StreamChartModel, LapSet) in
            (StreamChartModel(streams: s, sport: d.sport, units: units, cpModel: cp),
             LapSets.make(d, streams: s, units: units, preferred: preferred))
        }.value
        streams = s
        chart = built.0
        lapSet = built.1
        rebuild()
        rebuildAnalysis(recomputeLaps: false)
    }

    private func rebuild() {
        guard let d = detail.value else { return }
        vm = ActivityDetailModel(detail: d, units: units, streams: streams)
        if !seededLog {
            seededLog = true
            rpe = d.rpe
            feel = d.feel
            note = d.postNote ?? ""
            savedNote = note
        }
    }

    /// Lap set, strip, table, bands, zones and the range figures from the current detail + streams.
    private func rebuildAnalysis(recomputeLaps: Bool = true) {
        guard let d = detail.value, let s = streams else { return }
        if recomputeLaps { lapSet = LapSets.make(d, streams: s, units: units, preferred: preferredLapMode) }
        let th = LapZones.thresholds(d)
        strip = lapSet.isUsable ? LapStripModel(set: lapSet, power: th.power, speedMps: th.speedMps) : nil
        lapsTable = LapsTableModel(set: lapSet, detail: d, units: units)
        zoneBounds = StreamChartModel.zoneBounds(d)
        rebuildOverlays()
        refreshFigures()
    }

    private func rebuildOverlays() {
        bands = shownChart?.targetBands(detail.value?.execution) ?? [:]
    }

    private func refreshFigures() {
        guard let d = detail.value, let s = streams else { figures = nil; return }
        figures = RangeFiguresModel(detail: d, streams: s, set: lapSet, selection: range, units: units)
    }

    // MARK: Selection

    /// Commits a selection (nil = the whole activity). A zoom outside the new span is dropped.
    func select(_ span: ChartSpan?) {
        range = span
        selection = nil
        if let z = zoom, let span, !(span.startSec >= z.startSec && span.endSec <= z.endSec) { setZoom(nil) }
        refreshFigures()
    }

    /// Selects a span from elsewhere on the page and brings the chart into view.
    func showOnChart(_ span: ChartSpan) {
        select(range == span ? nil : span)
        chartFocusRequest += 1
    }

    func selectLap(_ position: Int?) {
        guard let position, lapSet.laps.indices.contains(position) else { return select(nil) }
        select(lapSet.laps[position].span)
    }

    /// ‹ › on the lap bar: the next / previous lap (the first one when none is selected).
    func stepLap(_ dir: Int) {
        guard lapSet.isUsable else { return }
        let next = selectedLap.map { $0 + dir } ?? (dir > 0 ? 0 : lapSet.laps.count - 1)
        selectLap(min(max(0, next), lapSet.laps.count - 1))
    }

    func setLapMode(_ mode: LapMode) {
        guard mode != lapSet.mode else { return }
        preferredLapMode = mode
        // lap positions differ between the sets: a lap selection is dropped
        if selectedLap != nil { range = nil }
        rebuildAnalysis()
    }

    /// Typed From / To (h:mm:ss, m:ss, 90s, 15m). Returns false when a field does not parse.
    @discardableResult
    func commitTyped(from: String, to: String) -> Bool {
        guard let f = figures, let a = RangeFiguresModel.parseTime(from), let b = RangeFiguresModel.parseTime(to),
              a <= f.endSec + 0.5, b <= f.endSec + 0.5 else { return false }
        select(RangeFiguresModel.typedRange(from: a, to: b, endSec: f.endSec))
        return true
    }

    /// Hold-and-drag on a chart: follows the finger, then commits (a drag too short to mean anything
    /// keeps the current selection).
    func dragRange(_ drag: ChartRangeDrag<Double>) {
        switch drag {
        case let .changed(from, to):
            draggedRange = ChartSpan(startSec: from, endSec: to)
        case let .ended(from, to):
            draggedRange = nil
            guard let f = figures else { return }
            switch RangeFiguresModel.draggedRange(from: from, to: to, endSec: f.endSec) {
            case .span(let span): select(span)
            case .wholeActivity: select(nil)
            case .tooShort: break
            }
        case .cancelled:
            draggedRange = nil
        }
    }

    func setZoom(_ span: ChartSpan?) {
        zoom = span
        selection = nil
        if let span, let s = streams, let d = detail.value {
            zoomedChart = StreamChartModel.zoomed(s, to: span, sport: d.sport, units: units, cpModel: cpModel)
        } else {
            zoomedChart = nil
        }
        rebuildOverlays()
    }

    // MARK: Gear

    private func loadGear(client: APIClient) async {
        do {
            async let mine = client.activityGear(activityId: id)
            async let all = client.gear()
            assignedGear = try await mine
            allGear = try await all
            rebuildGear()
        } catch {
            // the header simply shows no gear item
        }
    }

    private func rebuildGear() {
        guard let d = detail.value else { return }
        let m = GearPickerModel(sport: d.sport, assigned: assignedGear, all: allGear, units: units)
        gearModel = m.isVisible ? m : nil
    }

    func toggleGear(_ gearId: String, client: APIClient, model: AppModel) async {
        let on = !assignedGear.contains { $0.id == gearId }
        let before = assignedGear
        if on, let g = allGear.first(where: { $0.id == gearId }) { assignedGear.append(g) } else { assignedGear.removeAll { $0.id == gearId } }
        rebuildGear()
        do {
            assignedGear = try await client.setActivityGear(activityId: id, gearId: gearId, on: on)
            allGear = (try? await client.gear()) ?? allGear
            rebuildGear()
        } catch {
            assignedGear = before
            rebuildGear()
            model.showError(error, doing: on ? "add the gear" : "remove the gear")
        }
    }

    // MARK: GPX

    func prepareGPX(client: APIClient, model: AppModel) async {
        isPreparingGPX = true
        defer { isPreparingGPX = false }
        do {
            let file = try await client.exportGPX(activityId: id)
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("gpx-\(id)", isDirectory: true)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let url = dir.appendingPathComponent(file.filename ?? "\(id).gpx")
            try file.data.write(to: url, options: .atomic)
            gpxFile = url
        } catch {
            model.showError(error, doing: "export the GPX")
        }
    }

    private func applyUpdated(_ a: Activity) {
        detail.update { d in
            var copy = d
            copy.activity = a
            return copy
        }
        rebuild()
    }

    // MARK: Writes (optimistic; errors go to the toast)

    func setRPE(_ value: Int?, client: APIClient, model: AppModel) async {
        let old = rpe
        rpe = value
        do {
            applyUpdated(try await client.setRPE(activityId: id, value))
            await model.didWrite()
        } catch {
            rpe = old
            model.showError(error, doing: "save RPE")
        }
    }

    func setFeel(_ value: Int?, client: APIClient, model: AppModel) async {
        let old = feel
        feel = value
        do {
            applyUpdated(try await client.setFeel(activityId: id, value))
            await model.didWrite()
        } catch {
            feel = old
            model.showError(error, doing: "save how it felt")
        }
    }

    /// Applies an edit to the shown activity at once; returns what to restore if the save fails.
    private func applyLocal(_ edit: (inout Activity) -> Void) -> ActivityDetail? {
        let before = detail.value
        detail.update { d in
            var copy = d
            edit(&copy.activity)
            return copy
        }
        rebuild()
        return before
    }

    private func restore(_ before: ActivityDetail?) {
        guard let before else { return }
        detail.update { _ in before }
        rebuild()
    }

    func setKey(_ isKey: Bool, client: APIClient, model: AppModel) async {
        let before = applyLocal { $0.isKey = isKey }
        do {
            applyUpdated(try await client.setActivityKey(activityId: id, isKey))
            await model.didWrite()
        } catch {
            restore(before)
            model.showError(error, doing: "mark as key")
        }
    }

    func setIntensity(_ value: IntensityClass?, client: APIClient, model: AppModel) async {
        let before = applyLocal { a in
            a.intensityOverride = value
            a.intensity = value ?? a.intensityAuto
        }
        do {
            applyUpdated(try await client.setActivityIntensity(activityId: id, value))
            await model.didWrite()
        } catch {
            restore(before)
            model.showError(error, doing: "change intensity")
        }
    }

    /// Autosave target: saves when the text differs from the last saved value.
    func saveNote(client: APIClient, model: AppModel) async {
        let text = note
        guard text != savedNote else { return }
        noteState = .saving
        do {
            let a = try await client.setActivityNote(activityId: id, text.trimmingCharacters(in: .whitespacesAndNewlines))
            savedNote = text
            noteState = .saved
            applyUpdated(a)
            await model.didWrite()
        } catch let e as APIError {
            noteState = .failed(e.isOffline ? "You\u{2019}re offline." : e.message)
        } catch {
            noteState = .idle
        }
    }

    /// Leaving the screen: save a pending edit right away.
    func flushNote(client: APIClient, model: AppModel) async {
        if note != savedNote { await saveNote(client: client, model: model) }
    }
}
