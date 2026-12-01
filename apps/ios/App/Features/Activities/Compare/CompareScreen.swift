import SwiftUI
import Charts
import CadenceKit

// Compare two activities (web: /activities/$id/compare). The reference activity `a` and a second
// one (`b`, or the most alike earlier session, or the best-ranked candidate), overlaid stream
// traces (Swift Charts) aligned by time or distance, and a phone-friendly figures table with
// deltas against the first activity. Every string and series comes from CadenceKit
// (`CompareOverlayModel`, `CompareTableModel`, `ComparePickerModel`).

/// Series colours in order (DESIGN_V2 §8.4: multi-series charts take series-1…3).
@MainActor
enum CompareSeriesStyle {
    static func color(_ index: Int) -> Color {
        switch index {
        case 0: return DataColor.fitness // series-1
        case 1: return DataColor.fatigue // series-2
        default: return DataColor.form   // series-3
        }
    }

    static func width(_ index: Int) -> CGFloat { index == 0 ? 2 : 1.6 }
}

@MainActor
struct CompareScreen: View {
    let a: String
    @Environment(AppModel.self) private var model
    @State private var store: CompareStore
    @State private var picking = false

    init(a: String, b: String?) {
        self.a = a
        _store = State(initialValue: CompareStore(a: a, b: b))
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Space.xl) {
                if store.base.isOffline {
                    OfflineNotice(storedAt: store.base.storedAt)
                }
                if let base = store.base.value {
                    CompareHeader(store: store, base: base, onChange: { picking = true })
                    if store.otherId == nil {
                        if store.isResolving {
                            LoadingBlock()
                        } else {
                            EmptyState(symbol: "arrow.left.arrow.right", title: "Pick something to compare",
                                       message: "Similar sessions of the same sport are suggested first.",
                                       actionTitle: "Choose an activity") { picking = true }
                                .accessibilityIdentifier("compare-empty")
                        }
                    } else {
                        CompareOverlaySection(store: store)
                        if let table = store.table {
                            CompareTableSection(table: table)
                        } else if store.otherFailed {
                            FailedBlock(error: store.otherError) { Task { await reload() } }
                        } else {
                            LoadingBlock()
                        }
                    }
                } else if store.base.failedEmpty {
                    FailedBlock(error: store.base.error) { Task { await reload() } }
                } else {
                    LoadingBlock()
                }
            }
            .padding(.horizontal, Theme.Space.gutter)
            .padding(.vertical, Theme.Space.l)
        }
        .screenBackground()
        .navigationTitle("Compare")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await reload() }
        .task(id: model.dataVersion) { await reload() }
        .sheet(isPresented: $picking) {
            if let base = store.base.value {
                ComparePickerSheet(store: store, base: base)
            }
        }
    }

    private func reload() async {
        guard let client = model.client else { return }
        await store.load(client: client, units: model.units)
    }
}

// MARK: - Header (who is compared)

@MainActor
private struct CompareHeader: View {
    let store: CompareStore
    let base: ActivityDetail
    let onChange: () -> Void
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        VStack(alignment: .leading, spacing: Theme.Space.xs) {
            ForEach(store.columns) { col in
                HStack(spacing: Theme.Space.s) {
                    Capsule()
                        .fill(CompareSeriesStyle.color(col.index))
                        .frame(width: 18, height: 4)
                        .accessibilityHidden(true)
                    SportMark(sport: col.sport, size: 18)
                    NavigationLink(value: Route.activity(id: col.id)) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(col.title)
                                .font(Theme.Typography.body.weight(.medium))
                                .foregroundStyle(c.fg1)
                                .lineLimit(1)
                            Text(col.dateText)
                                .font(Theme.Typography.caption)
                                .foregroundStyle(c.fg3)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    if col.index > 0 {
                        Button("Change", action: onChange)
                            .font(Theme.Typography.bodySmall.weight(.medium))
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .accessibilityIdentifier("compare-change")
                            .accessibilityHint("Pick another activity to compare with")
                    }
                }
                .padding(.vertical, Theme.Space.xs)
                .padding(.horizontal, Theme.Space.s)
                .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("compare-activity-\(col.index)")
            }
        }
    }
}

// MARK: - Overlay

@MainActor
private struct CompareOverlaySection: View {
    @Bindable var store: CompareStore
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            SectionHeader(title: "Overlay")
            if let overlay = store.overlay, !overlay.isEmpty {
                Text(overlay.description)
                    .font(Theme.Typography.caption)
                    .foregroundStyle(c.fg3)
                if overlay.metrics.count > 1 {
                    Picker("Metric", selection: metricBinding(overlay)) {
                        ForEach(overlay.metrics, id: \.self) { m in
                            Text(m.label(sport: overlay.sport)).tag(m)
                        }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("compare-metric")
                }
                if overlay.axes.count > 1 {
                    Picker("Align by", selection: $store.axis) {
                        ForEach(overlay.axes, id: \.self) { a in
                            Text(a.label).tag(a)
                        }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("compare-axis")
                }
                CompareReadout(overlay: overlay, columns: store.columns, selection: store.selection)
                CompareOverlayChart(overlay: overlay, labels: store.columns.map(\.shortDate), selection: $store.selection)
            } else if store.isLoadingStreams {
                RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
                    .fill(c.surface1)
                    .frame(height: 260)
                    .overlay(ProgressView())
                    .accessibilityLabel("Loading charts")
            } else {
                Text("No recorded streams to overlay.")
                    .font(Theme.Typography.bodySmall)
                    .foregroundStyle(c.fg3)
                    .accessibilityIdentifier("compare-no-streams")
            }
        }
        .onChange(of: store.axis) { store.rebuildOverlay() }
    }

    private func metricBinding(_ overlay: CompareOverlayModel) -> Binding<CompareMetric> {
        Binding(get: { overlay.metric }, set: { store.metric = $0; store.rebuildOverlay() })
    }
}

/// Above the chart: where the finger is, and each activity's value there (or its average).
@MainActor
private struct CompareReadout: View {
    let overlay: CompareOverlayModel
    let columns: [CompareColumn]
    let selection: Double?
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        HStack(alignment: .top, spacing: Theme.Space.l) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Cursor")
                    .font(Theme.Typography.caption)
                    .foregroundStyle(c.fg3)
                Text(selection.map { overlay.positionText($0) } ?? "Drag on the chart")
                    .font(Theme.Typography.bodySmall.monospacedDigit())
                    .foregroundStyle(c.fg2)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(width: 92, alignment: .leading)
            ForEach(overlay.series) { s in
                if s.id < columns.count {
                    VStack(alignment: .leading, spacing: 2) {
                        CompareLegendSwatch(color: CompareSeriesStyle.color(s.id), text: columns[s.id].shortDate)
                        (Text(value(s)).foregroundStyle(c.fg1)
                            + Text(s.isEmpty ? "" : Format.unitSpace + overlay.unit).foregroundStyle(c.fg3))
                            .font(Theme.Typography.statSmall)
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            Spacer(minLength: 0)
        }
    }

    private func value(_ s: CompareSeries) -> String {
        if let x = selection { return overlay.valueText(series: s.id, at: x) }
        return s.averageText ?? Format.placeholder
    }
}

/// The overlaid lines (Swift Charts), one per activity, with scrubbing.
@MainActor
private struct CompareOverlayChart: View {
    let overlay: CompareOverlayModel
    let labels: [String]
    @Binding var selection: Double?
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        let label = selection.flatMap { overlay.scrubLabel(at: $0, labels: labels) }
        Chart {
            // the reference last so it draws on top
            ForEach(overlay.series.reversed()) { s in
                ForEach(s.points, id: \.x) { p in
                    LineMark(x: .value("Position", p.x),
                             y: .value(overlay.unit, p.y),
                             series: .value("Activity", "a\(s.id)"))
                        .foregroundStyle(CompareSeriesStyle.color(s.id))
                        .lineStyle(StrokeStyle(lineWidth: CompareSeriesStyle.width(s.id), lineCap: .round, lineJoin: .round))
                        .interpolationMethod(.monotone)
                }
            }
            if let x = label?.x {
                RuleMark(x: .value("Selected", x))
                    .foregroundStyle(c.fg2)
                    .lineStyle(StrokeStyle(lineWidth: 1))
                ForEach(overlay.series) { s in
                    if let y = overlay.plottedValue(series: s.id, at: x) {
                        PointMark(x: .value("Selected", x), y: .value(overlay.unit, y))
                            .symbolSize(36)
                            .foregroundStyle(CompareSeriesStyle.color(s.id))
                    }
                }
            }
        }
        .chartXScale(domain: overlay.xDomain)
        .chartYScale(domain: overlay.yDomain)
        .chartLegend(.hidden)
        .hermesAxes(xTicks: overlay.xTicks, yTicks: overlay.yTicks, accent: accent)
        .chartScrub(selection: $selection, anchor: label?.x, label: label)
        .frame(height: 240)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(overlay.accessibilitySummary(labels: labels)))
        .accessibilityValue(Text(label?.accessibilityText ?? ""))
        .accessibilityIdentifier("compare-overlay-chart")
    }
}

// MARK: - Side by side

@MainActor
private struct CompareTableSection: View {
    let table: CompareTableModel
    /// value columns: fits "1:39:25" and "21.08 km" with the delta under it on a 320-pt phone
    static let valueWidth: CGFloat = 104
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            SectionHeader(title: "Side by side")
            Text(table.footnote)
                .font(Theme.Typography.caption)
                .foregroundStyle(c.fg3)
            VStack(spacing: 0) {
                HStack(spacing: Theme.Space.s) {
                    Text("Metric")
                        .frame(maxWidth: .infinity, alignment: .leading)
                    ForEach(table.columns) { col in
                        CompareLegendSwatch(color: CompareSeriesStyle.color(col.index), text: col.shortDate)
                            .frame(width: CompareTableSection.valueWidth, alignment: .trailing)
                    }
                }
                .font(Theme.Typography.caption)
                .foregroundStyle(c.fg3)
                .padding(.bottom, Theme.Space.xs)
                .accessibilityHidden(true)
                ForEach(table.rows) { row in
                    Rectangle().fill(c.line1).frame(height: 0.5)
                    HStack(alignment: .firstTextBaseline, spacing: Theme.Space.s) {
                        Text(row.label)
                            .font(Theme.Typography.body)
                            .foregroundStyle(c.fg2)
                            .lineLimit(1)
                            .minimumScaleFactor(0.85)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        ForEach(Array(row.cells.enumerated()), id: \.offset) { _, cell in
                            CompareCellView(cell: cell)
                                .frame(width: CompareTableSection.valueWidth, alignment: .trailing)
                        }
                    }
                    .padding(.vertical, Theme.Space.xs)
                    .frame(minHeight: 44)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(row.accessibilityText))
                    .accessibilityIdentifier("compare-row-\(row.id)")
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("compare-table")
        }
    }
}

@MainActor
private struct CompareCellView: View {
    let cell: CompareCell
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        VStack(alignment: .trailing, spacing: 2) {
            if cell.hasValue {
                (Text(cell.value).foregroundStyle(c.fg1)
                    + Text(cell.unit.isEmpty ? "" : Format.unitSpace + cell.unit).foregroundStyle(c.fg3))
                    .font(Theme.Typography.body.monospacedDigit())
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            } else {
                Text(cell.value)
                    .font(Theme.Typography.body)
                    .foregroundStyle(c.fg4)
            }
            if let d = cell.delta {
                CompareDeltaBadge(delta: d)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

// MARK: - Picker

@MainActor
private struct ComparePickerSheet: View {
    let store: CompareStore
    let base: ActivityDetail
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.hermesAccent) private var accent
    @State private var query = ""

    var body: some View {
        let picker = ComparePickerModel(base: base.activity, previousSimilarId: base.previousSimilar?.id,
                                        activities: store.candidates, exclude: Set(store.otherId.map { [$0] } ?? []),
                                        query: query, units: model.units, today: model.today)
        NavigationStack {
            List {
                if !picker.suggested.isEmpty {
                    Section("Most alike") {
                        ForEach(picker.suggested) { cand in row(cand) }
                    }
                }
                if !picker.others.isEmpty {
                    Section(query.isEmpty ? "All \(base.sport.label.lowercased()) sessions" : "Matches") {
                        ForEach(picker.others) { cand in row(cand) }
                    }
                }
                if store.isLoadingCandidates && picker.isEmpty {
                    LoadingBlock().listRowBackground(Color.clear)
                } else if let empty = picker.emptyText {
                    Text(empty)
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(Theme.colors(accent).fg3)
                        .listRowBackground(Color.clear)
                }
            }
            .accessibilityIdentifier("compare-picker")
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search title or date")
            .navigationTitle(picker.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
            .task {
                guard let client = model.client else { return }
                await store.loadCandidates(client: client)
            }
        }
        .presentationDetents([.large])
    }

    private func row(_ cand: CompareCandidate) -> some View {
        let c = Theme.colors(accent)
        return Button {
            Task {
                guard let client = model.client else { return }
                dismiss()
                await store.choose(cand.id, client: client, units: model.units)
            }
        } label: {
            HStack(spacing: Theme.Space.s) {
                SportMark(sport: cand.sport, size: 18)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: Theme.Space.xs) {
                        Text(cand.title)
                            .font(Theme.Typography.body)
                            .foregroundStyle(c.fg1)
                            .lineLimit(1)
                        if cand.isMostSimilar {
                            Text("Last time")
                                .font(Theme.Typography.caption)
                                .foregroundStyle(c.fg2)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1)
                                .background(c.surface3, in: Capsule())
                        }
                    }
                    Text(cand.detail)
                        .font(Theme.Typography.caption.monospacedDigit())
                        .foregroundStyle(c.fg3)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(cand.accessibilityLabel))
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("compare-candidate-\(cand.id)")
    }
}

// MARK: - Store

/// Both activities, their streams and the derived models. The second activity is `b`, else the
/// server's most alike earlier session, else the best-ranked candidate of the same sport.
@MainActor
@Observable
final class CompareStore {
    let a: String
    private var requestedB: String?
    let base = Remote<ActivityDetail>()
    private(set) var otherId: String? = nil
    private(set) var other: ActivityDetail? = nil
    private(set) var otherError: APIError? = nil
    private(set) var isResolving = true
    private(set) var streamsA: ActivityStreams? = nil
    private(set) var streamsB: ActivityStreams? = nil
    private(set) var isLoadingStreams = false
    private(set) var overlay: CompareOverlayModel? = nil
    private(set) var table: CompareTableModel? = nil
    private(set) var candidates: [Activity] = []
    private(set) var isLoadingCandidates = false
    var metric: CompareMetric? = nil
    var axis: CompareAxis = .time
    /// scrubbing position on the overlay (seconds or metres)
    var selection: Double? = nil
    private var units: UnitSystem = .metric

    init(a: String, b: String?) {
        self.a = a
        self.requestedB = b
    }

    var otherFailed: Bool { other == nil && otherError != nil }

    /// Columns for the header/legend: the table's when built, else just the reference.
    var columns: [CompareColumn] {
        if let table { return table.columns }
        guard let d = base.value else { return [] }
        return CompareTableModel(activities: [d.activity], units: units).columns
    }

    func load(client: APIClient, units: UnitSystem) async {
        self.units = units
        let id = a
        await base.load(cached: { client.cached(Endpoints.activity(id: id)) },
                        fetch: { try await client.activity(id: id) })
        guard let d = base.value else { isResolving = false; return }
        var target = otherId ?? requestedB ?? d.previousSimilar?.id
        if target == nil {
            await loadCandidates(client: client)
            target = ComparePickerModel.defaultChoice(base: d.activity, previousSimilarId: nil, candidates: candidates)
        }
        isResolving = false
        guard let target else { rebuild(); return }
        await setOther(target, client: client)
        if streamsA == nil, d.hasStreams {
            streamsA = await fetchStreams(id, client: client)
            rebuild()
        }
    }

    func choose(_ id: String, client: APIClient, units: UnitSystem) async {
        self.units = units
        requestedB = id
        selection = nil
        other = nil
        streamsB = nil
        table = nil
        overlay = nil
        await setOther(id, client: client)
        if streamsA == nil, base.value?.hasStreams == true {
            streamsA = await fetchStreams(a, client: client)
            rebuild()
        }
    }

    func loadCandidates(client: APIClient) async {
        guard candidates.isEmpty, !isLoadingCandidates, let d = base.value else { return }
        isLoadingCandidates = true
        defer { isLoadingCandidates = false }
        let query = ActivityQuery(sport: d.sport, limit: 100)
        if let hit = client.cached(Endpoints.activities(query)) { candidates = hit.value.items }
        if let page = try? await client.activities(query) { candidates = page.items }
    }

    private func setOther(_ id: String, client: APIClient) async {
        otherId = id
        if other?.id != id { other = nil; streamsB = nil }
        if let hit = client.cached(Endpoints.activity(id: id)) { other = hit.value }
        do {
            other = try await client.activity(id: id)
            otherError = nil
        } catch let e as APIError {
            otherError = e
        } catch {
            otherError = .transport(message: error.localizedDescription, offline: false)
        }
        rebuild()
        if other?.hasStreams == true, streamsB == nil {
            streamsB = await fetchStreams(id, client: client)
            rebuild()
        }
    }

    private func fetchStreams(_ id: String, client: APIClient) async -> ActivityStreams? {
        isLoadingStreams = true
        defer { isLoadingStreams = false }
        if let fresh = try? await client.streams(activityId: id, maxPoints: 1200) { return fresh }
        return client.cached(Endpoints.streams(activityId: id, maxPoints: 1200))?.value
    }

    private func rebuild() {
        guard let d = base.value else { return }
        if let o = other {
            table = CompareTableModel(activities: [d.activity, o.activity], units: units)
        }
        rebuildOverlay()
    }

    /// Recomputes the overlay for the current metric and alignment (cheap: ≤ 2 × 1,200 samples).
    func rebuildOverlay() {
        guard let d = base.value, otherId != nil else { overlay = nil; return }
        guard streamsA != nil || streamsB != nil else { overlay = nil; return }
        selection = nil
        let built = CompareOverlayModel(streams: [streamsA, streamsB], sport: d.sport, units: units, metric: metric, axis: axis)
        overlay = built
        metric = built.metric
        if axis != built.axis { axis = built.axis }
    }
}
