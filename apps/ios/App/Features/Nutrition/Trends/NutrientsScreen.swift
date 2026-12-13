import SwiftUI
import Charts
import CadenceKit

/// The diary days of a range, fetched in ≤ 31-day windows (`GET nutrition/diary`), with the cached
/// copy painting first when every window is cached.
@MainActor
enum NutrientDays {
    /// The server's today (time zone / demo clock) from the cached Today response, else the device's.
    static func today(_ model: AppModel) -> LocalDate {
        model.client?.cached(Endpoints.today())?.value.date ?? model.today
    }

    static func cached(_ client: APIClient, range: NutrientRange, today: LocalDate) -> Cached<[NutritionDay]>? {
        var days: [NutritionDay] = []
        var oldest = Date()
        for w in range.windows(today: today) {
            guard let hit = client.cached(Endpoints.nutritionDiary(from: w.from, to: w.to)) else { return nil }
            days += hit.value.days
            oldest = min(oldest, hit.storedAt)
        }
        return Cached(value: days, storedAt: oldest)
    }

    static func fetch(_ client: APIClient, range: NutrientRange, today: LocalDate) async throws -> [NutritionDay] {
        let windows = range.windows(today: today)
        return try await withThrowingTaskGroup(of: (Int, [NutritionDay]).self) { group in
            for (i, w) in windows.enumerated() {
                group.addTask { (i, try await client.nutritionDiary(from: w.from, to: w.to).days) }
            }
            var parts: [Int: [NutritionDay]] = [:]
            for try await (i, days) in group { parts[i] = days }
            return windows.indices.flatMap { parts[$0] ?? [] }
        }
    }
}

/// Nutrients (UX spec §6.4): vitamins, minerals and the rest averaged over a range against their
/// targets / limits, grouped, biggest gaps first, with the micronutrient coverage note. A row
/// opens the nutrient's detail.
@MainActor
struct NutrientsScreen: View {
    var initialRange: NutrientRange = .week
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var remote = Remote<[NutritionDay]>()
    @State private var range: NutrientRange? = nil

    private var current: NutrientRange { range ?? initialRange }

    var body: some View {
        let c = Theme.colors(accent)
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Space.xl) {
                VStack(alignment: .leading, spacing: Theme.Space.s) {
                    Picker("Range", selection: Binding(get: { current }, set: { range = $0 })) {
                        ForEach(NutrientRange.allCases) { r in Text(r.label).tag(r) }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("nutrients-range")
                    if remote.isOffline { OfflineNotice(storedAt: remote.storedAt) }
                }
                if let days = remote.value {
                    let m = NutrientsModel(days: days, today: NutrientDays.today(model))
                    if m.isEmpty {
                        EmptyState(symbol: "leaf", title: "Nothing logged in this range",
                                   message: "Log food in the diary to see your vitamins and minerals.")
                    } else {
                        VStack(alignment: .leading, spacing: Theme.Space.xs) {
                            Text(m.basisText(range: current))
                                .font(Theme.Typography.bodySmall)
                                .foregroundStyle(c.fg2)
                            if let note = m.coverageNote {
                                if note.isWarning {
                                    Label(note.text, systemImage: "info.circle")
                                        .font(Theme.Typography.bodySmall)
                                        .foregroundStyle(c.fg2)
                                        .padding(Theme.Space.s)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
                                } else {
                                    Text(note.text)
                                        .font(Theme.Typography.caption)
                                        .foregroundStyle(c.fg3)
                                }
                            }
                        }
                        ForEach(m.sections) { section in
                            ScreenSection(section.title) {
                                NutrientRowsCard(rows: section.rows)
                            }
                        }
                    }
                } else if remote.failedEmpty {
                    FailedBlock(error: remote.error) { Task { await load() } }
                } else {
                    LoadingBlock()
                }
            }
            .padding(.horizontal, Theme.Space.gutter)
            .padding(.top, Theme.Space.m)
            .padding(.bottom, Theme.Space.xxl)
            .frame(maxWidth: 700)
            .frame(maxWidth: .infinity)
        }
        .screenBackground()
        .navigationTitle("Nutrients")
        .navigationBarTitleDisplayMode(.large)
        .refreshable { await load() }
        .task(id: "\(current.rawValue)|\(model.dataVersion)") { await load() }
    }

    private func load() async {
        guard let client = model.client else { return }
        let r = current, today = NutrientDays.today(model)
        await remote.load(cached: { NutrientDays.cached(client, range: r, today: today) },
                          fetch: { try await NutrientDays.fetch(client, range: r, today: today) })
    }
}

/// Rows in one card: name + status, amount vs goal, a neutral bar with the goal at 100 %.
@MainActor
struct NutrientRowsCard: View {
    let rows: [NutrientRow]
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        VStack(spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                NavigationLink(value: Route.nutrient(key: row.key.rawValue)) {
                    NutrientRowView(row: row)
                }
                .buttonStyle(.plain)
                .zoomSource(Route.nutrient(key: row.key.rawValue))
                .accessibilityIdentifier("nutrient-row-\(row.key.rawValue)")
                if i < rows.count - 1 {
                    Rectangle().fill(c.line1).frame(height: 0.5).padding(.leading, Theme.Space.m)
                }
            }
        }
        .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
    }
}

@MainActor
private struct NutrientRowView: View {
    let row: NutrientRow
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        VStack(alignment: .leading, spacing: Theme.Space.xs) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Space.xs) {
                Text(row.label)
                    .font(Theme.Typography.body)
                    .foregroundStyle(c.fg1)
                if let word = row.status.word {
                    HStack(spacing: 3) {
                        Image(systemName: row.status == .high ? "exclamationmark.triangle.fill" : "arrow.down")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(row.status == .high ? DataColor.serious : DataColor.warn)
                            .accessibilityHidden(true)
                        Text(word)
                            .font(Theme.Typography.caption)
                            .foregroundStyle(c.fg2)
                    }
                }
                Spacer(minLength: Theme.Space.s)
                Text(row.amountText)
                    .font(Theme.Typography.numeric)
                    .foregroundStyle(c.fg2)
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(c.fg4)
                    .accessibilityHidden(true)
            }
            if let f = row.fraction {
                HStack(spacing: Theme.Space.s) {
                    GoalBar(fraction: f)
                    Text(row.percentText ?? "")
                        .font(Theme.Typography.caption.monospacedDigit())
                        .foregroundStyle(c.fg3)
                        .frame(minWidth: 40, alignment: .trailing)
                }
            }
        }
        .padding(.horizontal, Theme.Space.m)
        .padding(.vertical, Theme.Space.s)
        .frame(minHeight: 56)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(row.accessibilityText))
        .accessibilityAddTraits(.isButton)
    }
}

/// A neutral bar whose goal sits at 75 % of the width (a tick), so going past it stays visible.
@MainActor
struct GoalBar: View {
    let fraction: Double
    var height: CGFloat = 4
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        GeometryReader { geo in
            let goalX = geo.size.width * 0.75
            ZStack(alignment: .leading) {
                Capsule().fill(c.surface3)
                Capsule()
                    .fill(c.fg2)
                    .frame(width: max(height, min(geo.size.width, goalX * CGFloat(max(0, fraction)))))
                Rectangle()
                    .fill(c.fg1)
                    .frame(width: 1.5, height: height + 6)
                    .offset(x: goalX - 0.75)
            }
            .frame(height: geo.size.height)
        }
        .frame(height: height + 6)
        .accessibilityHidden(true)
    }
}

// MARK: - Nutrient detail

/// One nutrient (UX spec §7): daily intake with the 7-day average and the target / upper limit,
/// figures, the foods it came from, and the athlete's own foods richest in it (one tap re-logs one
/// to today).
@MainActor
struct NutrientDetailScreen: View {
    let key: String
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var remote = Remote<[NutritionDay]>()
    @State private var range: NutrientRange = .fourWeeks
    @State private var selection: Double? = nil
    @State private var adding: String? = nil
    @State private var added = 0

    private var nutrient: NutrientKey? { NutrientKey(rawValue: key) }

    var body: some View {
        let c = Theme.colors(accent)
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Space.xl) {
                if let nutrient {
                    VStack(alignment: .leading, spacing: Theme.Space.s) {
                        Picker("Range", selection: $range) {
                            ForEach(NutrientRange.allCases.filter { $0 != .day }) { r in Text(r.label).tag(r) }
                        }
                        .pickerStyle(.segmented)
                        if remote.isOffline { OfflineNotice(storedAt: remote.storedAt) }
                    }
                    if let days = remote.value {
                        let today = NutrientDays.today(model)
                        let from = Day(today).map { $0.adding(days: -(range.days - 1)).string } ?? today
                        content(NutrientDetailModel(key: nutrient, days: days, today: today, from: from, range: range), c)
                    } else if remote.failedEmpty {
                        FailedBlock(error: remote.error) { Task { await load() } }
                    } else {
                        LoadingBlock()
                    }
                } else {
                    EmptyState(symbol: "leaf", title: "Unknown nutrient", message: nil)
                }
            }
            .padding(.horizontal, Theme.Space.gutter)
            .padding(.top, Theme.Space.m)
            .padding(.bottom, Theme.Space.xxl)
            .frame(maxWidth: 700)
            .frame(maxWidth: .infinity)
        }
        .screenBackground()
        .navigationTitle(nutrient?.label ?? "Nutrient")
        .navigationBarTitleDisplayMode(.large)
        .refreshable { await load() }
        .task(id: "\(range.rawValue)|\(model.dataVersion)") { await load() }
        .sensoryFeedback(.success, trigger: added)
    }

    @ViewBuilder
    private func content(_ m: NutrientDetailModel, _ c: ThemeColors) -> some View {
        if let eyebrow = m.eyebrow {
            Text(eyebrow)
                .font(Theme.Typography.bodySmall)
                .foregroundStyle(c.fg2)
                .padding(.top, -Theme.Space.l)
        }
        if m.isEmpty {
            EmptyState(symbol: "leaf", title: "Nothing logged in this range", message: nil)
        } else {
            ScreenSection(nil) {
                VStack(alignment: .leading, spacing: Theme.Space.m) {
                    plot(m, c)
                        .frame(height: 200)
                    HStack(spacing: Theme.Space.m) {
                        ChartKey(color: c.accentColor, label: "7-day avg")
                        if m.target != nil { ChartKey(color: c.fg2, label: "Target", dashed: true) }
                        if m.limit != nil { ChartKey(color: c.fg4, label: "Upper limit", dashed: true) }
                        Spacer(minLength: 0)
                    }
                }
            }
            TileGrid(tiles: m.tiles, columns: m.tiles.count >= 3 ? 3 : 2)
            if !m.sources.isEmpty {
                ScreenSection("Top sources") {
                    VStack(spacing: 0) {
                        ForEach(Array(m.sources.enumerated()), id: \.element.id) { i, s in
                            HStack(spacing: Theme.Space.s) {
                                Text(s.name)
                                    .font(Theme.Typography.bodySmall)
                                    .foregroundStyle(c.fg1)
                                    .lineLimit(1)
                                Spacer(minLength: Theme.Space.s)
                                Text(NutritionFormat.value(s.perDay, m.key) + "/day")
                                    .font(Theme.Typography.numeric)
                                    .foregroundStyle(c.fg2)
                                Text(Format.percent(s.share))
                                    .font(Theme.Typography.caption.monospacedDigit())
                                    .foregroundStyle(c.fg3)
                                    .frame(minWidth: 40, alignment: .trailing)
                            }
                            .padding(.horizontal, Theme.Space.m)
                            .frame(minHeight: 44)
                            .accessibilityElement(children: .combine)
                            if i < m.sources.count - 1 {
                                Rectangle().fill(c.line1).frame(height: 0.5).padding(.leading, Theme.Space.m)
                            }
                        }
                    }
                    .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
                }
            }
            if !m.richFoods.isEmpty {
                ScreenSection("High in \(m.key.label.lowercased()), from your history") {
                    VStack(spacing: 0) {
                        ForEach(Array(m.richFoods.enumerated()), id: \.element.id) { i, f in
                            HStack(spacing: Theme.Space.s) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(f.name)
                                        .font(Theme.Typography.bodySmall)
                                        .foregroundStyle(c.fg1)
                                        .lineLimit(1)
                                    Text([f.entry.amountText, NutritionFormat.value(f.amount, m.key)].filter { !$0.isEmpty }.joined(separator: Format.dot))
                                        .font(Theme.Typography.caption)
                                        .foregroundStyle(c.fg3)
                                }
                                Spacer(minLength: Theme.Space.s)
                                Button {
                                    Task { await relog(f) }
                                } label: {
                                    Group {
                                        if adding == f.id { ProgressView() } else { Image(systemName: "plus.circle") }
                                    }
                                    .font(.title3)
                                    .frame(width: 44, height: 44)
                                }
                                .buttonStyle(.borderless)
                                .disabled(adding != nil)
                                .accessibilityLabel("Add \(f.name) to today")
                            }
                            .padding(.leading, Theme.Space.m)
                            .padding(.trailing, Theme.Space.xxs)
                            .frame(minHeight: 52)
                            if i < m.richFoods.count - 1 {
                                Rectangle().fill(c.line1).frame(height: 0.5).padding(.leading, Theme.Space.m)
                            }
                        }
                    }
                    .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
                }
            }
        }
    }

    private func plot(_ m: NutrientDetailModel, _ c: ThemeColors) -> some View {
        let label = selection.flatMap { m.scrubLabel(at: $0) }
        return Chart {
            ForEach(m.bars) { bar in
                RectangleMark(xStart: .value("Start", bar.x - 0.32), xEnd: .value("End", bar.x + 0.32),
                              yStart: .value("Zero", 0.0), yEnd: .value("Amount", bar.value))
                    .foregroundStyle(bar.hollow ? c.fg3.opacity(0.25) : (label?.x == bar.x ? c.fg2 : c.fg3.opacity(0.55)))
                    .cornerRadius(1.5)
            }
            if let t = m.target {
                RuleMark(y: .value("Target", t))
                    .foregroundStyle(c.fg2)
                    .lineStyle(StrokeStyle(lineWidth: 1.2, dash: [4, 3]))
            }
            if let l = m.limit, m.yDomain.contains(l) {
                RuleMark(y: .value("Limit", l))
                    .foregroundStyle(c.fg4)
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [2, 3]))
            }
            ForEach(Array(m.average.enumerated()), id: \.offset) { i, seg in
                ForEach(seg, id: \.x) { p in
                    LineMark(x: .value("Day", p.x), y: .value("7-day avg", p.y), series: .value("Series", "avg\(i)"))
                        .foregroundStyle(c.accentColor)
                        .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round))
                        .interpolationMethod(.monotone)
                }
            }
            if let label {
                RuleMark(x: .value("Selected", label.x))
                    .foregroundStyle(c.fg2)
                    .lineStyle(StrokeStyle(lineWidth: 1))
            }
        }
        .chartXScale(domain: m.xDomain)
        .chartYScale(domain: m.yDomain)
        .chartLegend(.hidden)
        .hermesAxes(xTicks: m.xTicks, yTicks: m.yTicks, accent: accent)
        .chartScrub(selection: $selection, anchor: label?.x, label: label)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("\(m.key.label) chart"))
        .accessibilityValue(Text(m.accessibilitySummary))
        .accessibilityIdentifier("chart-nutrient")
    }

    private func load() async {
        guard let client = model.client else { return }
        let r = range, today = NutrientDays.today(model)
        await remote.load(cached: { NutrientDays.cached(client, range: r, today: today) },
                          fetch: { try await NutrientDays.fetch(client, range: r, today: today) })
    }

    /// Copies the entry into today's meal for the time of day (Undo deletes the copy).
    private func relog(_ f: NutrientDetailModel.RichFood) async {
        guard let client = model.client else { return }
        let meal = NutritionMath.mealForNow()
        adding = f.id
        defer { adding = nil }
        do {
            let created = try await client.copyEntries(.ids([f.entry.id]), to: EntryDestination(date: NutrientDays.today(model), meal: meal))
            added += 1
            await model.didWrite()
            model.showToast("Added \(f.name) to \(meal.title)") {
                do {
                    _ = try await client.deleteEntries(.ids(created.map(\.id)))
                    await model.didWrite()
                } catch {
                    model.showError(error, doing: "undo")
                }
            }
        } catch {
            model.showError(error, doing: "add \(f.name)")
        }
    }
}
