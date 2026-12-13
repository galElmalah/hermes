import SwiftUI
import Charts
import CadenceKit

/// This week vs last week in detail (from the Today bar): the headline figures, a cumulative
/// line (this week in the accent, last week neutral and dashed — Strava-style), daily bars, the
/// week-page comparison rows (vs this time last week), per-sport rows and what is still planned.
/// Paints the value it was opened with, then refreshes from `GET /api/weeks/progress`.
@MainActor
struct ThisWeekSheet: View {
    let initial: WeekProgress
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dismiss) private var dismiss
    @State private var remote = Remote<WeekProgress>()

    var body: some View {
        let c = Theme.colors(accent)
        let p = (remote.value ?? initial).resolved(today: model.today) ?? initial
        let d = WeekProgressDetail(p, units: model.units, today: model.today)
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Space.l) {
                    ThisWeekHeadline(summary: d.summary)
                    if remote.isOffline {
                        OfflineNotice(storedAt: remote.storedAt)
                    }
                    ThisWeekCumulativeChart(detail: d)
                    ThisWeekDailyChart(detail: d)
                    if let comparison = d.comparison {
                        WeekComparisonView(comparison: comparison)
                            .hermesCard()
                    }
                    if !d.sports.isEmpty {
                        ScreenSection("By sport") {
                            VStack(spacing: 0) {
                                ForEach(d.sports) { row in
                                    ThisWeekSportRow(row: row)
                                    if row.id != d.sports.last?.id {
                                        Divider().overlay(c.line1)
                                    }
                                }
                            }
                            .hermesCard(padding: Theme.Space.m)
                        }
                    }
                    VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                        if let remaining = d.remainingText {
                            Label(remaining, systemImage: "calendar")
                                .font(Theme.Typography.bodySmall)
                                .foregroundStyle(c.fg2)
                        }
                        Text(d.asOfText)
                            .font(Theme.Typography.caption)
                            .foregroundStyle(c.fg3)
                    }
                }
                .padding(.horizontal, Theme.Space.gutter)
                .padding(.top, Theme.Space.xs)
                .padding(.bottom, Theme.Space.xl)
            }
            .screenBackground()
            .navigationTitle(d.summary.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 0) {
                        Text(d.summary.title).font(.headline)
                        Text(d.summary.rangeText)
                            .font(Theme.Typography.caption)
                            .foregroundStyle(c.fg3)
                    }
                    .accessibilityElement(children: .combine)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .task { await load() }
    }

    private func load() async {
        guard let client = model.client else { return }
        await remote.load(cached: { client.cached(Endpoints.weekProgress()) }, fetch: { try await client.weekProgress() })
    }
}

/// The lead figure with its change, then time and sessions; stacks at large text sizes.
@MainActor
private struct ThisWeekHeadline: View {
    let summary: WeekProgressSummary
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        VStack(alignment: .leading, spacing: Theme.Space.xs) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: Theme.Space.l) {
                    figures(c)
                }
                VStack(alignment: .leading, spacing: Theme.Space.s) {
                    figures(c)
                }
            }
            Text(summary.comparisonText)
                .font(Theme.Typography.caption)
                .foregroundStyle(c.fg3)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(summary.accessibilityLabel)
    }

    @ViewBuilder
    private func figures(_ c: ThemeColors) -> some View {
        if let d = summary.distance {
            stat("Distance", d.value, d.unit, delta: summary.distanceDelta, text: nil, c)
        }
        stat("Time", summary.timeText, nil, delta: summary.timeDelta, text: nil, c)
        if let n = summary.sessions {
            stat("Sessions", "\(n)", nil, delta: nil, text: summary.sessionsDelta?.text, c)
        }
    }

    private func stat(_ label: String, _ value: String, _ unit: String?, delta: WeekDelta?, text: String?, _ c: ThemeColors) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(Theme.Typography.label)
                .foregroundStyle(c.fg3)
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(value)
                    .font(Theme.Typography.statLarge)
                    .foregroundStyle(c.fg1)
                if let unit {
                    Text(unit)
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg3)
                }
            }
            .lineLimit(1)
            if let delta {
                DeltaBadge(delta: delta, font: Theme.Typography.bodySmall)
            } else if let text {
                Text(text)
                    .font(Theme.Typography.bodySmall.weight(.semibold).monospacedDigit())
                    .foregroundStyle(c.fg2)
            }
        }
        .fixedSize()
    }
}

/// Cumulative distance (or time): this week to today vs all of last week.
@MainActor
private struct ThisWeekCumulativeChart: View {
    let detail: WeekProgressDetail
    @Environment(\.hermesAccent) private var accent
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown = false

    var body: some View {
        let c = Theme.colors(accent)
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            HStack(alignment: .firstTextBaseline) {
                Text("\(detail.chartTitle) so far")
                    .font(Theme.Typography.title3)
                    .foregroundStyle(c.fg1)
                Spacer(minLength: Theme.Space.xs)
                Text(detail.chartUnit)
                    .font(Theme.Typography.caption)
                    .foregroundStyle(c.fg3)
            }
            Chart {
                ForEach(detail.previous) { pt in
                    LineMark(x: .value("Day", pt.x), y: .value("Last week", pt.value), series: .value("Week", "Last week"))
                        .foregroundStyle(c.fg3)
                        .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, dash: [4, 4]))
                        .interpolationMethod(.monotone)
                }
                ForEach(detail.current) { pt in
                    AreaMark(x: .value("Day", pt.x), y: .value("This week", shown ? pt.value : 0), series: .value("Week", "This week"))
                        .foregroundStyle(c.accentColor.opacity(0.12))
                        .interpolationMethod(.monotone)
                    LineMark(x: .value("Day", pt.x), y: .value("This week", shown ? pt.value : 0), series: .value("Week", "This week"))
                        .foregroundStyle(c.accentColor)
                        .lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
                        .interpolationMethod(.monotone)
                }
                if let last = detail.current.last {
                    PointMark(x: .value("Day", last.x), y: .value("This week", shown ? last.value : 0))
                        .foregroundStyle(c.accentColor)
                        .symbolSize(40)
                }
            }
            .chartXScale(domain: 0...7)
            .chartYScale(domain: detail.chartDomain)
            .chartXAxis {
                AxisMarks(values: (0..<7).map { Double($0) + 0.5 }) { value in
                    AxisValueLabel(centered: false) {
                        if let v = value.as(Double.self) {
                            let i = Int(v)
                            Text(i < detail.dayInitials.count ? detail.dayInitials[i] : "")
                                .font(Theme.Typography.caption)
                                .foregroundStyle(c.fg3)
                        }
                    }
                }
            }
            .chartYAxis {
                AxisMarks(position: .leading, values: detail.chartTicks.map(\.value)) { value in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5))
                        .foregroundStyle(c.line2)
                    AxisValueLabel {
                        if let v = value.as(Double.self) {
                            Text(detail.chartTicks.first { abs($0.value - v) < 1e-9 }?.label ?? "")
                                .font(Theme.Typography.caption)
                                .foregroundStyle(c.fg3)
                        }
                    }
                }
            }
            .frame(height: 180)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(detail.chartAccessibilityLabel)
            HStack(spacing: Theme.Space.m) {
                ChartKey(color: c.accentColor, label: "This week")
                ChartKey(color: c.fg3, label: "Last week", dashed: true)
            }
            .accessibilityHidden(true)
            Text(detail.chartCaption)
                .font(Theme.Typography.caption)
                .foregroundStyle(c.fg3)
                .fixedSize(horizontal: false, vertical: true)
        }
        .hermesCard()
        .onAppear {
            if reduceMotion { shown = true } else { withAnimation(Theme.Motion.gentle) { shown = true } }
        }
    }
}

/// Day by day: this week (today in the accent) next to last week's same day (neutral).
@MainActor
private struct ThisWeekDailyChart: View {
    let detail: WeekProgressDetail
    @Environment(\.hermesAccent) private var accent

    private struct Bar: Identifiable {
        var id: String { "\(week)-\(day)" }
        var day: Int
        var week: String
        var value: Double
        var isToday: Bool
    }

    var body: some View {
        let c = Theme.colors(accent)
        let todayIndex = detail.summary.bars.firstIndex { $0.isToday }
        let bars = detail.dailyPrevious.enumerated().map { Bar(day: $0.offset, week: "Last week", value: $0.element, isToday: false) }
            + detail.dailyCurrent.enumerated().map { Bar(day: $0.offset, week: "This week", value: $0.element, isToday: $0.offset == todayIndex) }
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            Text("Day by day")
                .font(Theme.Typography.title3)
                .foregroundStyle(c.fg1)
            Chart(bars) { b in
                BarMark(x: .value("Day", String(b.day)), y: .value(detail.chartTitle, b.value), width: .ratio(0.8))
                    .position(by: .value("Week", b.week), axis: .horizontal)
                    .foregroundStyle(b.week == "Last week" ? c.fg4.opacity(0.5) : (b.isToday ? c.accentColor : c.fg2))
                    .clipShape(RoundedRectangle(cornerRadius: 2, style: .continuous))
            }
            .chartYScale(domain: detail.dailyDomain)
            .chartXAxis {
                // categorical x: day index as a string (initials repeat: T, S)
                AxisMarks(values: (0..<7).map(String.init)) { value in
                    AxisValueLabel {
                        if let i = value.as(String.self).flatMap(Int.init), i < detail.dayInitials.count {
                            Text(detail.dayInitials[i])
                                .font(Theme.Typography.caption.weight(i == todayIndex ? .bold : .regular))
                                .foregroundStyle(i == todayIndex ? c.accentInk : c.fg3)
                        }
                    }
                }
            }
            .chartYAxis {
                AxisMarks(position: .leading, values: detail.dailyTicks.map(\.value)) { value in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5))
                        .foregroundStyle(c.line2)
                    AxisValueLabel {
                        if let v = value.as(Double.self) {
                            Text(detail.dailyTicks.first { abs($0.value - v) < 1e-9 }?.label ?? "")
                                .font(Theme.Typography.caption)
                                .foregroundStyle(c.fg3)
                        }
                    }
                }
            }
            .frame(height: 140)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Day by day this week: " + detail.summary.bars.map(\.accessibilityLabel).joined(separator: "; "))
            HStack(spacing: Theme.Space.m) {
                ChartKey(color: c.fg2, label: "This week")
                ChartKey(color: c.fg4.opacity(0.5), label: "Last week")
            }
            .accessibilityHidden(true)
        }
        .hermesCard()
    }
}

@MainActor
private struct ThisWeekSportRow: View {
    let row: WeekProgressDetail.SportRow
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        HStack(spacing: Theme.Space.s) {
            SportMark(sport: row.sport)
            VStack(alignment: .leading, spacing: 1) {
                Text(row.label)
                    .font(Theme.Typography.bodySmall.weight(.medium))
                    .foregroundStyle(c.fg1)
                Text(row.detailText)
                    .font(Theme.Typography.caption.monospacedDigit())
                    .foregroundStyle(c.fg3)
            }
            Spacer(minLength: Theme.Space.xs)
            VStack(alignment: .trailing, spacing: 2) {
                Text(row.valueText)
                    .font(Theme.Typography.statSmall)
                    .foregroundStyle(c.fg1)
                DeltaBadge(delta: row.delta)
            }
        }
        .padding(.vertical, Theme.Space.xs)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(row.accessibilityLabel)
    }
}

