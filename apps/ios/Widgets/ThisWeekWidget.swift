import SwiftUI
import WidgetKit
import CadenceKit

/// This week (Strava-style), next to the plan-based Week widget: done distance and time against
/// the same point last week ("▼ 7%"), with the seven day bars (last week's day as a faint bar
/// behind). Small = lead figure + change, time + change, bars; medium = + sessions, the comparison
/// line and wider bars; Lock Screen rectangular = three lines of text.
/// Reads `weekProgress` from the snapshot (rolled over when the snapshot outlived its week); on an
/// older server it shows the week's done time without a comparison.
/// A separate kind so Week widgets already on Home Screens keep their configuration.
struct ThisWeekWidget: Widget {
    static let kind = "HermesThisWeek"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: Self.kind, provider: HermesProvider(.week)) { entry in
            ThisWeekWidgetView(entry: entry)
        }
        .configurationDisplayName("This week")
        .description("Distance and time so far, against this time last week.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
    }
}

struct ThisWeekWidgetView: View {
    let entry: HermesEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        if let s = entry.snapshot {
            let m = WidgetModels.thisWeek(s, now: entry.date)
            content(m)
                .hermesWidgetChrome(entry, link: .week(Day(entry.date).isoWeek(s.weekStart?.resolved ?? .monday)))
        } else {
            WidgetMessageView(content: entry.content)
                .hermesWidgetChrome(entry, link: .week(Day(entry.date).isoWeek))
        }
    }

    @ViewBuilder
    private func content(_ m: WeekProgressSummary) -> some View {
        switch family {
        case .accessoryRectangular:
            ThisWeekRectangularView(summary: m)
        case .systemMedium:
            ThisWeekMediumView(summary: m)
        default:
            ThisWeekSmallView(summary: m)
        }
    }
}

/// "129 km  ▼ 7%" — the lead figure (distance, else time) with its change.
private struct ThisWeekLead: View {
    let summary: WeekProgressSummary
    var font: Font = Theme.Typography.statLarge
    @Environment(\.hermesAccent) private var accent
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        let c = Theme.colors(accent)
        let r = RenderingInfo(mode: mode)
        HStack(alignment: .firstTextBaseline, spacing: 3) {
            Text(summary.distance?.value ?? summary.timeText)
                .font(font)
                .foregroundStyle(r.text(c.fg1))
            if let unit = summary.distance?.unit {
                Text(unit)
                    .font(Theme.Typography.bodySmall)
                    .foregroundStyle(r.text(c.fg3, fallback: .secondary))
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.6)
    }
}

/// "7h 48m ▲ 5%" (secondary figure line).
private struct ThisWeekFigure: View {
    let value: String
    let delta: WeekDelta?
    @Environment(\.hermesAccent) private var accent
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        let c = Theme.colors(accent)
        let r = RenderingInfo(mode: mode)
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(value)
                .font(Theme.Typography.numeric.weight(.semibold))
                .foregroundStyle(r.text(c.fg1))
            if let delta, delta.direction != nil {
                DeltaBadge(delta: delta, fullColor: r.isFullColor, filled: false)
                    .widgetAccentable()
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.7)
    }
}

private struct ThisWeekTitle: View {
    let summary: WeekProgressSummary
    @Environment(\.hermesAccent) private var accent
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        let c = Theme.colors(accent)
        let r = RenderingInfo(mode: mode)
        Text(summary.title)
            .font(Theme.Typography.label)
            .foregroundStyle(r.text(c.fg2, fallback: .secondary))
            .lineLimit(1)
    }
}

private struct ThisWeekSmallView: View {
    let summary: WeekProgressSummary
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        let full = RenderingInfo(mode: mode).isFullColor
        VStack(alignment: .leading, spacing: Theme.Space.xxs) {
            ThisWeekTitle(summary: summary)
            ThisWeekLead(summary: summary)
            if summary.hasComparison {
                DeltaBadge(delta: summary.leadDelta, fullColor: full)
                    .widgetAccentable()
            }
            if summary.distance != nil {
                ThisWeekFigure(value: summary.timeText, delta: summary.timeDelta)
            }
            Spacer(minLength: Theme.Space.xxs)
            WeekProgressBarsView(bars: summary.bars, showsPrevious: summary.hasComparison, showsInitials: false, fullColor: full, barWidth: 6)
                .frame(height: 22)
                .widgetAccentable()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(summary.accessibilityLabel)
    }
}

private struct ThisWeekMediumView: View {
    let summary: WeekProgressSummary
    @Environment(\.hermesAccent) private var accent
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        let c = Theme.colors(accent)
        let r = RenderingInfo(mode: mode)
        HStack(alignment: .top, spacing: Theme.Space.m) {
            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                ThisWeekTitle(summary: summary)
                HStack(alignment: .firstTextBaseline, spacing: Theme.Space.xs) {
                    ThisWeekLead(summary: summary)
                    if summary.hasComparison {
                        DeltaBadge(delta: summary.leadDelta, fullColor: r.isFullColor)
                            .widgetAccentable()
                    }
                }
                if summary.distance != nil {
                    ThisWeekFigure(value: summary.timeText, delta: summary.timeDelta)
                }
                if let sessions = summary.sessionsText {
                    ThisWeekFigure(value: sessions, delta: nil)
                }
                Spacer(minLength: 0)
                Text(summary.comparisonText)
                    .font(.caption2)
                    .foregroundStyle(r.text(c.fg3, fallback: .secondary))
                    .lineLimit(2)
                    .minimumScaleFactor(0.8)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .layoutPriority(1)
            WeekProgressBarsView(bars: summary.bars, showsPrevious: summary.hasComparison, fullColor: r.isFullColor, barWidth: 7)
                .frame(maxWidth: 132)
                .widgetAccentable()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(summary.accessibilityLabel)
    }
}

/// Lock Screen: "This week" / "129 km ▼ 7%" / "7h 48m ▲ 5%" (always vibrant: shape + text only).
private struct ThisWeekRectangularView: View {
    let summary: WeekProgressSummary

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(summary.title)
                .font(.headline)
                .widgetAccentable()
            line(summary.leadText, summary.hasComparison ? summary.leadDelta : nil)
            if summary.distance != nil {
                line(summary.timeText, summary.timeDelta)
            } else if let sessions = summary.sessionsText {
                line(sessions, nil)
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(summary.accessibilityLabel)
    }

    private func line(_ value: String, _ delta: WeekDelta?) -> some View {
        HStack(spacing: 4) {
            Text(value).font(.body.weight(.semibold)).monospacedDigit()
            if let delta, delta.direction != nil {
                Text(delta.text).font(.body).monospacedDigit().foregroundStyle(.secondary)
            }
        }
    }
}

#Preview("This week small", as: .systemSmall) {
    ThisWeekWidget()
} timeline: {
    HermesEntry.preview()
}

#Preview("This week medium", as: .systemMedium) {
    ThisWeekWidget()
} timeline: {
    HermesEntry.preview()
}

#Preview("This week rectangular", as: .accessoryRectangular) {
    ThisWeekWidget()
} timeline: {
    HermesEntry.preview()
}
