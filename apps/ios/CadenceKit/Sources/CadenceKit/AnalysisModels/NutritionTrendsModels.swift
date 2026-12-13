import Foundation

// View-models for Nutrition Trends (UX spec §6, docs/NUTRITION.md "NutritionTrend"): the headline
// figures, intake vs target, the macro split by week, the energy balance against the weight trend,
// adherence and observed maintenance; plus the Today nutrition block. Pure and testable: every
// label, tick and sentence is built here, the SwiftUI side only draws.

/// The three macros, in stacking order (protein at the bottom).
public enum Macro: String, CaseIterable, Hashable, Sendable, Identifiable {
    case protein, carbs, fat
    public var id: String { rawValue }
    public var label: String {
        switch self {
        case .protein: return "Protein"
        case .carbs: return "Carbs"
        case .fat: return "Fat"
        }
    }
    /// kcal per gram (4/4/9)
    public var kcalPerGram: Double { self == .fat ? 9 : 4 }
}

// MARK: - Headline

public enum NutritionTrendsText {
    /// Avg intake · Deficit · Days logged · Weight trend.
    public static func headline(_ t: NutritionTrend, units: UnitSystem) -> [KeyFigure] {
        let w = WeightUnits(units)
        let eb = t.energyBalance
        let target = t.days.last(where: { $0.targetKcal != nil })?.targetKcal
        var figures: [KeyFigure] = []
        if let avg = t.last7 ?? t.average {
            let basis = t.last7 != nil ? "7-day" : "range"
            figures.append(KeyFigure(id: "intake", label: "Avg intake", value: NutritionFormat.kcal(avg.kcal), unit: "kcal",
                                     context: basis + (target.map { Format.dot + "target " + NutritionFormat.kcal($0) } ?? "")))
        } else {
            figures.append(KeyFigure(id: "intake", label: "Avg intake", value: Format.placeholder, context: "no complete days yet"))
        }
        if eb.sufficiency.ok, let tdee = eb.observedTdeeKcal, let intake = eb.avgIntakeKcal {
            let d = intake - tdee
            figures.append(KeyFigure(id: "deficit", label: d > 0 ? "Surplus" : "Deficit", value: Format.signed(d.rounded()),
                                     unit: "kcal/day", context: "vs estimated TDEE " + NutritionFormat.kcal(tdee)))
        } else {
            figures.append(KeyFigure(id: "deficit", label: "Deficit", value: Format.placeholder,
                                     context: "Needs 2 weeks of logs and weigh-ins"))
        }
        let a = t.adherence
        figures.append(KeyFigure(id: "logged", label: "Days logged", value: "\(a.countedDays) of \(a.totalDays)",
                                 context: "complete days only"))
        figures.append(KeyFigure(id: "weight", label: "Weight trend",
                                 value: eb.weightRatePerWeekKg.map { w.delta($0) + "/wk" } ?? Format.placeholder,
                                 context: eb.weightRatePerWeekKg == nil ? "not enough weigh-ins" : "over this range"))
        return figures
    }

    /// "On target 7 of 39 days" + the other counts (adherence), as tiles.
    public static func adherenceTiles(_ a: NutritionAdherence) -> [AthleteTile] {
        let base = max(1, a.countedDays)
        func pct(_ n: Int) -> String { Format.percent(Double(n) / Double(base)) + " of counted days" }
        var tiles = [
            AthleteTile(label: "On target", value: "\(a.onTargetDays)", unit: a.onTargetDays == 1 ? "day" : "days", hint: "within \u{00B1}10% of budget"),
            AthleteTile(label: "Under budget", value: "\(a.underBudgetDays)", unit: a.underBudgetDays == 1 ? "day" : "days", hint: pct(a.underBudgetDays)),
            AthleteTile(label: "Over budget", value: "\(a.overBudgetDays)", unit: a.overBudgetDays == 1 ? "day" : "days", hint: pct(a.overBudgetDays)),
        ]
        if let p = a.proteinHitDays {
            tiles.append(AthleteTile(label: "Protein hit", value: "\(p)", unit: p == 1 ? "day" : "days", hint: "\u{2265} 90% of target"))
        } else {
            tiles.append(AthleteTile(label: "Logged", value: "\(a.loggedDays)", unit: "of \(a.totalDays)", hint: Format.number(a.loggedPct) + "% of days"))
        }
        return tiles
    }

    /// The one-line summary of the adherence section (collapsed header).
    public static func adherenceSummary(_ a: NutritionAdherence) -> String {
        guard a.countedDays > 0 else { return "No complete days yet" }
        return "\(a.onTargetDays) of \(a.countedDays) on target"
    }

    /// Observed maintenance: the adaptive estimate from intake vs the weight trend, against the formula.
    public static func maintenance(_ eb: EnergyBalance) -> (value: String?, sentence: String) {
        guard eb.sufficiency.ok, let observed = eb.observedTdeeKcal else {
            let s = eb.sufficiency
            var need: [String] = []
            if s.spanDays < s.minDays { need.append("at least \(s.minDays) days") }
            if s.spanDays > 0, Double(s.countedDays) / Double(max(1, s.spanDays)) * 100 < s.minCountedPct {
                need.append("\(Int(s.minCountedPct))% of days logged")
            }
            if need.isEmpty { need.append("weigh-ins in the first and last week") }
            var text = "Needs " + need.joined(separator: ", ") + " to estimate your maintenance from your own data."
            if let m = eb.maintenanceKcal { text += " The formula puts it at \(NutritionFormat.kcal(m)) kcal a day." }
            return (nil, text)
        }
        var text = "Your logs and weight trend say you maintain at about \(NutritionFormat.kcal(observed)) kcal a day."
        if let m = eb.maintenanceKcal {
            let diff = observed - m
            if abs(diff) < 100 {
                text += " That matches the formula estimate (\(NutritionFormat.kcal(m)))."
            } else {
                text += " That is \(NutritionFormat.kcal(abs(diff))) \(diff < 0 ? "below" : "above") the formula estimate (\(NutritionFormat.kcal(m)))."
            }
        }
        return (NutritionFormat.kcal(observed), text)
    }
}

// MARK: - Intake vs target

/// Daily kcal bars (neutral; hollow when the day is not counted), the 7-day average line (accent,
/// gaps on unlogged days) and the target as a dashed step line.
public struct IntakeChartModel: Hashable, Sendable {
    public struct Bar: Hashable, Sendable, Identifiable {
        public var id: LocalDate { date }
        public var date: LocalDate
        public var x: Double
        public var kcal: Double
        /// in progress (today) or marked incomplete: drawn hollow
        public var hollow: Bool
    }

    public var bars: [Bar]
    public var average: [[XYPoint]]
    public var target: [XYPoint]
    public var xDomain: ClosedRange<Double>
    public var yDomain: ClosedRange<Double>
    public var xTicks: [ChartTick]
    public var yTicks: [ChartTick]
    /// latest 7-day average and target, for the direct labels
    public var lastAverage: Double?
    public var lastTarget: Double?
    public var isEmpty: Bool { bars.isEmpty }
    private var days: [NutritionTrendDay]

    public init(trend t: NutritionTrend, range: WeightRange) {
        let inRange = t.days.filter { $0.date >= t.from && $0.date <= t.to }
        days = inRange
        var bars: [Bar] = [], xs: [Double] = [], avgs: [Double?] = [], target: [XYPoint] = []
        for d in inRange {
            guard let day = Day(d.date) else { continue }
            let x = day.chartX
            xs.append(x)
            avgs.append(d.logged ? d.avg7Kcal : nil)
            if d.logged { bars.append(Bar(date: d.date, x: x, kcal: d.kcal, hollow: !d.counted)) }
            if let tk = d.targetKcal { target.append(XYPoint(x: x, y: tk)) }
        }
        // the step line ends at the right edge of the last day's bar
        if let last = target.last { target.append(XYPoint(x: last.x + 0.5, y: last.y)) }
        if let first = target.first { target.insert(XYPoint(x: first.x - 0.5, y: first.y), at: 0) }
        self.bars = bars
        self.average = ChartMath.segments(x: xs, y: avgs)
        self.target = target
        lastAverage = inRange.last(where: { $0.logged && $0.avg7Kcal != nil })?.avg7Kcal
        lastTarget = inRange.last(where: { $0.targetKcal != nil })?.targetKcal
        let start = Day(t.from) ?? Day(Date()), end = Day(min(t.to, t.today)) ?? Day(Date())
        xDomain = (start.chartX - 0.6)...(max(end.chartX, start.chartX + 1) + 0.6)
        xTicks = DayAxis.ticks(from: start, to: end, weeks: range.days / 7)
        let hi = max(bars.map(\.kcal).max() ?? 0, target.map(\.y).max() ?? 0, 1000)
        let ticks = ChartMath.niceTicks(lo: 0, hi: hi * 1.08)
        yDomain = 0...max(ticks.last ?? hi, hi * 1.08)
        yTicks = ticks.map { ChartTick(value: $0, label: NutritionFormat.kcal($0)) }
    }

    /// The nearest day with an entry: kcal, target, exercise and macros.
    public func scrubLabel(at x: Double) -> ChartScrubLabel? {
        let logged = days.filter(\.logged)
        let xs = logged.compactMap { Day($0.date)?.chartX }
        guard xs.count == logged.count, let i = ChartMath.nearestIndex(xs, to: x) else { return nil }
        let d = logged[i]
        var items: [ChartScrubLabel.Item] = [.init(value: NutritionFormat.kcal(d.kcal), unit: "kcal")]
        if let tk = d.targetKcal { items.append(.init(label: "target", value: NutritionFormat.kcal(tk))) }
        if d.exerciseKcal > 0 { items.append(.init(value: "+" + NutritionFormat.kcal(d.exerciseKcal), unit: "exercise")) }
        let macros = "P \(Format.number(d.proteinG)) \u{00B7} C \(Format.number(d.carbsG)) \u{00B7} F \(Format.number(d.fatG))"
        var position = Format.dayShort(d.date) + Format.dot + macros
        if !d.counted { position += Format.dot + (d.complete == false ? "incomplete" : "in progress") }
        return ChartScrubLabel(x: xs[i], items: items, position: position, plotY: d.kcal)
    }

    /// The day for a scrub position (to open its diary).
    public func day(at x: Double?) -> LocalDate? {
        guard let x else { return nil }
        return days.filter(\.logged).min(by: { abs((Day($0.date)?.chartX ?? 0) - x) < abs((Day($1.date)?.chartX ?? 0) - x) })?.date
    }

    public var accessibilitySummary: String {
        guard !bars.isEmpty else { return "Nothing logged in this range" }
        var s = "\(bars.count) days logged"
        if let a = lastAverage { s += ". 7-day average \(NutritionFormat.kcal(a)) kilocalories" }
        if let tk = lastTarget { s += ", target \(NutritionFormat.kcal(tk))" }
        return s
    }
}

// MARK: - Macro split by week

public struct MacroWeek: Hashable, Sendable, Identifiable {
    public var id: IsoWeek
    public var startDate: LocalDate
    public var label: String
    /// counted days averaged
    public var days: Int
    public var proteinG: Double
    public var carbsG: Double
    public var fatG: Double

    public func grams(_ m: Macro) -> Double {
        switch m {
        case .protein: return proteinG
        case .carbs: return carbsG
        case .fat: return fatG
        }
    }

    public var macroKcal: Double { Macro.allCases.reduce(0) { $0 + grams($1) * $1.kcalPerGram } }

    /// share of macro energy, 0–1
    public func share(_ m: Macro) -> Double {
        let total = macroKcal
        return total > 0 ? grams(m) * m.kcalPerGram / total : 0
    }
}

public enum MacroSplitMetric: String, CaseIterable, Hashable, Sendable, Identifiable {
    case percent, grams
    public var id: String { rawValue }
    public var label: String { self == .percent ? "% of calories" : "Grams" }
}

/// Weekly average macros of counted days, as a 100 % stack of calories or grouped grams.
public struct MacroSplitModel: Hashable, Sendable {
    public struct Segment: Hashable, Sendable, Identifiable {
        public var id: String { week + "|" + macro.rawValue }
        public var week: IsoWeek
        public var macro: Macro
        public var value: Double
    }

    public var weeks: [MacroWeek]
    public var labelledWeeks: [IsoWeek]
    public var targets: [Macro: Double]
    public var isEmpty: Bool { weeks.isEmpty }

    public init(trend t: NutritionTrend, proteinTargetG: Double? = nil, carbsTargetG: Double? = nil, fatTargetG: Double? = nil) {
        var groups: [Day: [NutritionTrendDay]] = [:]
        for d in t.days where d.counted && d.date >= t.from && d.date <= t.to {
            guard let day = Day(d.date) else { continue }
            groups[day.weekStart, default: []].append(d)
        }
        let weeks: [MacroWeek] = groups.keys.sorted().map { start in
            let ds = groups[start] ?? []
            let n = Double(ds.count)
            return MacroWeek(id: start.isoWeek, startDate: start.string, label: Format.dayMonth(start.string), days: ds.count,
                             proteinG: ds.reduce(0) { $0 + $1.proteinG } / n,
                             carbsG: ds.reduce(0) { $0 + $1.carbsG } / n,
                             fatG: ds.reduce(0) { $0 + $1.fatG } / n)
        }
        self.weeks = weeks
        let step = max(1, Int((Double(weeks.count) / 4).rounded(.up)))
        labelledWeeks = weeks.enumerated().filter { ($0.offset - (weeks.count - 1)) % step == 0 }.map(\.element.id)
        var targets: [Macro: Double] = [:]
        targets[.protein] = proteinTargetG
        targets[.carbs] = carbsTargetG
        targets[.fat] = fatTargetG
        self.targets = targets
    }

    public func segments(_ metric: MacroSplitMetric) -> [Segment] {
        weeks.flatMap { w in
            Macro.allCases.map { m in Segment(week: w.id, macro: m, value: metric == .percent ? w.share(m) : w.grams(m)) }
        }
    }

    public func yDomain(_ metric: MacroSplitMetric) -> ClosedRange<Double> {
        if metric == .percent { return 0...1 }
        let hi = max(weeks.flatMap { w in Macro.allCases.map { w.grams($0) } }.max() ?? 0, targets.values.max() ?? 0, 50)
        return 0...(ChartMath.niceTicks(lo: 0, hi: hi * 1.1).last ?? hi * 1.1)
    }

    public func yTicks(_ metric: MacroSplitMetric) -> [ChartTick] {
        if metric == .percent { return [0, 0.5, 1].map { ChartTick(value: $0, label: Format.percent($0)) } }
        let d = yDomain(metric)
        return ChartMath.niceTicks(lo: 0, hi: d.upperBound).map { ChartTick(value: $0, label: Format.number($0) + Format.unitSpace + "g") }
    }

    public func week(_ id: IsoWeek?) -> MacroWeek? { id.flatMap { id in weeks.first { $0.id == id } } }

    /// "Protein 34%" for each macro of the latest week (direct labels).
    public var latestShares: [(macro: Macro, text: String)] {
        guard let w = weeks.last else { return [] }
        return Macro.allCases.map { ($0, Format.percent(w.share($0))) }
    }

    public func scrubLabel(week id: IsoWeek?) -> ChartScrubLabel? {
        guard let w = week(id) else { return nil }
        let items = Macro.allCases.map { m in
            ChartScrubLabel.Item(label: m.label, value: Format.number(w.grams(m)) + Format.unitSpace + "g", unit: Format.percent(w.share(m)))
        }
        return ChartScrubLabel(x: 0, items: items, position: "Week of \(w.label)" + Format.dot + "\(w.days) day\(w.days == 1 ? "" : "s")")
    }

    /// "Protein averaged 1.9 g/kg this week (target 2.0)", from the latest week and weight.
    public func proteinSentence(weightKg: Double?) -> String? {
        guard let w = weeks.last else { return nil }
        guard let kg = weightKg, kg > 0 else {
            if let t = targets[.protein] {
                return "Protein averaged \(Format.number(w.proteinG)) g a day the week of \(w.label) (target \(Format.number(t)))."
            }
            return "Protein averaged \(Format.number(w.proteinG)) g a day the week of \(w.label)."
        }
        var s = "Protein averaged \(Format.number(w.proteinG / kg, decimals: 1)) g/kg the week of \(w.label)"
        if let t = targets[.protein] { s += " (target \(Format.number(t / kg, decimals: 1)))" }
        return s + "."
    }
}

// MARK: - Energy balance vs weight trend

/// Weekly average daily energy balance (bars) over the weight trend and the weight the logged
/// balance predicts (two stacked charts sharing x).
public struct EnergyBalanceChartModel: Hashable, Sendable {
    public struct WeekBar: Hashable, Sendable, Identifiable {
        public var id: LocalDate { startDate }
        public var startDate: LocalDate
        /// centre of the week (chart x)
        public var x: Double
        public var balanceKcal: Double
        public var days: Int
    }

    public var bars: [WeekBar]
    public var trend: [XYPoint]
    public var predicted: [XYPoint]
    public var xDomain: ClosedRange<Double>
    public var xTicks: [ChartTick]
    public var balanceDomain: ClosedRange<Double>
    public var balanceTicks: [ChartTick]
    public var weightDomain: ClosedRange<Double>
    public var weightTicks: [ChartTick]
    public var sentence: String
    public var hasWeight: Bool { trend.count >= 2 }
    public var isEmpty: Bool { bars.isEmpty && trend.isEmpty }
    private var units: UnitSystem
    private var days: [NutritionTrendDay]

    public init(trend t: NutritionTrend, range: WeightRange, units: UnitSystem) {
        self.units = units
        let w = WeightUnits(units)
        let inRange = t.days.filter { $0.date >= t.from && $0.date <= t.to }
        days = inRange
        var groups: [Day: [Double]] = [:]
        var trend: [XYPoint] = [], predicted: [XYPoint] = []
        for d in inRange {
            guard let day = Day(d.date) else { continue }
            if d.counted, let b = d.balanceKcal { groups[day.weekStart, default: []].append(b) }
            if let k = d.trendKg { trend.append(XYPoint(x: day.chartX, y: w.display(k))) }
            if let k = d.predictedTrendKg { predicted.append(XYPoint(x: day.chartX, y: w.display(k))) }
        }
        bars = groups.keys.sorted().map { start in
            let v = groups[start] ?? []
            return WeekBar(startDate: start.string, x: start.chartX + 3, balanceKcal: v.reduce(0, +) / Double(max(1, v.count)), days: v.count)
        }
        self.trend = trend
        self.predicted = predicted
        let start = Day(t.from) ?? Day(Date()), end = Day(min(t.to, t.today)) ?? Day(Date())
        xDomain = (start.chartX - 0.5)...(max(end.chartX, start.chartX + 1) + 0.5)
        xTicks = DayAxis.ticks(from: start, to: end, weeks: range.days / 7)
        // balance: always include zero, symmetric-ish nice bounds
        let lo = min(0, bars.map(\.balanceKcal).min() ?? 0), hi = max(0, bars.map(\.balanceKcal).max() ?? 0)
        let span = max(250, hi - lo)
        let step = ChartMath.niceStep(span / 2)
        let bLo = lo < 0 ? (lo / step).rounded(.down) * step : 0
        let bHi = hi > 0 ? (hi / step).rounded(.up) * step : 0
        balanceDomain = min(bLo, bHi - step)...max(bHi, bLo + step)
        balanceTicks = stride(from: balanceDomain.lowerBound, through: balanceDomain.upperBound + 0.001, by: step)
            .map { ChartTick(value: $0, label: Format.signed($0)) }
        let ys = trend.map(\.y) + predicted.map(\.y)
        let wLo = ys.min() ?? 60, wHi = ys.max() ?? 80
        // The domain ends on ticks, so the top and bottom gridlines are labelled and both lines
        // (trend and predicted) sit between them.
        let axis = ChartMath.labelledAxis(lo: wLo, hi: wHi, pad: max(0.2, (wHi - wLo) * 0.08),
                                          minStep: units == .imperial ? 1.0 : 0.5, maxCount: 4)
        weightDomain = axis.domain
        weightTicks = axis.ticks.map { ChartTick(value: $0, label: Format.number($0, decimals: $0.rounded() == $0 ? 0 : 1)) }
        sentence = Self.sentence(t.energyBalance, units: units)
    }

    /// Plain words for predicted vs actual (UX spec §6.5).
    public static func sentence(_ eb: EnergyBalance, units: UnitSystem) -> String {
        guard eb.sufficiency.ok, let expected = eb.expectedChangeKg, let actual = eb.actualChangeKg else {
            return "Needs 2 weeks of logs and weigh-ins before the scale can check the logged deficit."
        }
        let w = WeightUnits(units)
        let detail = " Predicted \(w.delta(expected)), actual \(w.delta(actual))."
        let tolerance = max(0.25 * abs(expected), 0.3)
        if abs(actual - expected) <= tolerance {
            if abs(expected) < 0.3 { return "Your weight is holding steady, as your logged intake predicts." + detail }
            return (expected < 0 ? "Your weight is falling about as fast as your logged deficit predicts."
                                 : "Your weight is rising about as fast as your logged surplus predicts.") + detail
        }
        if expected < 0 {
            if actual >= 0 {
                return "Your weight is not falling, although your logs show a deficit. Some food may be going unlogged, or your TDEE may be lower than estimated." + detail
            }
            return (actual > expected
                    ? "Your weight is falling slower than your logged deficit predicts. Some food may be going unlogged."
                    : "Your weight is falling faster than predicted. Your TDEE may be higher than estimated.") + detail
        }
        return (actual > expected
                ? "Your weight is rising faster than your logged intake predicts. Some food may be going unlogged."
                : "Your weight is rising slower than predicted. Your TDEE may be higher than estimated.") + detail
    }

    public func scrubLabel(at x: Double) -> ChartScrubLabel? {
        let w = WeightUnits(units)
        let xs = days.compactMap { Day($0.date)?.chartX }
        guard xs.count == days.count, let i = ChartMath.nearestIndex(xs, to: x) else { return nil }
        let d = days[i]
        var items: [ChartScrubLabel.Item] = []
        if let k = d.trendKg { items.append(.init(label: "Trend", value: w.number(k), unit: w.unit)) }
        if let k = d.predictedTrendKg { items.append(.init(label: "Predicted", value: w.number(k), unit: w.unit)) }
        if let bar = bars.first(where: { abs($0.x - xs[i]) <= 3.5 }) {
            items.append(.init(label: "Week", value: Format.signed(bar.balanceKcal.rounded()), unit: "kcal/day"))
        }
        guard !items.isEmpty else { return nil }
        return ChartScrubLabel(x: xs[i], items: items, position: Format.dayShort(d.date), plotY: d.trendKg.map(w.display))
    }

    public var accessibilitySummary: String {
        var parts: [String] = []
        if let last = bars.last { parts.append("Latest week's average balance \(Format.signed(last.balanceKcal.rounded())) kilocalories a day") }
        let unit = WeightUnits(units).unit
        if let a = trend.first, let b = trend.last { parts.append("trend weight from \(Format.number(a.y, decimals: 1)) to \(Format.number(b.y, decimals: 1)) \(unit)") }
        if let p = predicted.last { parts.append("predicted \(Format.number(p.y, decimals: 1)) \(unit)") }
        return parts.isEmpty ? "No data" : parts.joined(separator: ", ")
    }
}

// MARK: - Today

/// The Nutrition block on Today (UX spec §10.1): remaining kcal, a neutral bar, protein and review.
public struct TodayNutritionModel: Hashable, Sendable {
    /// "1,240 kcal left" · "180 kcal over" · "1,020 kcal eaten" · "Nothing logged yet"
    public var headline: String
    /// the number alone and its trailing words, for a large/small type pair
    public var value: String?
    public var valueSuffix: String
    public var isOver: Bool
    /// eaten ÷ budget (0–1), nil without a target
    public var progress: Double?
    /// "Protein 48 of 145 g"
    public var detail: String?
    /// "3 to review"
    public var reviewText: String?
    /// collapsed header summary
    public var summary: String
    public var hasTarget: Bool
    public var isEmpty: Bool
    public var accessibilityText: String

    public init(_ s: NutritionSnapshot) {
        isEmpty = s.entryCount == 0
        let budget = s.budgetKcal ?? s.targetKcal
        hasTarget = budget != nil
        if let remaining = s.remainingKcal ?? budget.map({ $0 - s.kcal }) {
            isOver = remaining < 0
            value = NutritionFormat.kcal(abs(remaining).rounded())
            valueSuffix = isOver ? "kcal over" : "kcal left"
        } else {
            isOver = false
            value = NutritionFormat.kcal(s.kcal)
            valueSuffix = "kcal eaten"
        }
        if isEmpty && !hasTarget {
            headline = "Nothing logged yet"
            value = nil
            valueSuffix = ""
        } else {
            headline = (value ?? "") + " " + valueSuffix
        }
        summary = isEmpty ? (budget.map { NutritionFormat.kcal($0) + " kcal to go" } ?? "Nothing logged yet") : headline
        progress = budget.flatMap { $0 > 0 ? min(1, max(0, s.kcal / $0)) : nil }
        if let tp = s.targetProteinG {
            detail = "Protein \(Format.number(s.proteinG)) of \(Format.number(tp)) g"
        } else if s.entryCount > 0 {
            detail = "Protein \(Format.number(s.proteinG)) g"
        } else {
            detail = nil
        }
        reviewText = s.unreviewedCount > 0 ? "\(s.unreviewedCount) to review" : nil
        var a: String
        if let v = value, hasTarget {
            a = "\(v) calories \(isOver ? "over" : "left")."
            if let b = budget { a += " Budget \(NutritionFormat.kcal(b)), eaten \(NutritionFormat.kcal(s.kcal))" }
            if s.exerciseKcal > 0 { a += ", exercise \(NutritionFormat.kcal(s.exerciseKcal))" }
            a += "."
        } else {
            a = isEmpty ? "Nothing logged yet today." : "\(NutritionFormat.kcal(s.kcal)) calories eaten. No target set."
        }
        if let tp = s.targetProteinG { a += " Protein \(Format.number(s.proteinG)) of \(Format.number(tp)) grams." }
        if s.unreviewedCount > 0 { a += " \(s.unreviewedCount) to review." }
        accessibilityText = a
    }
}

/// "72.4 kg" + "−0.3 kg in 7 days" + the 6-week trend line for the Today weight block.
public struct TodayWeightModel: Hashable, Sendable {
    public var value: String?
    public var unit: String
    public var context: String
    public var trend: [XYPoint]
    public var xDomain: ClosedRange<Double>
    public var yDomain: ClosedRange<Double>
    public var loggedToday: Bool

    public init(_ s: WeightSummary, units: UnitSystem) {
        let w = WeightUnits(units)
        unit = w.unit
        value = s.latest.map { w.number($0.weightKg) }
        loggedToday = s.latest?.date == s.today
        var parts: [String] = []
        if let c = s.change7dKg { parts.append(w.delta(c) + " in 7 days") }
        if let r = s.ratePerWeekKg { parts.append(w.delta(r) + "/wk") }
        if let l = s.latest, !loggedToday { parts.append("last " + Format.dateMedium(l.date)) }
        context = s.latest == nil ? "No readings yet" : parts.joined(separator: Format.dot)
        let pts = s.series.filter { $0.date >= s.from }.compactMap { p in Day(p.date).map { XYPoint(x: $0.chartX, y: w.display(p.trendKg)) } }
        trend = pts
        let x0 = pts.first?.x ?? 0, x1 = pts.last?.x ?? 1
        xDomain = x0...max(x1, x0 + 1)
        let lo = pts.map(\.y).min() ?? 0, hi = pts.map(\.y).max() ?? 1
        let pad = max(0.2, (hi - lo) * 0.15)
        yDomain = (lo - pad)...(hi + pad)
    }
}

/// The one-line intake summary on the Calendar day page (UX spec §10.2).
public struct DayNutritionSummaryModel: Hashable, Sendable {
    /// "1,980 kcal · target 2,100 · P 158 · C 220 · F 70 g"; nil when nothing is logged
    public var line: String?
    /// eaten ÷ budget (0–1)
    public var progress: Double?
    /// "3 to review"
    public var reviewText: String?
    public var isEmpty: Bool

    public init(_ d: NutritionDay) {
        isEmpty = d.entryCount == 0
        reviewText = d.unreviewedCount > 0 ? "\(d.unreviewedCount) to review" : nil
        guard !isEmpty else { line = nil; progress = nil; return }
        let kcal = d.totals.kcal ?? 0
        var parts = [NutritionFormat.kcal(kcal) + " kcal"]
        if let t = d.targets?.kcal { parts.append("target " + NutritionFormat.kcal(t)) }
        parts.append("P \(Format.number(d.totals.proteinG ?? 0)) \u{00B7} C \(Format.number(d.totals.carbsG ?? 0)) \u{00B7} F \(Format.number(d.totals.fatG ?? 0)) g")
        line = parts.joined(separator: Format.dot)
        let budget = d.budgetKcal ?? d.targets?.kcal
        progress = budget.flatMap { $0 > 0 ? min(1, kcal / $0) : nil }
    }
}
