import Foundation

// Micronutrients vs targets over a range (UX spec §6.4) and one nutrient in detail (§7), built from
// diary days (`GET nutrition/diary`, ≤ 31 days per call). Averages use complete days only (days
// with entries before today, or marked complete), like the server's trend; a single day (today)
// is shown as it is.

public enum NutrientRange: String, CaseIterable, Hashable, Sendable, Identifiable {
    case day = "1d", week = "7d", fourWeeks = "28d", ninetyDays = "90d"

    public var id: String { rawValue }
    public var label: String {
        switch self {
        case .day: return "Today"
        case .week: return "7D"
        case .fourWeeks: return "4W"
        case .ninetyDays: return "90D"
        }
    }
    public var days: Int {
        switch self {
        case .day: return 1
        case .week: return 7
        case .fourWeeks: return 28
        case .ninetyDays: return 90
        }
    }

    /// The diary windows (≤ 31 days each) covering the range ending `today`, oldest first.
    public func windows(today: LocalDate) -> [(from: LocalDate, to: LocalDate)] {
        guard let end = Day(today) else { return [] }
        var out: [(LocalDate, LocalDate)] = []
        var hi = end
        let start = end.adding(days: -(days - 1))
        while hi >= start {
            let lo = max(start, hi.adding(days: -30))
            out.insert((lo.string, hi.string), at: 0)
            hi = lo.adding(days: -1)
        }
        return out.map { (from: $0.0, to: $0.1) }
    }
}

public enum NutrientStatus: String, Hashable, Sendable {
    case none, low, high
    public var word: String? {
        switch self {
        case .none: return nil
        case .low: return "Low"
        case .high: return "High"
        }
    }
}

/// One row of the nutrients table: "Vitamin D · 4.1 / 15 µg · 27% · Low".
public struct NutrientRow: Hashable, Sendable, Identifiable {
    public var id: String { key.rawValue }
    public var key: NutrientKey
    public var average: Double
    public var target: Double?
    public var max: Double?
    /// stay-under nutrient (sodium, saturated fat, cholesterol, caffeine): measured against `max`
    public var isLimit: Bool { target == nil && max != nil }
    /// average ÷ target (or ÷ limit), nil without either
    public var fraction: Double?
    public var status: NutrientStatus

    public var label: String { key.label }
    /// "4.1 µg"
    public var valueText: String { NutritionFormat.value(average, key) }
    /// "15 µg" / "≤ 2,300 mg"; nil without a goal
    public var goalText: String? {
        if let t = target { return NutritionFormat.value(t, key) }
        if let m = max { return "\u{2264} " + NutritionFormat.value(m, key) }
        return nil
    }
    /// "4.1 / 15 µg"
    public var amountText: String {
        if let t = target { return NutritionFormat.number(average, key) + " / " + NutritionFormat.value(t, key) }
        if let m = max { return NutritionFormat.number(average, key) + " / \u{2264} " + NutritionFormat.value(m, key) }
        return valueText
    }
    public var percentText: String? { fraction.map { Format.percent($0) } }

    public var accessibilityText: String {
        var s = "\(label), \(valueText) a day"
        if let t = target { s += " of \(NutritionFormat.value(t, key)) target" }
        else if let m = max { s += ", limit \(NutritionFormat.value(m, key))" }
        if let p = percentText { s += ", \(p)" }
        if let w = status.word { s += ", \(w)" }
        return s
    }

    public init(key: NutrientKey, average: Double, target: Double?, max: Double?) {
        self.key = key
        self.average = average
        self.target = target
        self.max = max
        if let t = target, t > 0 { fraction = average / t } else if let m = max, m > 0 { fraction = average / m } else { fraction = nil }
        if let m = max, average > m { status = .high }
        else if let t = target, t > 0, average < t * 0.67 { status = .low }
        else { status = .none }
    }
}

public struct NutrientSection: Hashable, Sendable, Identifiable {
    public var id: String { title }
    public var title: String
    public var rows: [NutrientRow]
}

/// Averages per nutrient over the complete days of a range, against the day targets.
public struct NutrientsModel: Hashable, Sendable {
    public var sections: [NutrientSection]
    /// days averaged
    public var dayCount: Int
    /// kcal-weighted share of calories from foods with micronutrient data (0–100)
    public var coveragePct: Double?
    public var isEmpty: Bool { dayCount == 0 }
    public var rows: [NutrientRow] { sections.flatMap(\.rows) }
    public var lowCount: Int { rows.filter { $0.status == .low }.count }
    public var highCount: Int { rows.filter { $0.status == .high }.count }

    /// Keys in the "Other" group, in display order.
    static let otherKeys: [NutrientKey] = [.fiberG, .sugarG, .saturatedFatG, .transFatG, .cholesterolMg, .caffeineMg, .alcoholG]

    /// The days averaged for a range: complete days, else (a single day / only today) the logged days.
    public static func averagedDays(_ days: [NutritionDay], today: LocalDate) -> [NutritionDay] {
        let logged = days.filter { $0.entryCount > 0 }
        let complete = logged.filter { $0.complete != false && ($0.date < today || $0.complete == true) }
        return complete.isEmpty ? logged : complete
    }

    public init(days all: [NutritionDay], today: LocalDate, targets: ResolvedNutritionTargets? = nil) {
        let days = Self.averagedDays(all, today: today)
        dayCount = days.count
        let goals = targets ?? all.last(where: { $0.targets != nil })?.targets
        func row(_ key: NutrientKey) -> NutrientRow? {
            let values = days.compactMap { $0.totals[key] }
            let goal = goals?.micros[key.rawValue]
            guard !values.isEmpty else { return nil }
            let avg = values.reduce(0, +) / Double(max(1, days.count))
            return NutrientRow(key: key, average: avg, target: goal?.target, max: goal?.max)
        }
        func sorted(_ rows: [NutrientRow]) -> [NutrientRow] {
            // biggest gaps first; limits by how close they are to the limit (highest first)
            rows.sorted { a, b in
                let fa = a.isLimit ? -(a.fraction ?? 0) : (a.fraction ?? .infinity)
                let fb = b.isLimit ? -(b.fraction ?? 0) : (b.fraction ?? .infinity)
                return fa < fb
            }
        }
        let vitamins = sorted(NutrientKey.allCases.filter { $0.group == .vitamin }.compactMap(row))
        let minerals = sorted(NutrientKey.allCases.filter { $0.group == .mineral }.compactMap(row))
        let other = Self.otherKeys.compactMap(row)
        sections = [NutrientSection(title: "Vitamins", rows: vitamins), NutrientSection(title: "Minerals", rows: minerals),
                    NutrientSection(title: "Other", rows: other)].filter { !$0.rows.isEmpty }
        let kcal = days.reduce(0.0) { $0 + ($1.totals.kcal ?? 0) }
        coveragePct = kcal > 0 ? days.reduce(0.0) { $0 + $1.microsCoveragePct * ($1.totals.kcal ?? 0) } / kcal : nil
    }

    /// "8 low · 1 high" · "All on track" · "Not enough data"
    public var summary: String {
        if isEmpty { return "Nothing logged" }
        if let c = coveragePct, c < 50 { return "Not enough data" }
        var parts: [String] = []
        if lowCount > 0 { parts.append("\(lowCount) low") }
        if highCount > 0 { parts.append("\(highCount) high") }
        return parts.isEmpty ? "All on track" : parts.joined(separator: Format.dot)
    }

    /// The coverage line above the table, and whether it is the stronger (< 60 %) warning.
    public var coverageNote: (text: String, isWarning: Bool)? {
        guard let c = coveragePct else { return nil }
        if c < 60 {
            return ("Many logged foods have no micronutrient data, so these numbers run low. Database foods marked Verified have the most complete data.", true)
        }
        return ("Based on foods with nutrient data: \(Format.number(c))% of calories in this range.", false)
    }

    /// "Averaged over 26 complete days" / "So far today"
    public func basisText(range: NutrientRange) -> String {
        if range == .day { return "So far today" }
        return "Average per day over \(dayCount) complete day\(dayCount == 1 ? "" : "s")"
    }
}

// MARK: - One nutrient

/// One nutrient over a range: daily bars, the 7-day average, target and limit, figures, top sources
/// and the foods from the athlete's own history richest in it.
public struct NutrientDetailModel: Hashable, Sendable {
    public struct Bar: Hashable, Sendable, Identifiable {
        public var id: LocalDate { date }
        public var date: LocalDate
        public var x: Double
        public var value: Double
        public var hollow: Bool
    }

    public struct Source: Hashable, Sendable, Identifiable {
        public var id: String { name }
        public var name: String
        /// per averaged day
        public var perDay: Double
        /// share of the nutrient over the range, 0–1
        public var share: Double
    }

    public struct RichFood: Hashable, Sendable, Identifiable {
        public var id: String { name }
        public var name: String
        /// the entry to copy for a one-tap re-log
        public var entry: FoodEntry
        /// amount in that portion
        public var amount: Double
    }

    public var key: NutrientKey
    public var target: Double?
    public var limit: Double?
    public var bars: [Bar]
    public var average: [[XYPoint]]
    public var xDomain: ClosedRange<Double>
    public var xTicks: [ChartTick]
    public var yDomain: ClosedRange<Double>
    public var yTicks: [ChartTick]
    public var tiles: [AthleteTile]
    public var sources: [Source]
    public var richFoods: [RichFood]
    public var isEmpty: Bool { bars.isEmpty }
    private var days: [NutritionDay]

    public init(key: NutrientKey, days all: [NutritionDay], today: LocalDate, from: LocalDate, range: NutrientRange) {
        self.key = key
        let goal = all.last(where: { $0.targets != nil })?.targets?.micros[key.rawValue]
        let target = goal?.target, limit = goal?.max
        self.target = target
        self.limit = limit
        let logged = all.filter { $0.entryCount > 0 }.sorted { $0.date < $1.date }
        days = logged
        let counted = NutrientsModel.averagedDays(all, today: today)
        let countedDates = Set(counted.map(\.date))
        bars = logged.compactMap { d in
            Day(d.date).map { Bar(date: d.date, x: $0.chartX, value: d.totals[key] ?? 0, hollow: !countedDates.contains(d.date)) }
        }
        // 7-day average of counted days ending at each logged day (gaps on unlogged days)
        let start = Day(from) ?? Day(Date()), end = Day(today) ?? Day(Date())
        var xs: [Double] = [], ys: [Double?] = []
        let byDate = Dictionary(uniqueKeysWithValues: counted.map { ($0.date, $0.totals[key] ?? 0) })
        let loggedDates = Set(logged.map(\.date))
        for day in Day.range(start, end) {
            xs.append(day.chartX)
            guard loggedDates.contains(day.string) else { ys.append(nil); continue }
            let window = (0..<7).compactMap { byDate[day.adding(days: -$0).string] }
            ys.append(window.isEmpty ? nil : window.reduce(0, +) / Double(window.count))
        }
        average = range == .day ? [] : ChartMath.segments(x: xs, y: ys)
        xDomain = (start.chartX - 0.6)...(max(end.chartX, start.chartX + 1) + 0.6)
        xTicks = range == .day ? [] : DayAxis.ticks(from: start, to: end, weeks: max(1, range.days / 7))
        let hi = Swift.max(bars.map(\.value).max() ?? 0, target ?? 0, (limit ?? 0) <= (bars.map(\.value).max() ?? 0) * 1.6 ? (limit ?? 0) : 0, 1)
        let ticks = ChartMath.niceTicks(lo: 0, hi: hi * 1.08)
        yDomain = 0...Swift.max(ticks.last ?? hi, hi * 1.08)
        yTicks = ticks.map { ChartTick(value: $0, label: NutritionFormat.number($0, key)) }

        // figures
        let values = counted.map { $0.totals[key] ?? 0 }
        let avg = values.isEmpty ? nil : values.reduce(0, +) / Double(values.count)
        var tiles = [AthleteTile(label: "Avg/day", value: avg.map { NutritionFormat.number($0, key) } ?? Format.placeholder,
                                 unit: avg == nil ? "" : key.unit.rawValue,
                                 hint: avg.flatMap { a in target.map { Format.percent(a / $0) + " of target" } ?? limit.map { Format.percent(a / $0) + " of limit" } })]
        if let t = target {
            let hit = values.filter { $0 >= t }.count
            tiles.append(AthleteTile(label: "Days at target", value: "\(hit) of \(values.count)", hint: "\u{2265} " + NutritionFormat.value(t, key)))
        } else if let m = limit {
            let under = values.filter { $0 <= m }.count
            tiles.append(AthleteTile(label: "Days under limit", value: "\(under) of \(values.count)", hint: "\u{2264} " + NutritionFormat.value(m, key)))
        }
        let best = target == nil && limit != nil ? counted.min { ($0.totals[key] ?? 0) < ($1.totals[key] ?? 0) }
                                                 : counted.max { ($0.totals[key] ?? 0) < ($1.totals[key] ?? 0) }
        if let b = best {
            tiles.append(AthleteTile(label: target == nil && limit != nil ? "Lowest day" : "Best day",
                                     value: NutritionFormat.number(b.totals[key] ?? 0, key), unit: key.unit.rawValue,
                                     hint: Format.dateMedium(b.date)))
        }
        self.tiles = tiles

        // top sources over the averaged days
        var totals: [String: Double] = [:]
        for d in counted { for e in d.meals.flatMap(\.entries) { totals[e.name, default: 0] += e.nutrients[key] ?? 0 } }
        let sum = totals.values.reduce(0, +)
        let n = Double(Swift.max(1, counted.count))
        sources = sum > 0 ? totals.filter { $0.value > 0 }.sorted { $0.value > $1.value }.prefix(8)
            .map { Source(name: $0.key, perDay: $0.value / n, share: $0.value / sum) } : []

        // the richest single portion of each food eaten in range
        var richest: [String: FoodEntry] = [:]
        for e in logged.flatMap({ $0.meals.flatMap(\.entries) }) where (e.nutrients[key] ?? 0) > 0 {
            if (e.nutrients[key] ?? 0) > (richest[e.name]?.nutrients[key] ?? 0) { richest[e.name] = e }
        }
        richFoods = richest.values.sorted { ($0.nutrients[key] ?? 0) > ($1.nutrients[key] ?? 0) }.prefix(5)
            .map { RichFood(name: $0.name, entry: $0, amount: $0.nutrients[key] ?? 0) }
    }

    /// "Target 18 mg/day · upper limit 45 mg"
    public var eyebrow: String? {
        var parts: [String] = []
        if let t = target { parts.append("Target \(NutritionFormat.value(t, key))/day") }
        if let m = limit { parts.append(target == nil ? "Limit \(NutritionFormat.value(m, key))/day" : "upper limit \(NutritionFormat.value(m, key))") }
        return parts.isEmpty ? nil : parts.joined(separator: Format.dot)
    }

    public func scrubLabel(at x: Double) -> ChartScrubLabel? {
        let xs = bars.map(\.x)
        guard let i = ChartMath.nearestIndex(xs, to: x) else { return nil }
        let b = bars[i]
        return ChartScrubLabel(x: b.x, items: [.init(value: NutritionFormat.number(b.value, key), unit: key.unit.rawValue)],
                               position: Format.dayShort(b.date), plotY: b.value)
    }

    public var accessibilitySummary: String {
        guard !bars.isEmpty else { return "Nothing logged" }
        var s = "\(key.label), \(bars.count) days"
        if let a = tiles.first { s += ", average \(a.value) \(a.unit)" }
        if let t = target { s += ", target \(NutritionFormat.value(t, key))" }
        return s
    }
}
