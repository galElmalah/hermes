import SwiftUI
import CadenceKit

/// The athlete's own space (web /athlete): who you are, how much you train, what you train with,
/// and a view per sport. Sport chips scroll sideways and stay pinned under the header. Under the
/// header: the athlete's goals (Markdown) — the context the coach plans from.
///
///   All     this year by sport · fitness now · gear in use (switch shoes / bike) · thresholds
///   <sport> summary · power / running profile · thresholds · calculator · records · bests over
///           time · gear · weekly volume · recent sessions
@MainActor
struct AthleteScreen: View {
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var tab: Sport?
    @State private var store = AthleteStore()

    init(sport: Sport?) {
        _tab = State(initialValue: sport)
    }

    var body: some View {
        let c = Theme.colors(accent)
        let today = model.today
        let weeks = store.weekly.value ?? []
        let sports = AthleteModels.sports(weeks)
        let shown = tab.flatMap { sports.contains($0) ? $0 : nil }
        VStack(spacing: 0) {
            // the sport chips stay under the navigation bar while the page scrolls
            SportChips(sports: sports, selection: shown) { s in tab = s }
                .background(c.canvas)
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Space.xl) {
                    AthleteHeaderView(model: AthleteHeaderModel(settings: model.settings, weightKg: AthleteHeaderModel.weight(store.thresholds.value),
                                                                weeks: weeks, today: today, units: model.units))
                    if model.settings != nil {
                        AthleteGoalsSection()
                    }
                    if store.weekly.isOffline || store.gear.isOffline {
                        OfflineNotice(storedAt: store.weekly.storedAt)
                    }
                    Group {
                        if store.weekly.value == nil && store.weekly.isFirstLoad {
                            LoadingBlock()
                        } else if store.weekly.failedEmpty {
                            FailedBlock(error: store.weekly.error) { Task { await load() } }
                        } else if let sport = shown {
                            AthleteSportView(sport: sport, weeks: weeks, store: store)
                                .id(sport)
                        } else {
                            AthleteOverview(weeks: weeks, sports: sports, store: store)
                        }
                    }
                }
                .padding(.horizontal, Theme.Space.gutter)
                .padding(.vertical, Theme.Space.m)
            }
            // a new sport starts at the top of the page
            .id(shown)
            .refreshable { await load() }
        }
        .screenBackground()
        .navigationTitle("Athlete")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: model.dataVersion) { await load() }
        .sensoryFeedback(.selection, trigger: tab)
    }

    private func load() async {
        guard let client = model.client else { return }
        await store.load(client: client)
        if model.settings == nil, let s = try? await client.settings() { model.apply(s) }
    }
}

/// Athlete data: weekly totals (two years), the current thresholds and the gear list; per sport
/// (loaded when its tab opens) the peaks for the profiles / records, the month-by-month bests and
/// the recent sessions.
@MainActor
@Observable
final class AthleteStore {
    let weekly = Remote<[WeekSummary]>()
    let thresholds = Remote<CurrentThresholds>()
    let gear = Remote<[GearSummary]>()
    private(set) var sports: [Sport: AthleteSportStore] = [:]

    func load(client: APIClient) async {
        async let a: Void = weekly.load(cached: { client.cached(Endpoints.weekly(weeks: 104)) }, fetch: { try await client.weekly(weeks: 104) })
        async let b: Void = thresholds.load(cached: { client.cached(Endpoints.currentThresholds()) }, fetch: { try await client.currentThresholds() })
        async let c: Void = loadGear(client: client)
        _ = await (a, b, c)
    }

    func loadGear(client: APIClient) async {
        await gear.load(cached: { client.cached(Endpoints.gear()) }, fetch: { try await client.gear() })
    }

    func sport(_ s: Sport) -> AthleteSportStore {
        if let x = sports[s] { return x }
        let x = AthleteSportStore(sport: s)
        sports[s] = x
        return x
    }

    /// Makes `item` the current gear of `sport` (optimistic; the server moves the sport off the previous one).
    func switchGear(_ item: GearSummary, to sport: Sport, client: APIClient, model: AppModel) async {
        guard let patch = GearInUseModel.switchPatch(item, to: sport) else { return }
        let before = gear.value
        gear.update { GearInUseModel.applySwitch($0, owner: item.id, sport: sport) }
        do {
            _ = try await client.patchGear(id: item.id, patch)
            model.showToast("New \(sport.label.lowercased()) activities get \(item.name)")
            await loadGear(client: client)
        } catch {
            if let before { gear.set(before) }
            model.showError(error, doing: "switch gear")
        }
    }
}

@MainActor
@Observable
final class AthleteSportStore {
    let sport: Sport
    /// 42d, 90d, season, all (profiles, records, calculators)
    let peaks = Remote<PeaksTrend>()
    /// the last 12 months + all-time (bests over time)
    let months = Remote<PeaksTrend>()
    let recent = Remote<ActivityPage>()
    private(set) var monthKeys: [String] = []

    init(sport: Sport) { self.sport = sport }

    var hasOverTime: Bool { sport == .bike || sport == .run }

    func load(client: APIClient, today: LocalDate) async {
        let s = sport
        let ranges = PeakPeriod.keys
        let query = ActivityQuery(sport: s, limit: 6)
        monthKeys = lastMonths(today, 12)
        let monthRanges = monthKeys + ["all"]
        async let a: Void = peaks.load(cached: { client.cached(Endpoints.peaks(sport: s, ranges: ranges)) },
                                       fetch: { try await client.peaks(sport: s, ranges: ranges) })
        async let b: Void = recent.load(cached: { client.cached(Endpoints.activities(query)) }, fetch: { try await client.activities(query) })
        if hasOverTime {
            async let c: Void = months.load(cached: { client.cached(Endpoints.peaks(sport: s, ranges: monthRanges)) },
                                            fetch: { try await client.peaks(sport: s, ranges: monthRanges) })
            _ = await (a, b, c)
        } else {
            _ = await (a, b)
        }
    }
}

// MARK: - Header and sport chips

@MainActor
private struct AthleteHeaderView: View {
    let model: AthleteHeaderModel
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        HStack(spacing: Theme.Space.m) {
            Text(model.initials)
                .font(Theme.Typography.title2)
                .foregroundStyle(c.onAccent)
                .frame(width: 64, height: 64)
                .background(c.accentColor, in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                Text(model.name)
                    .font(Theme.Typography.title1)
                    .foregroundStyle(c.fg1)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                    .accessibilityAddTraits(.isHeader)
                if !model.facts.isEmpty {
                    Text(model.facts)
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg3)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 0)
            NavigationLink(value: Route.editProfile) {
                Image(systemName: "pencil")
                    .font(.body.weight(.medium))
                    .foregroundStyle(c.fg3)
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel("Edit profile")
        }
        .accessibilityIdentifier("athlete-header")
    }
}

@MainActor
private struct SportChips: View {
    let sports: [Sport]
    let selection: Sport?
    let select: (Sport?) -> Void
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: Theme.Space.xxs) {
                    chip(nil)
                    ForEach(sports, id: \.self) { chip($0) }
                }
                .padding(.horizontal, Theme.Space.gutter)
                .padding(.vertical, Theme.Space.xs)
            }
            // a soft edge on both sides says "there is more" when chips run off screen
            .mask {
                HStack(spacing: 0) {
                    LinearGradient(colors: [.clear, .black], startPoint: .leading, endPoint: .trailing).frame(width: Theme.Space.gutter)
                    Color.black
                    LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing).frame(width: Theme.Space.xl)
                }
            }
            // keep the selected sport in view (a deep link to a sport far right, or after a tap near the edge)
            .onAppear { proxy.scrollTo(key(selection), anchor: .center) }
            .onChange(of: selection) { _, s in
                withAnimation(Theme.Motion.smooth) { proxy.scrollTo(key(s), anchor: .center) }
            }
            .onChange(of: sports) { _, _ in proxy.scrollTo(key(selection), anchor: .center) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Sports")
    }

    private func key(_ s: Sport?) -> String { s?.rawValue ?? "all" }

    private func chip(_ s: Sport?) -> some View {
        let c = Theme.colors(accent)
        let on = selection == s
        return Button { select(s) } label: {
            HStack(spacing: 6) {
                if let s { SportMark(sport: s, size: 18).opacity(on ? 1 : 0.7) }
                // sized by the semibold label so a chip keeps its width when selected (no sideways jump)
                ZStack {
                    Text(s?.label ?? "All").font(Theme.Typography.bodySmall.weight(.semibold)).hidden()
                    Text(s?.label ?? "All")
                        .font(on ? Theme.Typography.bodySmall.weight(.semibold) : Theme.Typography.bodySmall)
                }
            }
            .foregroundStyle(on ? c.fg1 : c.fg3)
            .padding(.horizontal, Theme.Space.s)
            .frame(minHeight: 36)
            .background {
                RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous)
                    .fill(on ? c.surface2 : Color.clear)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .id(key(s))
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("athlete-tab-\(key(s))")
    }
}

// MARK: - All

@MainActor
private struct AthleteOverview: View {
    let weeks: [WeekSummary]
    let sports: [Sport]
    let store: AthleteStore
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        let vm = AthleteOverviewModel(weeks: weeks, sports: sports, today: model.today, units: model.units)
        VStack(alignment: .leading, spacing: Theme.Space.xl) {
            AthleteSection(vm.title, note: vm.description, id: "athlete-year") {
                VStack(alignment: .leading, spacing: Theme.Space.l) {
                    TileGrid(tiles: vm.tiles, columns: 2)
                    if !vm.mix.isEmpty {
                        VStack(alignment: .leading, spacing: Theme.Space.xs) {
                            GeometryReader { geo in
                                HStack(spacing: 2) {
                                    ForEach(vm.mix) { m in
                                        Rectangle()
                                            .fill(DataColor.sport(m.sport))
                                            .frame(width: max(2, (geo.size.width - CGFloat(vm.mix.count - 1) * 2) * m.fraction))
                                    }
                                }
                            }
                            .frame(height: 8)
                            .clipShape(Capsule())
                            .accessibilityHidden(true)
                            FlowRow(items: vm.mix) { m in
                                HStack(spacing: 6) {
                                    SportMark(sport: m.sport, size: 16)
                                    Text(m.sport.label).foregroundStyle(c.fg2)
                                    Text(m.text).foregroundStyle(c.fg3).monospacedDigit()
                                }
                                .font(Theme.Typography.bodySmall)
                                .accessibilityElement(children: .combine)
                            }
                        }
                    }
                }
            }
            if !vm.fitness.isEmpty {
                AthleteSection("Fitness now", actionTitle: "Trends", action: { model.selectedTab = .trends }, id: "athlete-fitness") {
                    TileGrid(tiles: vm.fitness, columns: 3)
                }
            }
            WeightCard()
            GearInUseSection(sport: nil, store: store)
            ThresholdsSection(sport: nil, thresholds: store.thresholds)
        }
    }
}

// MARK: - One sport

@MainActor
private struct AthleteSportView: View {
    let sport: Sport
    let weeks: [WeekSummary]
    let store: AthleteStore
    @Environment(AppModel.self) private var model

    var body: some View {
        let vm = AthleteSportModel(sport: sport, weeks: weeks, today: model.today, units: model.units)
        let data = store.sport(sport)
        VStack(alignment: .leading, spacing: Theme.Space.xl) {
            AthleteSection(vm.title, note: vm.description, id: "athlete-sport-summary") {
                TileGrid(tiles: vm.tiles, columns: 2)
            }
            if let peaks = data.peaks.value {
                let weight = AthleteHeaderModel.weight(store.thresholds.value)
                if sport == .bike { PowerProfileSection(peaks: peaks, weightKg: weight, sex: model.settings?.sex ?? .unspecified) }
                if sport == .run { RunProfileSection(peaks: peaks) }
                ThresholdsSection(sport: sport, thresholds: store.thresholds)
                if sport == .bike,
                   let calc = PowerCalculatorModel(estimate: peaks.estimate.criticalPower,
                                                   curve90: peaks.range(PeakPeriod.ninetyDays.rawValue)?.powerCurve ?? [], weightKg: weight) {
                    PowerCalculatorSection(model: calc)
                }
                if sport == .run, let calc = RaceCalculatorModel(efforts: peaks.range("all")?.efforts ?? [], units: model.units) {
                    RaceCalculatorSection(model: calc)
                }
                if let records = RecordsModel(sport: sport, range: peaks.range("all"), other: peaks.range("90d"), today: model.today, units: model.units) {
                    RecordsSection(sport: sport, records: records)
                }
                if sport == .run, let predictions = RacePredictionsModel(efforts: peaks.range("all")?.efforts ?? [], rangeLabel: "all-time", units: model.units) {
                    RacePredictionsView(model: predictions)
                }
            } else if data.peaks.isFirstLoad {
                LoadingBlock()
            } else {
                ThresholdsSection(sport: sport, thresholds: store.thresholds)
            }
            if data.hasOverTime, let months = data.months.value {
                OverTimeSection(sport: sport, peaks: months, monthKeys: data.monthKeys,
                                weightKg: AthleteHeaderModel.weight(store.thresholds.value))
            }
            if GearInUseModel.showsGear(for: sport) {
                GearInUseSection(sport: sport, store: store)
            }
            SportVolumeSection(model: vm)
            RecentSessionsSection(sport: sport, page: data.recent.value)
        }
        .task(id: model.dataVersion) {
            guard let client = model.client else { return }
            await data.load(client: client, today: model.today)
        }
    }
}

// MARK: - Shared building blocks

/// A section title, an optional one-line note under it and the content.
@MainActor
struct AthleteSection<Content: View>: View {
    let title: String
    var note: String? = nil
    var actionTitle: String? = nil
    var action: (() -> Void)? = nil
    var id: String
    let content: Content
    @Environment(\.hermesAccent) private var accent

    init(_ title: String, note: String? = nil, actionTitle: String? = nil, action: (() -> Void)? = nil, id: String,
         @ViewBuilder content: () -> Content) {
        self.title = title; self.note = note; self.actionTitle = actionTitle; self.action = action; self.id = id
        self.content = content()
    }

    var body: some View {
        let c = Theme.colors(accent)
        ScreenSection(title, actionTitle: actionTitle, action: action) {
            VStack(alignment: .leading, spacing: Theme.Space.m) {
                if let note, !note.isEmpty {
                    Text(note)
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg3)
                        .fixedSize(horizontal: false, vertical: true)
                }
                content
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }
}

/// Figure tiles in a grid (label, value + unit, hint).
@MainActor
struct TileGrid: View {
    let tiles: [AthleteTile]
    var columns: Int = 2
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: Theme.Space.m, alignment: .topLeading),
                                 count: typeSize.isAccessibilitySize ? 1 : columns),
                  alignment: .leading, spacing: Theme.Space.l) {
            ForEach(tiles) { t in TileView(tile: t) }
        }
    }
}

/// Label, value + unit and a hint that may wrap (the shared LabelledStat keeps it to one line).
@MainActor
private struct TileView: View {
    let tile: AthleteTile
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        VStack(alignment: .leading, spacing: Theme.Space.xxs) {
            Text(tile.label).font(Theme.Typography.label).foregroundStyle(c.fg3)
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(tile.value).font(Theme.Typography.statMedium).foregroundStyle(c.fg1)
                if !tile.unit.isEmpty { Text(tile.unit).font(Theme.Typography.bodySmall).foregroundStyle(c.fg3) }
            }
            if let hint = tile.hint {
                Text(hint).font(Theme.Typography.caption).foregroundStyle(c.fg2).fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// Items laid out left to right, wrapping onto new lines.
struct FlowRow<Item: Identifiable, Cell: View>: View {
    let items: [Item]
    @ViewBuilder let cell: (Item) -> Cell

    var body: some View {
        FlowLayout(spacing: Theme.Space.m, lineSpacing: Theme.Space.xxs) {
            ForEach(items) { cell($0) }
        }
    }
}

struct FlowLayout: Layout {
    var spacing: CGFloat
    var lineSpacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, maxX: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            if x > 0 && x + s.width > width { x = 0; y += line + lineSpacing; line = 0 }
            x += s.width + spacing
            maxX = max(maxX, x - spacing)
            line = max(line, s.height)
        }
        return CGSize(width: min(maxX, width), height: y + line)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, line: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            if x > bounds.minX && x + s.width > bounds.maxX { x = bounds.minX; y += line + lineSpacing; line = 0 }
            v.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(s))
            x += s.width + spacing
            line = max(line, s.height)
        }
    }
}
