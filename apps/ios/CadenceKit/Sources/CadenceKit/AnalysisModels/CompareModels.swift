import Foundation

// Compare two activities (web: apps/web/src/features/activities/ComparePage.tsx) and the
// "Compared with last time" section of the activity page (web: Context.tsx `PreviousSection`).
// Pure: the Compare screen and the section only lay out what these produce.
//
// One delta direction everywhere: a delta always reads "the other session against the reference"
// (the table: the second column against the first; vs last time: this session against the
// previous one). Pace deltas are computed on the pace shown (seconds per unit), so a faster
// session reads as a negative delta, and lower pace is the improvement.

// MARK: - Delta

public enum DeltaDirection: String, Hashable, Sendable {
    case up, down, flat
}

/// Which way is an improvement for a metric (nil when neither is).
public enum BetterDirection: String, Hashable, Sendable {
    case higher, lower
}

/// "+8%", "−3%", "±0%" plus its direction and whether it is an improvement.
public struct DeltaModel: Hashable, Sendable {
    /// value / reference − 1
    public var fraction: Double
    public var text: String
    public var direction: DeltaDirection
    /// true = better, false = worse, nil = no better direction or no change
    public var isImprovement: Bool?

    /// Changes under 1 % read as "±0%" (flat), as on the web.
    public static let flatThreshold = 0.01

    /// nil when either value is missing or not finite, or the reference is zero.
    public init?(value: Double?, reference: Double?, better: BetterDirection? = nil) {
        guard let value, let reference, value.isFinite, reference.isFinite, reference != 0 else { return nil }
        let d = value / reference - 1
        fraction = d
        if abs(d) < DeltaModel.flatThreshold {
            direction = .flat
            text = "\u{00B1}0%"
            isImprovement = nil
        } else {
            direction = d > 0 ? .up : .down
            text = (d > 0 ? "+" : Format.minus) + "\(Int((abs(d) * 100).rounded()))%"
            switch better {
            case .higher?: isImprovement = d > 0
            case .lower?: isImprovement = d < 0
            case nil: isImprovement = nil
            }
        }
    }

    /// "up 8 percent", "down 3 percent", "no change"
    public var accessibilityText: String {
        switch direction {
        case .flat: return "no change"
        case .up, .down:
            let pct = Int((abs(fraction) * 100).rounded())
            var s = "\(direction == .up ? "up" : "down") \(pct) percent"
            if let better = isImprovement { s += better ? ", better" : ", worse" }
            return s
        }
    }
}

// MARK: - Figures (shared by the table and vs last time)

/// One comparable summary figure of an activity.
struct CompareFigure {
    var id: String
    var label: String
    /// raw value in the unit the delta is computed in (pace: seconds per unit)
    var get: (Activity) -> Double?
    /// value text without unit
    var format: (Double) -> String
    var unit: String
    var better: BetterDirection?

    /// Pace in seconds per display unit (lower is faster); nil when not moving.
    static func paceSeconds(_ mps: Double?, sport: Sport, units: UnitSystem) -> Double? {
        guard let mps, mps.isFinite, mps > 0 else { return nil }
        return Format.paceBasis(sport: sport, units: units).metres / mps
    }

    static func positive(_ v: Double?) -> Double? {
        guard let v, v.isFinite else { return nil }
        return v
    }

    static func duration() -> CompareFigure {
        CompareFigure(id: "duration", label: "Duration", get: { $0.displayDurationSec > 0 ? $0.displayDurationSec : nil },
                      format: { Format.duration($0, style: .hms) }, unit: "", better: nil)
    }

    static func load() -> CompareFigure {
        CompareFigure(id: "load", label: "Load", get: { positive($0.load) }, format: { Format.load($0) }, unit: "", better: nil)
    }

    static func pace(sport: Sport, units: UnitSystem) -> CompareFigure {
        CompareFigure(id: "pace", label: sport == .row ? "Split" : "Pace",
                      get: { paceSeconds($0.avgSpeedMps, sport: sport, units: units) },
                      format: { StreamChartModel.format(.pace, $0, sport: sport) },
                      unit: Format.paceBasis(sport: sport, units: units).label, better: .lower)
    }

    static func avgPower() -> CompareFigure {
        CompareFigure(id: "avgPower", label: "Avg power", get: { a in a.avgPower.flatMap { $0 > 0 ? $0 : nil } },
                      format: { Format.number($0) }, unit: "W", better: .higher)
    }

    static func avgHr() -> CompareFigure {
        CompareFigure(id: "avgHr", label: "Avg HR", get: { a in a.avgHr.flatMap { $0 > 0 ? $0 : nil } },
                      format: { Format.number($0) }, unit: "bpm", better: nil)
    }

    static func efficiency(sport: Sport) -> CompareFigure {
        CompareFigure(id: "efficiency", label: "Efficiency", get: { a in a.efficiency.flatMap { $0 > 0 ? $0 : nil } },
                      format: { Format.number($0, decimals: sport == .bike || sport == .row ? 2 : 3) }, unit: "", better: .higher)
    }
}

// MARK: - Side-by-side table

public struct CompareColumn: Hashable, Sendable, Identifiable {
    /// the activity id
    public var id: String
    /// 0 = the reference (first) activity
    public var index: Int
    public var title: String
    /// "Sat 21 Nov" (+ year when not the reference's year)
    public var dateText: String
    /// "Sat 21" — legends and chart readouts
    public var shortDate: String
    public var sport: Sport
}

public struct CompareCell: Hashable, Sendable {
    /// "1:05:20", "4:52", "—"
    public var value: String
    public var unit: String
    /// set on every column but the first, when both values exist
    public var delta: DeltaModel?

    public var hasValue: Bool { value != Format.placeholder }
}

public struct CompareRow: Hashable, Sendable, Identifiable {
    public var id: String
    public var label: String
    public var cells: [CompareCell]

    public var accessibilityText: String {
        var parts = [label]
        for (i, c) in cells.enumerated() {
            var s = c.hasValue ? c.value + (c.unit.isEmpty ? "" : " " + c.unit) : "no value"
            if i > 0, let d = c.delta { s += ", " + d.accessibilityText }
            parts.append(s)
        }
        return parts.joined(separator: "; ")
    }
}

/// The phone-friendly figures table: metric | first | second (delta under the value).
public struct CompareTableModel: Hashable, Sendable {
    public var columns: [CompareColumn]
    public var rows: [CompareRow]
    public var footnote: String

    /// - Parameter activities: the reference first, then the activity compared with it.
    public init(activities: [Activity], units: UnitSystem) {
        let base = activities.first
        let sport = base?.sport ?? .other
        let year = base.flatMap { Day($0.localDate)?.year }
        columns = activities.enumerated().map { i, a in
            let y = Day(a.localDate)?.year
            return CompareColumn(id: a.id, index: i, title: a.title.isEmpty ? a.sport.label : a.title,
                                 dateText: Format.dateMedium(a.localDate, withYear: y != nil && y != year),
                                 shortDate: Format.dayShort(a.localDate), sport: a.sport)
        }
        footnote = "Deltas are against the first activity."
        let figures = CompareTableModel.figures(sport: sport, units: units)
        var rows: [CompareRow] = []
        for f in figures {
            let values = activities.map { f.get($0) }
            guard values.contains(where: { $0 != nil }) else { continue }
            let reference = values.first ?? nil
            let cells = values.enumerated().map { i, v -> CompareCell in
                CompareCell(value: v.map(f.format) ?? Format.placeholder, unit: v == nil ? "" : f.unit,
                            delta: i == 0 ? nil : DeltaModel(value: v, reference: reference, better: f.better))
            }
            rows.append(CompareRow(id: f.id, label: f.label, cells: cells))
        }
        self.rows = rows
    }

    static func figures(sport: Sport, units: UnitSystem) -> [CompareFigure] {
        let dist = Format.distanceUnit(sport: sport, units: units)
        let metreUnit = dist.unit == "m" || dist.unit == "yd"
        var out: [CompareFigure] = [
            .duration(),
            CompareFigure(id: "distance", label: "Distance", get: { a in a.distanceM.flatMap { $0 > 0 ? $0 : nil } },
                          format: { Format.number($0 / dist.metresPer, decimals: metreUnit ? 0 : 2) }, unit: dist.unit, better: nil),
            .load(),
            CompareFigure(id: "intensity", label: "Intensity", get: { a in a.intensityFactor.flatMap { $0 > 0 ? $0 : nil } },
                          format: { Format.number($0, decimals: 2) }, unit: "", better: nil),
            CompareFigure(id: "weightedPower", label: "Weighted power", get: { a in a.weightedPower.flatMap { $0 > 0 ? $0 : nil } },
                          format: { Format.number($0) }, unit: "W", better: .higher),
            .avgPower(),
        ]
        if Format.usesPace(sport) {
            out.append(.pace(sport: sport, units: units))
        } else {
            let k = units == .imperial ? 3600 / Format.metresPerMile : 3.6
            out.append(CompareFigure(id: "speed", label: "Speed", get: { a in a.avgSpeedMps.flatMap { $0 > 0 ? $0 * k : nil } },
                                     format: { Format.number($0, decimals: 1) }, unit: units == .imperial ? "mph" : "km/h", better: .higher))
        }
        out += [
            .avgHr(),
            .efficiency(sport: sport),
            CompareFigure(id: "decoupling", label: "Decoupling", get: { CompareFigure.positive($0.decouplingPct) },
                          format: { Format.number($0, decimals: 1) }, unit: "%", better: .lower),
            CompareFigure(id: "elevation", label: "Elevation",
                          get: { a in a.elevationGainM.flatMap { $0 > 0 ? (units == .imperial ? $0 / Format.metresPerFoot : $0) : nil } },
                          format: { Format.number($0) }, unit: units == .imperial ? "ft" : "m", better: nil),
        ]
        return out
    }
}

// MARK: - Compared with last time

public struct VsLastTimeItem: Hashable, Sendable, Identifiable {
    public var id: String
    public var label: String
    public var currentText: String
    public var previousText: String
    public var unit: String
    /// bar lengths, relative to the larger of the two (0…1)
    public var currentFraction: Double
    public var previousFraction: Double
    public var delta: DeltaModel

    public var accessibilityText: String {
        let u = unit.isEmpty ? "" : " " + unit
        return "\(label): \(currentText)\(u) this session, \(previousText)\(u) last time, \(delta.accessibilityText)"
    }
}

/// "Compared with last time": this session against the most alike earlier one
/// (`ActivityDetail.previousSimilar`, chosen by the server).
public struct VsLastTimeModel: Hashable, Sendable {
    public var title: String
    /// "Tempo intervals · Sat 14 Nov"
    public var subtitle: String
    public var currentLabel: String
    /// "Sat 14"
    public var previousLabel: String
    public var currentId: String
    public var previousId: String
    public var items: [VsLastTimeItem]
    /// one line while collapsed: "Pace −3% · Avg HR ±0%"
    public var summary: String?

    public init?(detail d: ActivityDetail, units: UnitSystem) {
        guard let p = d.previousSimilar else { return nil }
        let a = d.activity
        title = "Compared with last time"
        let prevTitle = p.title.isEmpty ? p.sport.label : p.title
        let sameYear = Day(p.localDate)?.year == Day(a.localDate)?.year
        subtitle = prevTitle + Format.dot + Format.dateMedium(p.localDate, withYear: !sameYear)
        currentLabel = "This session"
        previousLabel = Format.dayShort(p.localDate)
        currentId = a.id
        previousId = p.id
        let sport = a.sport
        var figures: [CompareFigure] = [.duration(), .load(), .avgPower()]
        if Format.usesPace(sport) { figures.append(.pace(sport: sport, units: units)) }
        figures += [.avgHr(), .efficiency(sport: sport)]
        items = figures.compactMap { f -> VsLastTimeItem? in
            guard let cur = f.get(a), let prev = f.get(p), let delta = DeltaModel(value: cur, reference: prev, better: f.better) else { return nil }
            let m = max(cur, prev)
            return VsLastTimeItem(id: f.id, label: f.label, currentText: f.format(cur), previousText: f.format(prev), unit: f.unit,
                                  currentFraction: m > 0 ? max(0, cur / m) : 0, previousFraction: m > 0 ? max(0, prev / m) : 0,
                                  delta: delta)
        }
        let headline = items.filter { $0.id != "duration" && $0.id != "load" }.prefix(2)
        let pick = headline.isEmpty ? Array(items.prefix(2)) : Array(headline)
        summary = pick.isEmpty ? nil : pick.map { "\($0.label) \($0.delta.text)" }.joined(separator: Format.dot)
    }
}

// MARK: - Overlay chart

public enum CompareMetric: String, Hashable, Sendable, CaseIterable {
    case power, heartRate, speed

    /// "Power", "Heart rate", "Pace" (pace sports) / "Speed"
    public func label(sport: Sport) -> String {
        switch self {
        case .power: return "Power"
        case .heartRate: return "Heart rate"
        case .speed: return Format.usesPace(sport) ? (sport == .row ? "Split" : "Pace") : "Speed"
        }
    }

    func samples(_ s: ActivityStreams) -> [Double?]? {
        switch self {
        case .power: return s.power
        case .heartRate: return s.hr
        case .speed: return s.speed
        }
    }
}

public enum CompareAxis: String, Hashable, Sendable, CaseIterable {
    case time, distance

    public var label: String { self == .time ? "Time" : "Distance" }
}

/// One activity's line on the overlay. `points` are (x = seconds or metres from the start of the
/// activity, y = plotted value). Pace is plotted as NEGATIVE seconds per unit so faster is higher.
public struct CompareSeries: Hashable, Sendable, Identifiable {
    /// position in the comparison (0 = reference)
    public var id: Int
    public var points: [XYPoint]
    /// "avg 4:52", "avg 168" (no unit; the chart names it)
    public var averageText: String?
    /// last x of the line (seconds or metres)
    public var xEnd: Double

    public var isEmpty: Bool { points.isEmpty }
}

/// Overlaid traces of one metric for two (or three) activities, aligned from the start of each
/// activity by elapsed time or by distance, with 30-second smoothing (web parity).
public struct CompareOverlayModel: Hashable, Sendable {
    public var sport: Sport
    public var units: UnitSystem
    /// metrics at least one activity recorded, in picker order
    public var metrics: [CompareMetric]
    public var metric: CompareMetric
    /// `.distance` only when every activity with streams recorded distance
    public var axes: [CompareAxis]
    public var axis: CompareAxis
    public var series: [CompareSeries]
    public var xDomain: ClosedRange<Double>
    public var xTicks: [ChartTick]
    public var yDomain: ClosedRange<Double>
    public var yTicks: [ChartTick]
    /// "W", "bpm", "/km", "km/h", "mph"
    public var unit: String
    public var description: String

    public var isEmpty: Bool { series.allSatisfy(\.isEmpty) }

    /// - Parameters:
    ///   - streams: one per activity (nil = not loaded / no streams), the reference first
    ///   - metric: requested metric; falls back to the first available one
    ///   - axis: requested alignment; falls back to time when distance is missing
    public init(streams: [ActivityStreams?], sport: Sport, units: UnitSystem, metric: CompareMetric? = nil,
                axis: CompareAxis = .time, smoothingSec: Double = 30, maxPoints: Int = 400, maxXTicks: Int = 4) {
        self.sport = sport
        self.units = units
        let loaded = streams.compactMap { $0 }
        let available = CompareMetric.allCases.filter { m in
            loaded.contains { s in m.samples(s)?.contains { ($0 ?? 0) > 0 } ?? false }
        }
        metrics = available
        let chosen = metric.flatMap { available.contains($0) ? $0 : nil } ?? available.first ?? .heartRate
        self.metric = chosen
        let hasDistance = !loaded.isEmpty && loaded.allSatisfy { s in s.distance?.contains { ($0 ?? 0) > 0 } ?? false }
        axes = hasDistance ? [.time, .distance] : [.time]
        let chosenAxis: CompareAxis = axis == .distance && hasDistance ? .distance : .time
        self.axis = chosenAxis
        unit = CompareOverlayModel.unit(chosen, sport: sport, units: units)
        description = "\(smoothingSec > 0 ? "\(Int(smoothingSec))-second smoothing. " : "")Aligned from the start of each activity."

        series = streams.enumerated().map { i, s in
            guard let s else { return CompareSeries(id: i, points: [], averageText: nil, xEnd: 0) }
            return CompareOverlayModel.makeSeries(index: i, streams: s, metric: chosen, axis: chosenAxis, sport: sport, units: units,
                                                  smoothingSec: smoothingSec, maxPoints: maxPoints)
        }

        let xMax = max(1, series.map(\.xEnd).max() ?? 1)
        xDomain = 0...xMax
        xTicks = chosenAxis == .time
            ? CompareOverlayModel.timeTicks(xMax: xMax, maxCount: maxXTicks)
            : CompareOverlayModel.distanceTicks(xMax: xMax, sport: sport, units: units, maxCount: maxXTicks)

        // y domain: robust range over every line (5th–99.5th percentile: the warm-up ramp and
        // stops do not squash the steady part), padded and clamped; power and speed from 0
        let ys = series.flatMap { $0.points.map(\.y) }
        var lo = ChartMath.percentile(ys, 0.05) ?? 0
        var hi = ChartMath.percentile(ys, 0.995) ?? 1
        if hi <= lo { hi = lo + 1 }
        let span = hi - lo
        if chosen == .power || (chosen == .speed && !Format.usesPace(sport)) {
            lo = 0
            hi += span * 0.08
        } else {
            lo -= span * 0.08
            hi += span * 0.06
        }
        let domain = lo...hi
        yDomain = domain
        series = series.map { s in
            var c = s
            c.points = s.points.map { XYPoint(x: $0.x, y: min(domain.upperBound, max(domain.lowerBound, $0.y))) }
            return c
        }
        let m = chosen
        yTicks = ChartMath.niceTicks(lo: lo, hi: hi, maxCount: 3).map { v in
            ChartTick(value: v, label: CompareOverlayModel.format(m, plotted: v, sport: sport))
        }
    }

    // MARK: building

    static func unit(_ m: CompareMetric, sport: Sport, units: UnitSystem) -> String {
        switch m {
        case .power: return "W"
        case .heartRate: return "bpm"
        case .speed: return Format.usesPace(sport) ? Format.paceBasis(sport: sport, units: units).label : (units == .imperial ? "mph" : "km/h")
        }
    }

    /// Display value (plotted unit) of a speed in m/s, or the sample itself for power/HR.
    static func plotted(_ m: CompareMetric, _ v: Double, sport: Sport, units: UnitSystem) -> Double? {
        switch m {
        case .speed:
            if Format.usesPace(sport) {
                // < 0.5 m/s is standing still: no pace (avoids huge spikes)
                guard v > 0.5 else { return nil }
                return -(Format.paceBasis(sport: sport, units: units).metres / v)
            }
            return v * (units == .imperial ? 3600 / Format.metresPerMile : 3.6)
        case .heartRate: return v > 0 ? v : nil
        case .power: return v
        }
    }

    /// Text of a plotted value, without unit ("4:52", "168", "32.4").
    public static func format(_ m: CompareMetric, plotted v: Double, sport: Sport) -> String {
        switch m {
        case .speed:
            if Format.usesPace(sport) { return StreamChartModel.format(.pace, -v, sport: sport) }
            return Format.number(v, decimals: 1)
        case .power, .heartRate: return Format.number(v)
        }
    }

    static func makeSeries(index: Int, streams s: ActivityStreams, metric m: CompareMetric, axis: CompareAxis, sport: Sport,
                           units: UnitSystem, smoothingSec: Double, maxPoints: Int) -> CompareSeries {
        let empty = CompareSeries(id: index, points: [], averageText: nil, xEnd: 0)
        guard let values = m.samples(s), let t0 = s.t.first else { return empty }
        // raw samples in time (seconds from the start), smoothed in the metric's native unit
        var raw: [XYPoint] = []
        var xs: [Double] = []
        let dist = s.distance
        for i in 0..<min(s.t.count, values.count) {
            guard let v = values[i], v.isFinite else { continue }
            if m == .heartRate && v <= 0 { continue }
            if m == .speed && Format.usesPace(sport) && v <= 0.5 { continue }
            let x: Double
            if axis == .distance {
                guard let d = dist, i < d.count, let dm = d[i], dm.isFinite else { continue }
                x = dm
            } else {
                x = s.t[i] - t0
            }
            raw.append(XYPoint(x: s.t[i] - t0, y: v))
            xs.append(x)
        }
        guard raw.count >= 2 else { return empty }
        let smoothed = ChartMath.movingAverage(raw, window: smoothingSec)
        var pts: [XYPoint] = []
        pts.reserveCapacity(smoothed.count)
        var sum = 0.0
        for (k, p) in smoothed.enumerated() {
            guard let y = plotted(m, p.y, sport: sport, units: units) else { continue }
            sum += p.y
            // distance must not run backwards (GPS glitches): keep it monotonic
            let x = axis == .distance ? max(xs[k], pts.last?.x ?? 0) : xs[k]
            pts.append(XYPoint(x: x, y: y))
        }
        guard pts.count >= 2 else { return empty }
        let mean = sum / Double(pts.count)
        let avg = plotted(m, mean, sport: sport, units: units).map { "avg " + format(m, plotted: $0, sport: sport) }
        let reduced = ChartMath.lttb(pts, threshold: maxPoints)
        return CompareSeries(id: index, points: reduced, averageText: avg, xEnd: reduced.last?.x ?? 0)
    }

    /// Ticks on whole minutes (1, 2, 5, 10, 15, 20, 30, 60, 120 min), at most `maxCount`, never 0.
    public static func timeTicks(xMax: Double, maxCount: Int = 3) -> [ChartTick] {
        let steps: [Double] = [60, 120, 300, 600, 900, 1200, 1800, 3600, 7200, 14_400]
        let raw = xMax / Double(max(1, maxCount))
        let step = steps.first { $0 >= raw } ?? steps[steps.count - 1]
        var out: [ChartTick] = []
        var v = step
        while v <= xMax + 1e-6 {
            out.append(ChartTick(value: v, label: Format.duration(v, style: .clock)))
            v += step
        }
        return out
    }

    /// Ticks on round distances in the athlete's unit ("5 km", "2 mi", "500 m"), at most `maxCount`, never 0.
    public static func distanceTicks(xMax: Double, sport: Sport, units: UnitSystem, maxCount: Int = 3) -> [ChartTick] {
        let u = Format.distanceUnit(sport: sport, units: units)
        let metreUnit = u.unit == "m" || u.unit == "yd"
        let factors: [Double] = metreUnit ? [25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10_000]
                                          : [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100]
        let steps = factors.map { $0 * u.metresPer }
        let raw = xMax / Double(max(1, maxCount))
        let step = steps.first { $0 >= raw } ?? steps[steps.count - 1]
        let decimals = step < u.metresPer * 0.999 ? 1 : 0
        var out: [ChartTick] = []
        var v = step
        while v <= xMax + 1e-6 {
            out.append(ChartTick(value: v, label: Format.number(v / u.metresPer, decimals: decimals) + Format.unitSpace + u.unit))
            v += step
        }
        return out
    }

    // MARK: reading

    /// "45:10" (time) or "5.20 km" (distance) for an x position.
    public func positionText(_ x: Double) -> String {
        switch axis {
        case .time: return Format.duration(x, style: .hms)
        case .distance:
            let u = Format.distanceUnit(sport: sport, units: units)
            let metreUnit = u.unit == "m" || u.unit == "yd"
            return Format.number(x / u.metresPer, decimals: metreUnit ? 0 : 2) + Format.unitSpace + u.unit
        }
    }

    /// The plotted y of series `i` at `x` (nearest point), nil past the end of that line.
    public func plottedValue(series i: Int, at x: Double) -> Double? {
        guard series.indices.contains(i) else { return nil }
        let s = series[i]
        guard !s.points.isEmpty, x <= s.xEnd + 1e-9, x >= -1e-9 else { return nil }
        guard let k = ChartMath.nearestIndex(s.points.map(\.x), to: x) else { return nil }
        return s.points[k].y
    }

    /// Text of series `i` at `x` ("4:52"), or "—" past the end of its line.
    public func valueText(series i: Int, at x: Double) -> String {
        plottedValue(series: i, at: x).map { CompareOverlayModel.format(metric, plotted: $0, sport: sport) } ?? Format.placeholder
    }

    /// The scrub label at `x`: one item per series (labelled with `labels[i]`, e.g. "Sat 21"), and the position.
    public func scrubLabel(at x: Double, labels: [String]) -> ChartScrubLabel? {
        guard !isEmpty else { return nil }
        let cx = min(xDomain.upperBound, max(xDomain.lowerBound, x))
        let items = series.indices.map { i in
            ChartScrubLabel.Item(label: i < labels.count ? labels[i] : nil, value: valueText(series: i, at: cx),
                                 unit: plottedValue(series: i, at: cx) == nil ? "" : unit)
        }
        return ChartScrubLabel(x: cx, items: items, position: positionText(cx))
    }

    /// "Heart rate overlay of 2 activities, Sat 21 avg 152 bpm, Sat 14 avg 149 bpm"
    public func accessibilitySummary(labels: [String]) -> String {
        var parts = ["\(metric.label(sport: sport)) overlay of \(series.count) activities, aligned by \(axis.label.lowercased())"]
        for s in series {
            let name = s.id < labels.count ? labels[s.id] : "Activity \(s.id + 1)"
            parts.append("\(name) \(s.averageText.map { $0 + " " + unit } ?? "no data")")
        }
        return parts.joined(separator: ", ")
    }
}

// MARK: - Picking the activity to compare with

public struct CompareCandidate: Hashable, Sendable, Identifiable {
    public var id: String
    public var sport: Sport
    public var title: String
    /// "Sat 14 Nov · 1:05:20 · 85 load"
    public var detail: String
    /// the server's most alike earlier session (`previousSimilar`)
    public var isMostSimilar: Bool

    public var accessibilityLabel: String {
        (isMostSimilar ? "Most similar, " : "") + title + ", " + detail.replacingOccurrences(of: Format.dot, with: ", ")
    }
}

/// The list behind "Choose an activity": same sport, the reference and already compared ones
/// excluded; suggestions (most similar first) on top, then everything newest first. Search
/// matches the title and the date text.
public struct ComparePickerModel: Hashable, Sendable {
    public var title: String
    public var suggested: [CompareCandidate]
    public var others: [CompareCandidate]
    /// "No other runs yet." / "No runs match “tempo”."
    public var emptyText: String?

    public var isEmpty: Bool { suggested.isEmpty && others.isEmpty }

    /// Lower is more similar (web parity): relative duration difference, +0.3 for a different
    /// sub-sport, −0.5 for the same title.
    public static func score(_ a: Activity, base: Activity) -> Double {
        let d = max(1, base.displayDurationSec)
        var s = abs(a.displayDurationSec / d - 1)
        if a.subSport != base.subSport { s += 0.3 }
        if !a.title.isEmpty && a.title.lowercased() == base.title.lowercased() { s -= 0.5 }
        return s
    }

    /// The default second activity: the server's most alike earlier session, else the best score
    /// among earlier sessions of the sport, else the best score overall.
    public static func defaultChoice(base: Activity, previousSimilarId: String?, candidates: [Activity]) -> String? {
        if let previousSimilarId { return previousSimilarId }
        let pool = candidates.filter { $0.id != base.id && $0.sport == base.sport }
        let earlier = pool.filter { $0.startedAt < base.startedAt }
        let ranked = (earlier.isEmpty ? pool : earlier).sorted { score($0, base: base) < score($1, base: base) }
        return ranked.first?.id
    }

    public init(base: Activity, previousSimilarId: String?, activities: [Activity], exclude: Set<String> = [],
                query: String = "", units: UnitSystem, today: LocalDate? = nil, suggestionCount: Int = 5) {
        let sportName = base.sport.label.lowercased()
        title = "Compare with"
        let pool = activities.filter { $0.sport == base.sport && $0.id != base.id && !exclude.contains($0.id) }
        func candidate(_ a: Activity) -> CompareCandidate {
            var parts = [ActivityRowModel.dateText(a.localDate, today: today), Format.duration(a.displayDurationSec, style: .hms)]
            if a.sport.style.hasDistance, let d = a.distanceM, d > 0 { parts.append(Format.distance(d, sport: a.sport, units: units)) }
            parts.append("\(Format.load(a.load)) load")
            return CompareCandidate(id: a.id, sport: a.sport, title: a.title.isEmpty ? a.sport.label : a.title,
                                    detail: parts.joined(separator: Format.dot), isMostSimilar: a.id == previousSimilarId)
        }
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let newestFirst = pool.sorted { $0.startedAt > $1.startedAt }
        if q.isEmpty {
            var ranked = pool.sorted { ComparePickerModel.score($0, base: base) < ComparePickerModel.score($1, base: base) }
            if let p = previousSimilarId, let i = ranked.firstIndex(where: { $0.id == p }) {
                ranked.insert(ranked.remove(at: i), at: 0)
            }
            let top = Array(ranked.prefix(suggestionCount))
            let topIds = Set(top.map(\.id))
            suggested = top.map(candidate)
            others = newestFirst.filter { !topIds.contains($0.id) }.map(candidate)
            emptyText = pool.isEmpty ? "No other \(sportName) sessions yet." : nil
        } else {
            suggested = []
            others = newestFirst.map(candidate).filter { c in
                c.title.lowercased().contains(q) || c.detail.lowercased().contains(q)
            }
            emptyText = others.isEmpty ? "No \(sportName) sessions match \u{201C}\(query.trimmingCharacters(in: .whitespacesAndNewlines))\u{201D}." : nil
        }
    }
}
