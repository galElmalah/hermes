import SwiftUI
import Charts
import CadenceKit

/// Weight (web /trends/weight): scale readings and the smoothed trend over a range, the trend /
/// 7-day change / weekly rate / distance to goal, a quick log, the goal and the readings (remove
/// one with Undo). Part of Nutrition (UX spec §6.6: the one nutrition number here is the average
/// intake over the range, linking to Nutrition trends); also reached from the Athlete page, Trends,
/// More, Today and Edit profile.
@MainActor
struct WeightScreen: View {
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var remote = Remote<WeightSummary>()
    @State private var range: WeightRange = .ninetyDays

    var body: some View {
        let c = Theme.colors(accent)
        let units = model.units
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Space.xl) {
                VStack(alignment: .leading, spacing: Theme.Space.s) {
                    Text(subtitle(units))
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg3)
                        .contentTransition(.opacity)
                    Picker("Range", selection: $range) {
                        ForEach(WeightRange.allCases) { r in Text(r.label).tag(r) }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("weight-range")
                    if remote.isOffline { OfflineNotice(storedAt: remote.storedAt) }
                }
                if let s = remote.value {
                    WeightTrendSection(summary: s, range: range)
                    WeightIntakeLine(range: range, today: s.today)
                    TileGrid(tiles: WeightText.tiles(s, units: units), columns: 2)
                    WeightLogSection(today: s.today, latestKg: s.latest?.weightKg) { await load() }
                    WeightGoalSection(summary: s) { await load() }
                    WeightReadingsSection(series: s.series.filter { $0.date >= s.from }) { await load() }
                } else if remote.failedEmpty {
                    FailedBlock(error: remote.error) { Task { await load() } }
                } else {
                    LoadingBlock()
                }
            }
            .padding(.horizontal, Theme.Space.gutter)
            .padding(.vertical, Theme.Space.m)
        }
        .screenBackground()
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Weight")
        .navigationBarTitleDisplayMode(.large)
        .refreshable { await load() }
        .task(id: "\(range.rawValue)|\(model.dataVersion)") { await load() }
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") { hideKeyboard() }
            }
        }
    }

    private func subtitle(_ units: UnitSystem) -> String {
        guard let s = remote.value else { return " " }
        guard let l = s.latest else { return "Log a reading to start your trend" }
        return "Last reading \(WeightUnits(units).text(l.weightKg))\(Format.dot)\(Format.dateMedium(l.date))"
    }

    private func load() async {
        guard let client = model.client else { return }
        let today = remote.value?.today ?? model.today
        let from = range.from(today: today)
        await remote.load(cached: { client.cached(Endpoints.weight(from: from, to: nil)) },
                          fetch: { try await client.weight(from: from, to: nil) })
    }
}

@MainActor
func hideKeyboard() {
    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
}

// MARK: - Intake over the range

/// "Avg intake 1,980 kcal over this range ›" → Nutrition trends. Hidden when nothing is logged.
@MainActor
private struct WeightIntakeLine: View {
    let range: WeightRange
    let today: LocalDate
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var remote = Remote<NutritionTrend>()

    var body: some View {
        let c = Theme.colors(accent)
        VStack(alignment: .leading, spacing: 0) {
            if let avg = remote.value?.average, avg.loggedDays > 0 {
                NavigationLink(value: Route.nutritionTrends) {
                    HStack(spacing: 2) {
                        Text("Avg intake \(NutritionFormat.kcal(avg.kcal)) kcal over this range")
                            .monospacedDigit()
                        Image(systemName: "chevron.right").font(.caption2.weight(.semibold))
                    }
                    .font(Theme.Typography.bodySmall)
                    .foregroundStyle(c.fg3)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("weight-avg-intake")
                .padding(.top, -Theme.Space.l)
            }
        }
        .task(id: "\(range.rawValue)|\(model.dataVersion)") {
            guard let client = model.client else { return }
            let from = range.from(today: today)
            await remote.load(cached: { client.cached(Endpoints.nutritionTrend(from: from, to: today)) },
                              fetch: { try await client.nutritionTrend(from: from, to: today) })
        }
    }
}

// MARK: - Chart

@MainActor
struct WeightTrendSection: View {
    let summary: WeightSummary
    let range: WeightRange
    var title: String? = "Trend"
    var height: CGFloat = 220
    /// false for the summary card: no scrubbing, so a tap opens the Weight screen
    var interactive = true
    @State private var selection: Double? = nil
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        let chart = WeightChartModel(summary: summary, range: range, units: model.units)
        ScreenSection(title) {
            VStack(alignment: .leading, spacing: Theme.Space.m) {
                if title != nil {
                    Text("Dots are your scale readings; the line is a smoothed trend that ignores day-to-day water swings. Judge progress by the line.")
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg3)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if chart.isEmpty {
                    EmptyState(symbol: "scalemass", title: "No readings in this range",
                               message: "Log your weight below, or sync a Garmin scale.")
                } else {
                    plot(chart, c)
                        .frame(height: height)
                    HStack(spacing: Theme.Space.m) {
                        ChartKey(color: c.fg3, label: "Scale")
                        ChartKey(color: c.accentColor, label: "Trend")
                        if chart.goalY != nil { ChartKey(color: DataColor.good, label: "Goal", dashed: true) }
                    }
                }
            }
        }
    }

    private func plot(_ chart: WeightChartModel, _ c: ThemeColors) -> some View {
        let label = selection.flatMap { chart.scrubLabel(at: $0) }
        return Chart {
            if let g = chart.goalY, chart.yDomain.contains(g) {
                RuleMark(y: .value("Goal", g))
                    .foregroundStyle(DataColor.good)
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
            }
            ForEach(chart.readings, id: \.x) { p in
                PointMark(x: .value("Day", p.x), y: .value("Scale", p.y))
                    .symbolSize(18)
                    .foregroundStyle(c.fg3.opacity(0.8))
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
        .chartYScale(domain: chart.yDomain)
        .chartLegend(.hidden)
        .hermesAxes(xTicks: chart.xTicks, yTicks: chart.yTicks, accent: accent)
        .modifier(WeightScrub(on: interactive, selection: $selection, label: label))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Weight chart"))
        .accessibilityValue(Text(chart.accessibilitySummary))
        .accessibilityIdentifier("chart-weight")
    }
}

private struct WeightScrub: ViewModifier {
    let on: Bool
    @Binding var selection: Double?
    let label: ChartScrubLabel?

    func body(content: Content) -> some View {
        if on {
            content.chartScrub(selection: $selection, anchor: label?.x, label: label)
        } else {
            content
        }
    }
}

// MARK: - Log

@MainActor
private struct WeightLogSection: View {
    let today: LocalDate
    let latestKg: Double?
    let reload: () async -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var text = ""
    @State private var date: LocalDate? = nil
    @State private var saving = false
    @State private var invalid = false

    var body: some View {
        let c = Theme.colors(accent)
        let w = WeightUnits(model.units)
        ScreenSection("Log weight") {
            VStack(alignment: .leading, spacing: Theme.Space.s) {
                Text("Weigh in the morning, after the bathroom, before eating \u{2014} same conditions every time.")
                    .font(Theme.Typography.bodySmall)
                    .foregroundStyle(c.fg3)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: Theme.Space.s) {
                    HStack(spacing: Theme.Space.xxs) {
                        TextField(latestKg.map(w.number) ?? "Weight", text: $text)
                            .keyboardType(.decimalPad)
                            .monospacedDigit()
                            .foregroundStyle(invalid ? DataColor.serious : c.fg1)
                            .onChange(of: text) { _, _ in invalid = false }
                            .accessibilityIdentifier("weight-log-value")
                        Text(w.unit).foregroundStyle(c.fg3)
                    }
                    .padding(.horizontal, Theme.Space.s)
                    .frame(height: 40)
                    .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
                    DatePicker("Date", selection: Binding(get: { PickerDate.date(date ?? today) }, set: { date = PickerDate.local($0) }),
                               in: ...PickerDate.date(today), displayedComponents: .date)
                        .labelsHidden()
                    Spacer(minLength: 0)
                    Button {
                        Task { await log() }
                    } label: {
                        if saving { ProgressView() } else { Text("Log") }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(text.trimmingCharacters(in: .whitespaces).isEmpty || saving)
                    .accessibilityIdentifier("weight-log")
                }
                if invalid {
                    Text("Between \(w.number(25)) and \(w.number(300)) \(w.unit).")
                        .font(Theme.Typography.caption)
                        .foregroundStyle(DataColor.serious)
                }
            }
        }
    }

    private func log() async {
        let w = WeightUnits(model.units)
        guard let kg = w.parse(text) else { invalid = true; return }
        guard let client = model.client else { return }
        let day = date ?? today
        saving = true
        defer { saving = false }
        do {
            _ = try await client.logWeight(date: day, kg: kg)
            hideKeyboard()
            text = ""
            date = nil
            model.showToast("Logged \(w.text(kg)) for \(Format.dateMedium(day))")
            await reload()
            // a full write, not a quiet one: the Athlete header, Trends card and Profile show this weight
            // (and the dated weight threshold may have moved), so visible screens must reload
            await model.didWrite()
        } catch {
            model.showError(error, doing: "log your weight")
        }
    }
}

// MARK: - Goal

@MainActor
private struct WeightGoalSection: View {
    let summary: WeightSummary
    let reload: () async -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var text = ""
    @State private var hasDate = false
    @State private var date: LocalDate = ""
    @State private var saving = false
    @State private var invalid = false

    var body: some View {
        let c = Theme.colors(accent)
        let w = WeightUnits(model.units)
        let goal = summary.goal
        let minDate = Day(summary.today).map { $0.adding(days: 1).string } ?? summary.today
        // a target date not set yet starts 12 weeks out (a realistic pace, not tomorrow)
        let defaultDate = Day(summary.today).map { $0.adding(days: 84).string } ?? minDate
        ScreenSection("Goal", actionTitle: goal == nil ? nil : "Clear", action: goal == nil ? nil : { Task { await clear() } }) {
            VStack(alignment: .leading, spacing: Theme.Space.s) {
                Text(goal.map { WeightText.goalSentence($0, units: model.units) }
                     ?? "Set a target to see progress, the weekly rate it needs and when you will get there.")
                    .font(Theme.Typography.bodySmall)
                    .foregroundStyle(c.fg3)
                    .fixedSize(horizontal: false, vertical: true)
                if let goal {
                    ProgressView(value: min(100, max(0, goal.progressPct)), total: 100)
                        .tint(DataColor.good)
                        .accessibilityLabel("Goal progress")
                }
                HStack(spacing: Theme.Space.s) {
                    HStack(spacing: Theme.Space.xxs) {
                        TextField("Target", text: $text)
                            .keyboardType(.decimalPad)
                            .monospacedDigit()
                            .foregroundStyle(invalid ? DataColor.serious : c.fg1)
                            .onChange(of: text) { _, _ in invalid = false }
                            .accessibilityIdentifier("weight-goal-value")
                        Text(w.unit).foregroundStyle(c.fg3)
                    }
                    .padding(.horizontal, Theme.Space.s)
                    .frame(height: 40)
                    .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
                    Spacer(minLength: 0)
                    Button {
                        Task { await save() }
                    } label: {
                        if saving { ProgressView() } else { Text(goal == nil ? "Set goal" : "Update") }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(text.trimmingCharacters(in: .whitespaces).isEmpty || saving)
                    .accessibilityIdentifier("weight-goal-save")
                }
                Toggle("By a date", isOn: $hasDate.animation(Theme.Motion.snappy))
                    .font(Theme.Typography.bodySmall)
                if hasDate {
                    DatePicker("Target date", selection: Binding(get: { PickerDate.date(date.isEmpty ? defaultDate : date) },
                                                                set: { date = PickerDate.local($0) }),
                               in: PickerDate.date(minDate)..., displayedComponents: .date)
                        .font(Theme.Typography.bodySmall)
                }
                if let target = w.parse(text), hasDate,
                   let r = WeightText.impliedRate(targetKg: target, by: date.isEmpty ? defaultDate : date, today: summary.today, trendKg: summary.trendKg) {
                    Text("That is \(w.delta(r.perWeekKg)) per week" + (r.aggressive ? " \u{2014} faster than ~1% of body weight a week, which is hard to sustain alongside training." : "."))
                        .font(Theme.Typography.caption)
                        .foregroundStyle(r.aggressive ? DataColor.warn : c.fg3)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .onAppear { fill() }
        .onChange(of: summary.goal) { _, _ in fill() }
    }

    private func fill() {
        guard let g = summary.goal else { return }
        text = WeightUnits(model.units).number(g.targetKg)
        hasDate = g.targetDate != nil
        date = g.targetDate ?? ""
    }

    private func save() async {
        let w = WeightUnits(model.units)
        guard let kg = w.parse(text) else { invalid = true; return }
        guard let client = model.client else { return }
        let defaultDate = Day(summary.today).map { $0.adding(days: 84).string } ?? summary.today
        saving = true
        defer { saving = false }
        do {
            _ = try await client.setWeightGoal(WeightGoalInput(targetKg: (kg * 10).rounded() / 10,
                                                               targetDate: hasDate ? (date.isEmpty ? defaultDate : date) : nil))
            hideKeyboard()
            model.showToast("Goal saved")
            await reload()
        } catch {
            model.showError(error, doing: "save the goal")
        }
    }

    private func clear() async {
        guard let client = model.client else { return }
        do {
            _ = try await client.clearWeightGoal()
            text = ""
            hasDate = false
            model.showToast("Goal cleared")
            await reload()
        } catch {
            model.showError(error, doing: "clear the goal")
        }
    }
}

// MARK: - Readings

@MainActor
private struct WeightReadingsSection: View {
    let series: [WeightPoint]
    let reload: () async -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        let w = WeightUnits(model.units)
        let rows = Array(series.filter { $0.weightKg != nil }.reversed().prefix(60))
        if !rows.isEmpty {
            ScreenSection("Readings") {
                VStack(spacing: 0) {
                    ForEach(Array(rows.enumerated()), id: \.element.date) { i, p in
                        HStack(spacing: Theme.Space.s) {
                            Text(Format.dateMedium(p.date))
                                .foregroundStyle(c.fg2)
                            Spacer(minLength: Theme.Space.s)
                            Text(w.text(p.weightKg ?? 0))
                                .monospacedDigit()
                                .foregroundStyle(c.fg1)
                            Text("trend \(w.number(p.trendKg))")
                                .font(Theme.Typography.caption)
                                .monospacedDigit()
                                .foregroundStyle(c.fg3)
                                .frame(minWidth: 78, alignment: .trailing)
                            Button {
                                Task { await remove(p) }
                            } label: {
                                Image(systemName: "trash")
                                    .font(.footnote)
                                    .foregroundStyle(c.fg3)
                                    .frame(width: 32, height: 32)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Remove the reading for \(Format.dateMedium(p.date))")
                        }
                        .font(Theme.Typography.bodySmall)
                        .padding(.leading, Theme.Space.m)
                        .padding(.trailing, Theme.Space.xxs)
                        .frame(minHeight: 44)
                        if i < rows.count - 1 {
                            Rectangle().fill(c.line1).frame(height: 0.5).padding(.leading, Theme.Space.m)
                        }
                    }
                }
                .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
            }
        }
    }

    private func remove(_ p: WeightPoint) async {
        guard let client = model.client, let kg = p.weightKg else { return }
        do {
            _ = try await client.logWeight(date: p.date, kg: nil)
            await reload()
            await model.didWrite()
            model.showToast("Reading removed") {
                do {
                    _ = try await client.logWeight(date: p.date, kg: kg)
                    await reload()
                    await model.didWrite()
                } catch {
                    model.showError(error, doing: "restore the reading")
                }
            }
        } catch {
            model.showError(error, doing: "remove the reading")
        }
    }
}

// MARK: - Summary card (Athlete, Trends)

/// "Weight" with the trend, its 7-day change and a small chart of the last 90 days; opens the Weight screen.
@MainActor
struct WeightCard: View {
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var remote = Remote<WeightSummary>()

    var body: some View {
        let c = Theme.colors(accent)
        ScreenSection("Weight", actionTitle: "Open", action: { model.push(.weight) }) {
            Button {
                model.push(.weight)
            } label: {
                Group {
                    if let s = remote.value {
                        VStack(alignment: .leading, spacing: Theme.Space.s) {
                            Text(WeightText.headline(s, units: model.units) ?? "No readings yet. Log one to start your trend.")
                                .font(Theme.Typography.bodySmall)
                                .foregroundStyle(c.fg2)
                            if s.latest != nil {
                                WeightTrendSection(summary: s, range: .ninetyDays, title: nil, height: 120, interactive: false)
                            }
                            if let g = s.goal {
                                Text("\(WeightText.status(g.status))\(Format.dot)\(Int(g.progressPct.rounded()))% of the way to \(WeightUnits(model.units).text(g.targetKg))")
                                    .font(Theme.Typography.caption)
                                    .foregroundStyle(c.fg3)
                            }
                        }
                    } else if remote.failedEmpty {
                        Text("Couldn\u{2019}t load your weight.")
                            .font(Theme.Typography.bodySmall)
                            .foregroundStyle(c.fg3)
                    } else {
                        LoadingBlock()
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("weight-card-open")
        }
        .task(id: model.dataVersion) {
            guard let client = model.client else { return }
            let from = WeightRange.ninetyDays.from(today: model.today)
            await remote.load(cached: { client.cached(Endpoints.weight(from: from, to: nil)) },
                              fetch: { try await client.weight(from: from, to: nil) })
        }
    }
}
