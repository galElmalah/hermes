import SwiftUI
import Charts
import CadenceKit

/// Nutrition trends (UX spec §6): "am I eating to plan, and is the scale agreeing?" Headline
/// figures, intake vs target (the hero), the macro split by week, the energy balance against the
/// weight trend (with the weight the logs predict), adherence and observed maintenance. Links to
/// Nutrients and Weight.
@MainActor
struct NutritionTrendsScreen: View {
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var remote = Remote<NutritionTrend>()
    @AppStorage("hermes.nutritionTrends.range") private var rangeRaw = WeightRange.sixWeeks.rawValue

    private var range: WeightRange { WeightRange(rawValue: rangeRaw) ?? .sixWeeks }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Space.xl) {
                VStack(alignment: .leading, spacing: Theme.Space.s) {
                    Picker("Range", selection: $rangeRaw) {
                        ForEach(WeightRange.allCases) { r in Text(r.label).tag(r.rawValue) }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("nutrition-trends-range")
                    if remote.isOffline { OfflineNotice(storedAt: remote.storedAt) }
                }
                if let t = remote.value {
                    content(t)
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
        .navigationTitle("Nutrition trends")
        .navigationBarTitleDisplayMode(.large)
        .refreshable { await load() }
        .task(id: "\(rangeRaw)|\(model.dataVersion)") { await load() }
    }

    @ViewBuilder
    private func content(_ t: NutritionTrend) -> some View {
        let units = model.units
        TrendsHeadlineRow(figures: NutritionTrendsText.headline(t, units: units))
        IntakeSection(chart: IntakeChartModel(trend: t, range: range))
        MacroSplitSection(model: MacroSplitModel(trend: t, proteinTargetG: t.targets?.proteinG,
                                                 carbsTargetG: t.targets?.carbsG, fatTargetG: t.targets?.fatG),
                          weightKg: t.days.last(where: { $0.trendKg != nil })?.trendKg)
        EnergyBalanceSection(chart: EnergyBalanceChartModel(trend: t, range: range, units: units))
        ScreenSection("Adherence") {
            VStack(alignment: .leading, spacing: Theme.Space.m) {
                Text("Complete days only: \(t.adherence.countedDays) of \(t.adherence.totalDays). On target means within \u{00B1}10% of the day\u{2019}s budget, exercise included.")
                    .font(Theme.Typography.bodySmall)
                    .foregroundStyle(Theme.colors(accent).fg3)
                    .fixedSize(horizontal: false, vertical: true)
                TileGrid(tiles: NutritionTrendsText.adherenceTiles(t.adherence), columns: 2)
            }
        }
        MaintenanceSection(balance: t.energyBalance)
        ScreenSection("More") {
            VStack(spacing: 0) {
                NutritionLinkRow(title: "Nutrients", subtitle: "Vitamins and minerals vs targets", symbol: "leaf",
                                 route: .nutritionNutrients, identifier: "nutrition-trends-nutrients")
                Rectangle().fill(Theme.colors(accent).line1).frame(height: 0.5).padding(.leading, 52)
                NutritionLinkRow(title: "Weight", subtitle: "Trend, log and goal", symbol: "scalemass",
                                 route: .weight, identifier: "nutrition-trends-weight")
            }
            .background(Theme.colors(accent).surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
        }
    }

    private func load() async {
        guard let client = model.client else { return }
        let today = remote.value?.today ?? NutrientDays.today(model)
        let from = range.from(today: today)
        await remote.load(cached: { client.cached(Endpoints.nutritionTrend(from: from, to: today)) },
                          fetch: { try await client.nutritionTrend(from: from, to: today) })
        // the server's today decides the window (time zone / demo clock): refetch once if it differs
        if let t = remote.value, t.today != today { await load() }
    }
}

/// A row that pushes a route: glyph, title + subtitle, chevron.
@MainActor
struct NutritionLinkRow: View {
    let title: String
    let subtitle: String?
    let symbol: String
    let route: Route
    var identifier: String? = nil
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        NavigationLink(value: route) {
            HStack(spacing: Theme.Space.s) {
                Image(systemName: symbol)
                    .font(.body)
                    .foregroundStyle(c.fg2)
                    .frame(width: 24)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(Theme.Typography.body).foregroundStyle(c.fg1)
                    if let subtitle {
                        Text(subtitle).font(Theme.Typography.caption).foregroundStyle(c.fg3)
                    }
                }
                Spacer(minLength: Theme.Space.s)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(c.fg4)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, Theme.Space.m)
            .frame(minHeight: 56)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .zoomSource(route)
        .accessibilityIdentifier(identifier ?? "")
    }
}

// MARK: - Intake vs target

@MainActor
private struct IntakeSection: View {
    let chart: IntakeChartModel
    @State private var selection: Double? = nil
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        ScreenSection("Intake vs target") {
            VStack(alignment: .leading, spacing: Theme.Space.m) {
                if chart.isEmpty {
                    EmptyState(symbol: "fork.knife", title: "Nothing logged in this range",
                               message: "Log food in the diary and your intake shows up here.")
                } else {
                    selectionLine(c)
                        .frame(minHeight: 22, alignment: .leading)
                    plot(c)
                        .frame(height: 220)
                    HStack(spacing: Theme.Space.m) {
                        ChartKey(color: c.accentColor, label: "7-day avg", value: chart.lastAverage.map { NutritionFormat.kcal($0) })
                        if chart.lastTarget != nil {
                            ChartKey(color: c.fg2, label: "Target", value: chart.lastTarget.map { NutritionFormat.kcal($0) }, dashed: true)
                        }
                        Spacer(minLength: 0)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func selectionLine(_ c: ThemeColors) -> some View {
        if let date = chart.day(at: selection) {
            NavigationLink(value: Route.nutritionDay(date)) {
                HStack(spacing: 2) {
                    Text("Open \(Format.dayShort(date))")
                    Image(systemName: "chevron.right").font(.caption2.weight(.semibold))
                }
                .font(Theme.Typography.bodySmall)
            }
            .accessibilityIdentifier("nutrition-trends-open-day")
        } else {
            Text("Bars are what you ate each day; hollow bars are days still in progress or marked incomplete. Tap a bar to open that day.")
                .font(Theme.Typography.bodySmall)
                .foregroundStyle(c.fg3)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func plot(_ c: ThemeColors) -> some View {
        let label = selection.flatMap { chart.scrubLabel(at: $0) }
        return Chart {
            ForEach(chart.bars) { bar in
                if bar.hollow {
                    // outline only: left, right and top edges
                    RuleMark(x: .value("Left", bar.x - 0.3), yStart: .value("Zero", 0.0), yEnd: .value("kcal", bar.kcal))
                        .foregroundStyle(c.fg3)
                        .lineStyle(StrokeStyle(lineWidth: 1))
                    RuleMark(x: .value("Right", bar.x + 0.3), yStart: .value("Zero", 0.0), yEnd: .value("kcal", bar.kcal))
                        .foregroundStyle(c.fg3)
                        .lineStyle(StrokeStyle(lineWidth: 1))
                    RuleMark(xStart: .value("Left", bar.x - 0.3), xEnd: .value("Right", bar.x + 0.3), y: .value("kcal", bar.kcal))
                        .foregroundStyle(c.fg3)
                        .lineStyle(StrokeStyle(lineWidth: 1))
                } else {
                    RectangleMark(xStart: .value("Start", bar.x - 0.32), xEnd: .value("End", bar.x + 0.32),
                                  yStart: .value("Zero", 0.0), yEnd: .value("kcal", bar.kcal))
                        .foregroundStyle(label?.x == bar.x ? c.fg2 : c.fg3.opacity(0.55))
                        .cornerRadius(1.5)
                }
            }
            ForEach(Array(chart.target.enumerated()), id: \.offset) { _, p in
                LineMark(x: .value("Day", p.x), y: .value("Target", p.y), series: .value("Series", "target"))
                    .foregroundStyle(c.fg2)
                    .lineStyle(StrokeStyle(lineWidth: 1.2, dash: [4, 3]))
                    .interpolationMethod(.stepCenter)
            }
            ForEach(Array(chart.average.enumerated()), id: \.offset) { i, seg in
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
        .chartXScale(domain: chart.xDomain)
        .chartYScale(domain: chart.yDomain)
        .chartLegend(.hidden)
        .hermesAxes(xTicks: chart.xTicks, yTicks: chart.yTicks, accent: accent)
        .chartScrub(selection: $selection, anchor: label?.x, label: label, sticky: true)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Calorie intake chart"))
        .accessibilityValue(Text(chart.accessibilitySummary))
        .accessibilityIdentifier("chart-nutrition-intake")
    }
}

// MARK: - Macro split

@MainActor
private struct MacroSplitSection: View {
    let model: MacroSplitModel
    let weightKg: Double?
    @State private var metric: MacroSplitMetric = .percent
    @State private var selectedWeek: String? = nil
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        ScreenSection("Macro split") {
            VStack(alignment: .leading, spacing: Theme.Space.m) {
                if model.isEmpty {
                    Text("No complete days in this range yet.")
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg3)
                } else {
                    Picker("Measure", selection: $metric) {
                        ForEach(MacroSplitMetric.allCases) { m in Text(m.label).tag(m) }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("nutrition-macro-metric")
                    plot(c)
                        .frame(height: 190)
                    HStack(spacing: Theme.Space.m) {
                        ForEach(model.latestShares, id: \.macro) { s in
                            ChartKey(color: DataColor.macro(s.macro), label: s.macro.label, value: metric == .percent ? s.text : nil)
                        }
                        Spacer(minLength: 0)
                    }
                    if let s = model.proteinSentence(weightKg: weightKg) {
                        Text(s)
                            .font(Theme.Typography.bodySmall)
                            .foregroundStyle(c.fg2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
    }

    private func plot(_ c: ThemeColors) -> some View {
        let segments = model.segments(metric)
        return Chart {
            ForEach(segments) { seg in
                if metric == .percent {
                    BarMark(x: .value("Week", seg.week), y: .value("Share", seg.value), width: .ratio(0.7))
                        .foregroundStyle(by: .value("Macro", seg.macro.label))
                        .opacity(selectedWeek == nil || selectedWeek == seg.week ? 1 : 0.45)
                } else {
                    BarMark(x: .value("Week", seg.week), y: .value("Grams", seg.value), width: .ratio(0.8))
                        .foregroundStyle(by: .value("Macro", seg.macro.label))
                        .position(by: .value("Macro", seg.macro.label))
                        .opacity(selectedWeek == nil || selectedWeek == seg.week ? 1 : 0.45)
                }
            }
            if metric == .grams {
                ForEach(Macro.allCases) { m in
                    if let t = model.targets[m] {
                        RuleMark(y: .value("Target", t))
                            .foregroundStyle(DataColor.macro(m).opacity(0.8))
                            .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
                    }
                }
            }
        }
        .chartForegroundStyleScale(domain: Macro.allCases.map(\.label), range: Macro.allCases.map { DataColor.macro($0) })
        .chartYScale(domain: model.yDomain(metric))
        .chartLegend(.hidden)
        .hermesCategoryAxes(labelled: model.labelledWeeks, label: { model.week($0)?.label ?? "" },
                             yTicks: model.yTicks(metric), accent: accent)
        .chartScrub(selection: $selectedWeek, anchor: model.week(selectedWeek)?.id, label: model.scrubLabel(week: selectedWeek))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Macro split by week"))
        .accessibilityValue(Text(model.latestShares.map { "\($0.macro.label) \($0.text)" }.joined(separator: ", ")))
        .accessibilityIdentifier("chart-nutrition-macros")
    }
}

// MARK: - Energy balance vs weight trend

@MainActor
private struct EnergyBalanceSection: View {
    let chart: EnergyBalanceChartModel
    @State private var selection: Double? = nil
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        ScreenSection("Energy balance vs weight") {
            VStack(alignment: .leading, spacing: Theme.Space.m) {
                Text("The line is your weight trend; the dashed line is where your logged intake says you should be. Bars are your average daily balance each week.")
                    .font(Theme.Typography.bodySmall)
                    .foregroundStyle(c.fg3)
                    .fixedSize(horizontal: false, vertical: true)
                if chart.isEmpty {
                    EmptyState(symbol: "scalemass", title: "Not enough data",
                               message: "Log food and weigh in to compare the two.")
                } else {
                    let label = selection.flatMap { chart.scrubLabel(at: $0) }
                    if chart.hasWeight {
                        weightPlot(c, label: label)
                            .frame(height: 170)
                            // room for the weight axis' bottom label above the balance axis' top one
                            .padding(.bottom, Theme.Space.l)
                    }
                    balancePlot(c, label: label)
                        .frame(height: 110)
                    HStack(spacing: Theme.Space.m) {
                        ChartKey(color: c.accentColor, label: "Trend")
                        ChartKey(color: c.fg2, label: "Predicted", dashed: true)
                        ChartKey(color: c.fg3, label: "Weekly balance")
                        Spacer(minLength: 0)
                    }
                    Text(chart.sentence)
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg2)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("nutrition-balance-sentence")
                }
            }
        }
    }

    private func weightPlot(_ c: ThemeColors, label: ChartScrubLabel?) -> some View {
        Chart {
            ForEach(chart.predicted, id: \.x) { p in
                LineMark(x: .value("Day", p.x), y: .value("Predicted", p.y), series: .value("Series", "predicted"))
                    .foregroundStyle(c.fg2)
                    .lineStyle(StrokeStyle(lineWidth: 1.4, dash: [4, 3]))
            }
            ForEach(chart.trend, id: \.x) { p in
                LineMark(x: .value("Day", p.x), y: .value("Trend", p.y), series: .value("Series", "trend"))
                    .foregroundStyle(c.accentColor)
                    .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round))
                    .interpolationMethod(.monotone)
            }
            if let label {
                RuleMark(x: .value("Selected", label.x))
                    .foregroundStyle(c.fg2)
                    .lineStyle(StrokeStyle(lineWidth: 1))
                if let y = label.plotY {
                    PointMark(x: .value("Selected", label.x), y: .value("Trend", y))
                        .symbolSize(36)
                        .foregroundStyle(c.accentColor)
                }
            }
        }
        .chartXScale(domain: chart.xDomain)
        .chartYScale(domain: chart.weightDomain)
        .chartLegend(.hidden)
        .hermesAxes(xTicks: chart.xTicks, yTicks: chart.weightTicks, showsX: false, yLabelWidth: 52, accent: accent)
        .chartScrub(selection: $selection, anchor: label?.x, label: label)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Weight trend and predicted weight"))
        .accessibilityValue(Text(chart.accessibilitySummary))
        .accessibilityIdentifier("chart-nutrition-weight")
    }

    private func balancePlot(_ c: ThemeColors, label: ChartScrubLabel?) -> some View {
        Chart {
            RuleMark(y: .value("Zero", 0.0))
                .foregroundStyle(c.line3)
                .lineStyle(StrokeStyle(lineWidth: 1))
            ForEach(chart.bars) { bar in
                RectangleMark(xStart: .value("Start", bar.x - 2.8), xEnd: .value("End", bar.x + 2.8),
                              yStart: .value("Zero", 0.0), yEnd: .value("Balance", bar.balanceKcal))
                    .foregroundStyle(label.map { abs($0.x - bar.x) <= 3.5 } == true ? c.fg2 : c.fg3.opacity(0.55))
                    .cornerRadius(1.5)
            }
            if let label {
                RuleMark(x: .value("Selected", label.x))
                    .foregroundStyle(c.fg2)
                    .lineStyle(StrokeStyle(lineWidth: 1))
            }
        }
        .chartXScale(domain: chart.xDomain)
        .chartYScale(domain: chart.balanceDomain)
        .chartLegend(.hidden)
        .hermesAxes(xTicks: chart.xTicks, yTicks: chart.balanceTicks, yLabelWidth: 52, accent: accent)
        .chartScrub(selection: $selection, anchor: label?.x, label: chart.hasWeight ? nil : label)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Weekly energy balance"))
        .accessibilityValue(Text(chart.bars.last.map { "Latest week \(Format.signed($0.balanceKcal.rounded())) kilocalories a day" } ?? "No complete weeks"))
    }
}

// MARK: - Maintenance

@MainActor
private struct MaintenanceSection: View {
    let balance: EnergyBalance
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        let m = NutritionTrendsText.maintenance(balance)
        ScreenSection("Observed maintenance") {
            VStack(alignment: .leading, spacing: Theme.Space.xs) {
                if let v = m.value {
                    HStack(alignment: .firstTextBaseline, spacing: 3) {
                        Text(v).font(Theme.Typography.statLarge).foregroundStyle(c.fg1)
                        Text("kcal/day").font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
                    }
                }
                Text(m.sentence)
                    .font(Theme.Typography.bodySmall)
                    .foregroundStyle(c.fg2)
                    .fixedSize(horizontal: false, vertical: true)
                ForEach(balance.notes, id: \.self) { note in
                    Text(note)
                        .font(Theme.Typography.caption)
                        .foregroundStyle(c.fg3)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .accessibilityElement(children: .combine)
        }
    }
}
