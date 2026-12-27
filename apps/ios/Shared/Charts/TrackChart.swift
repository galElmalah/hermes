import SwiftUI
import Charts
import CadenceKit

/// Data colour per stream metric (DESIGN_V2 §8): power blue, heart rate red, pace/speed aqua,
/// cadence violet, elevation neutral.
enum StreamColor {
    static func color(_ metric: StreamMetric, accent: Accent) -> Color {
        switch metric {
        case .power: return DataColor.zone(2)
        case .heartRate: return DataColor.zone(5)
        case .pace, .speed: return DataColor.zone(3)
        case .cadence: return DataColor.zone(6)
        case .elevation, .wbal: return Theme.colors(accent).fg3
        }
    }
}

/// Overlays drawn with a track: lap boundaries, the selected span, planned target bands and zone
/// shading — all precomputed in CadenceKit (`ChartOverlays.swift`).
struct TrackOverlays {
    var lapBoundaries: [Double] = []
    /// the selection (a lap, a peak, a step, a typed or dragged range): a wash over its span
    var highlight: ChartSpan? = nil
    var bands: [TargetBand] = []
    var zones: [ZoneShadePoint] = []
}

/// One activity stream as a line (Swift Charts), with an optional faint elevation area behind it
/// and a shared scrubbing selection: the rule + in-chart label follow the finger on the touched
/// chart and are mirrored on its siblings (`chartScrub`, Shared/Charts/ChartScrub.swift).
/// Laps, the selected span, plan bands and zones come in `overlays`. Fixed height.
@MainActor
struct TrackChart: View {
    let model: StreamChartModel
    let track: StreamTrack
    var height: CGFloat = 120
    var showsXAxis: Bool = true
    var showsElevation: Bool = false
    var overlays = TrackOverlays()
    /// fixed y label column so stacked charts line up with the lap strip
    var yLabelWidth: CGFloat? = nil
    @Binding var selection: Double?
    /// hold, then drag: selects a range of the x axis (seconds)
    var onRange: ((ChartRangeDrag<Double>) -> Void)? = nil
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        let color = StreamColor.color(track.metric, accent: accent)
        let label = selection.flatMap { model.scrubLabel(track.metric, at: $0) }
        let backdrop = showsElevation ? model.elevationBackdrop(in: track.yDomain) : (base: track.yDomain.lowerBound, points: [StreamPoint]())
        let floor = track.yDomain.lowerBound
        Chart {
            ForEach(backdrop.points, id: \.x) { p in
                AreaMark(x: .value("Time", p.x),
                         yStart: .value("Base", backdrop.base),
                         yEnd: .value("Elevation", p.y))
                    .foregroundStyle(c.fg4.opacity(0.18))
                    .interpolationMethod(.monotone)
            }
            ForEach(Array(overlays.zones.enumerated()), id: \.offset) { _, z in
                AreaMark(x: .value("Time", z.x),
                         yStart: .value("Floor", floor),
                         yEnd: .value("Zone", z.y),
                         series: .value("Zone run", "z\(z.series)"))
                    .foregroundStyle(DataColor.zone(z.zone).opacity(0.26))
            }
            if let h = overlays.highlight {
                RectangleMark(xStart: .value("From", h.startSec), xEnd: .value("To", h.endSec))
                    .foregroundStyle(c.accentColor.opacity(0.13))
            }
            ForEach(overlays.bands) { b in
                AreaMark(x: .value("Time", b.startSec), yStart: .value("Low", b.lowStart), yEnd: .value("High", b.highStart),
                         series: .value("Band", "b\(b.id)"))
                    .foregroundStyle(c.fg1.opacity(0.09))
                AreaMark(x: .value("Time", b.endSec), yStart: .value("Low", b.lowEnd), yEnd: .value("High", b.highEnd),
                         series: .value("Band", "b\(b.id)"))
                    .foregroundStyle(c.fg1.opacity(0.09))
            }
            ForEach(overlays.lapBoundaries, id: \.self) { x in
                RuleMark(x: .value("Lap", x))
                    .foregroundStyle(c.line3)
                    .lineStyle(StrokeStyle(lineWidth: 0.6, dash: [2, 3]))
            }
            ForEach(track.points, id: \.x) { p in
                LineMark(x: .value("Time", p.x),
                         y: .value(track.label, p.y),
                         series: .value("Segment", "s\(p.segment)"))
                    .foregroundStyle(color)
                    .lineStyle(StrokeStyle(lineWidth: track.isPrimary ? 1.8 : 1.3, lineCap: .round, lineJoin: .round))
                    .interpolationMethod(.monotone)
            }
            ForEach(overlays.bands) { b in
                LineMark(x: .value("Time", b.startSec), y: .value("High", b.highStart), series: .value("Band", "h\(b.id)"))
                    .foregroundStyle(c.fg2)
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
                LineMark(x: .value("Time", b.endSec), y: .value("High", b.highEnd), series: .value("Band", "h\(b.id)"))
                    .foregroundStyle(c.fg2)
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
                LineMark(x: .value("Time", b.startSec), y: .value("Low", b.lowStart), series: .value("Band", "l\(b.id)"))
                    .foregroundStyle(c.fg2)
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
                LineMark(x: .value("Time", b.endSec), y: .value("Low", b.lowEnd), series: .value("Band", "l\(b.id)"))
                    .foregroundStyle(c.fg2)
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
            }
            if let x = label?.x ?? selection {
                RuleMark(x: .value("Selected", x))
                    .foregroundStyle(c.fg2)
                    .lineStyle(StrokeStyle(lineWidth: 1))
            }
            if let label, let y = label.plotY {
                PointMark(x: .value("Selected", label.x), y: .value(track.label, y))
                    .symbolSize(36)
                    .foregroundStyle(color)
            }
        }
        .chartXScale(domain: model.xDomain)
        .chartYScale(domain: track.yDomain)
        .chartLegend(.hidden)
        .chartPlotStyle { $0.clipped() }
        .hermesAxes(xTicks: model.xTicks, yTicks: track.yTicks, showsX: showsXAxis, yLabelWidth: yLabelWidth, accent: accent)
        .chartScrub(selection: $selection, anchor: label?.x, label: label, onRange: onRange)
        .frame(height: height)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(model.accessibilitySummary(track)))
        .accessibilityValue(Text(label?.accessibilityText ?? ""))
        .accessibilityIdentifier("chart-\(track.metric.rawValue)")
    }
}
