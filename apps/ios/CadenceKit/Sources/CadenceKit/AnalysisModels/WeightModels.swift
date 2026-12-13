import Foundation

/// The Weight screen's ranges (web /trends/weight).
public enum WeightRange: String, CaseIterable, Hashable, Sendable, Identifiable {
    case sixWeeks = "6w", ninetyDays = "3m", sixMonths = "6m", year = "1y"

    public var id: String { rawValue }
    public var label: String {
        switch self {
        case .sixWeeks: return "6W"
        case .ninetyDays: return "90D"
        case .sixMonths: return "6M"
        case .year: return "1Y"
        }
    }
    public var days: Int {
        switch self {
        case .sixWeeks: return 42
        case .ninetyDays: return 90
        case .sixMonths: return 182
        case .year: return 365
        }
    }
    /// first day of the range ending `today` (inclusive)
    public func from(today: LocalDate) -> LocalDate? { Day(today).map { $0.adding(days: -(days - 1)).string } }
}

/// Weight in the athlete's units: storage is always kg.
public struct WeightUnits: Hashable, Sendable {
    public var units: UnitSystem
    public init(_ units: UnitSystem) { self.units = units }

    public var unit: String { units == .imperial ? "lb" : "kg" }
    public func display(_ kg: Double) -> Double { units == .imperial ? kg / Format.kgPerPound : kg }
    public func kg(_ value: Double) -> Double { units == .imperial ? value * Format.kgPerPound : value }
    /// "72.4"
    public func number(_ kg: Double) -> String { Format.number(display(kg), decimals: 1) }
    /// "72.4 kg"
    public func text(_ kg: Double) -> String { Format.weight(kg, units: units) }
    /// "−0.6 kg", "+0.2 kg", "±0 kg"
    public func delta(_ kg: Double) -> String {
        let v = display(kg)
        let rounded = (abs(v) * 10).rounded() / 10
        if rounded == 0 { return "±0" + Format.unitSpace + unit }
        return (v < 0 ? "\u{2212}" : "+") + Format.number(rounded, decimals: 1) + Format.unitSpace + unit
    }
    /// Parses what was typed ("72,4") into kg within the server's 25–300 kg; nil otherwise.
    public func parse(_ text: String) -> Double? {
        let t = text.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")
        guard let v = Double(t), v.isFinite else { return nil }
        let k = kg(v)
        return (25...300).contains(k) ? (k * 100).rounded() / 100 : nil
    }
}

public enum WeightText {
    public static func status(_ s: WeightGoalStatus) -> String {
        switch s {
        case .reached: return "Goal reached"
        case .onTrack: return "On track"
        case .behind: return "Behind schedule"
        case .wrongDirection: return "Trending the wrong way"
        case .noData, .unknown: return "Not enough readings yet"
        }
    }

    /// Trend · Last 7 days · Rate · To goal.
    public static func tiles(_ s: WeightSummary, units: UnitSystem) -> [AthleteTile] {
        let w = WeightUnits(units)
        var tiles = [
            AthleteTile(label: "Trend", value: s.trendKg.map(w.number) ?? Format.placeholder, unit: s.trendKg == nil ? "" : w.unit,
                        hint: s.latest.map { "latest reading \(w.text($0.weightKg))" } ?? "no readings"),
            AthleteTile(label: "Last 7 days", value: s.change7dKg.map(w.delta) ?? Format.placeholder, hint: "change in trend"),
            AthleteTile(label: "Rate", value: s.ratePerWeekKg.map { w.delta($0) + "/wk" } ?? Format.placeholder, hint: "28-day fit"),
        ]
        if let g = s.goal {
            var hint = status(g.status)
            if let p = g.projectedDate { hint += Format.dot + "~" + Format.dateMedium(p, withYear: true) }
            tiles.append(AthleteTile(label: "To goal", value: w.number(abs(g.remainingKg)), unit: w.unit, hint: hint))
        } else {
            tiles.append(AthleteTile(label: "To goal", value: Format.placeholder, hint: "no goal set"))
        }
        return tiles
    }

    /// "From 74.0 kg on 1 Sep 2026 → 70.0 kg by 1 Mar 2027. 45% of the way. Needs −0.3 kg/wk from here."
    public static func goalSentence(_ g: WeightGoalProgress, units: UnitSystem) -> String {
        let w = WeightUnits(units)
        var s = "From \(w.text(g.startKg)) on \(Format.dateMedium(g.startDate, withYear: true)) \u{2192} \(w.text(g.targetKg))"
        if let d = g.targetDate { s += " by \(Format.dateMedium(d, withYear: true))" }
        s += ". \(Int(g.progressPct.rounded()))% of the way."
        if let r = g.requiredRatePerWeekKg { s += " Needs \(w.delta(r))/wk from here." }
        return s
    }

    /// The weekly rate a target implies from today's trend, and whether it is faster than ~1% of body
    /// weight a week (hard to sustain while training).
    public static func impliedRate(targetKg: Double, by date: LocalDate, today: LocalDate, trendKg: Double?) -> (perWeekKg: Double, aggressive: Bool)? {
        guard let trendKg, let d = Day(date), let t = Day(today), d > t else { return nil }
        let weeks = Double(d.daysSinceEpoch - t.daysSinceEpoch) / 7
        let rate = (targetKg - trendKg) / weeks
        return (rate, abs(rate) > trendKg * 0.01)
    }

    /// "72.4 kg · −0.6 kg in 7 days" for the Athlete / Trends cards.
    public static func headline(_ s: WeightSummary, units: UnitSystem) -> String? {
        let w = WeightUnits(units)
        guard let kg = s.trendKg ?? s.latest?.weightKg else { return nil }
        var t = w.text(kg)
        if let c = s.change7dKg { t += Format.dot + w.delta(c) + " in 7 days" }
        return t
    }
}

/// Scale readings as dots, the smoothed trend as a line, the goal as a dashed rule.
public struct WeightChartModel: Hashable, Sendable {
    public struct Point: Hashable, Sendable { public var x: Double; public var y: Double }

    public var readings: [Point]
    public var trend: [Point]
    public var goalY: Double?
    public var xDomain: ClosedRange<Double>
    public var yDomain: ClosedRange<Double>
    public var xTicks: [ChartTick]
    public var yTicks: [ChartTick]
    public var isEmpty: Bool { readings.isEmpty }
    private var dates: [LocalDate]
    private var units: UnitSystem
    private var pointsByX: [Double: WeightPoint]

    public init(summary s: WeightSummary, range: WeightRange, units: UnitSystem) {
        let w = WeightUnits(units)
        self.units = units
        let inRange = s.series.filter { $0.date >= s.from && $0.date <= s.to }
        var readings: [Point] = [], trend: [Point] = [], dates: [LocalDate] = [], byX: [Double: WeightPoint] = [:]
        for p in inRange {
            guard let d = Day(p.date) else { continue }
            let x = d.chartX
            trend.append(Point(x: x, y: w.display(p.trendKg)))
            if let kg = p.weightKg { readings.append(Point(x: x, y: w.display(kg))) }
            dates.append(p.date)
            byX[x] = p
        }
        self.readings = readings
        self.trend = trend
        self.dates = dates
        self.pointsByX = byX
        self.goalY = s.goal.map { w.display($0.targetKg) }
        let start = Day(s.from) ?? Day(Date()), end = Day(s.to) ?? Day(Date())
        xDomain = start.chartX...max(end.chartX, start.chartX + 1)
        xTicks = DayAxis.ticks(from: start, to: end, weeks: range.days / 7)
        // y: readings and trend (and the goal when it is close enough to keep the data readable)
        var ys = readings.map(\.y) + trend.map(\.y)
        if let g = goalY, let lo = ys.min(), let hi = ys.max(), g > lo - (hi - lo + 2) * 2, g < hi + (hi - lo + 2) * 2 { ys.append(g) }
        let lo = ys.min() ?? 60, hi = ys.max() ?? 80
        // ends on labelled ticks, so the highest dots have a label above them
        let axis = ChartMath.labelledAxis(lo: lo, hi: hi, pad: max(0.2, (hi - lo) * 0.06),
                                          minStep: units == .imperial ? 1.0 : 0.5, maxCount: 4)
        yDomain = axis.domain
        yTicks = axis.ticks.map { ChartTick(value: $0, label: Format.number($0, decimals: $0.rounded() == $0 ? 0 : 1)) }
    }

    /// Nearest day to `x`: its reading (if any) and trend.
    public func scrubLabel(at x: Double) -> ChartScrubLabel? {
        let xs = trend.map(\.x)
        guard let i = ChartMath.nearestIndex(xs, to: x), let p = pointsByX[xs[i]] else { return nil }
        let w = WeightUnits(units)
        var items: [ChartScrubLabel.Item] = []
        if let kg = p.weightKg { items.append(.init(label: "Scale", value: w.number(kg), unit: w.unit)) }
        items.append(.init(label: "Trend", value: w.number(p.trendKg), unit: w.unit))
        return ChartScrubLabel(x: xs[i], items: items, position: Format.dateMedium(p.date), plotY: w.display(p.trendKg))
    }

    public var accessibilitySummary: String {
        guard let first = trend.first, let last = trend.last else { return "No readings" }
        let unit = WeightUnits(units).unit
        return "Trend from \(Format.number(first.y, decimals: 1)) to \(Format.number(last.y, decimals: 1)) \(unit), \(readings.count) readings"
    }
}
