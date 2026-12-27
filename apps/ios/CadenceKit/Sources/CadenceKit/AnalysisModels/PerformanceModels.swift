import Foundation

// View-models for Athlete → Ride / Run (web features/athlete/Performance.tsx), Trends → Peaks race
// predictions (web PeaksPage RacePredictions) and the week's load pattern (web week/pages LoadPattern).

// MARK: - Radar

/// A radar chart: one label per axis, values 0…1 (distance from the centre) per series.
public struct RadarModel: Hashable, Sendable {
    public struct Axis: Hashable, Sendable, Identifiable {
        public var id: Int
        /// "5 s", "Half"
        public var label: String
        /// "14.2 W/kg", "VDOT 52.1"
        public var value: String
    }

    public var axes: [Axis]
    /// the period shown (solid)
    public var primary: [Double]
    /// all-time (dashed), when a shorter period is shown
    public var comparison: [Double]?
    /// labels of the 25/50/75/100 % rings
    public var ringLabels: [String]
    public var accessibilitySummary: String
}

public struct ProfileRow: Hashable, Sendable, Identifiable {
    public var id: String
    public var label: String
    public var value: String
    public var detail: String
    public var trailing: String
}

// MARK: - Ride: power profile

public struct PowerProfileModel: Hashable, Sendable {
    public var radar: RadarModel
    public var typeLabel: String
    public var typeBlurb: String
    /// "Not enough rides in this period — showing all-time."
    public var fallbackNote: String?
    public var rows: [ProfileRow]
    public var showsComparisonKey: Bool

    public static let description = "Your best 5 s, 1 min, 5 min and threshold power in W/kg, against the Coggan power-profile table (approximate)."
    public static let needsWeight = "Set your weight in your profile (the pencil at the top of this page) to see your power profile in W/kg."

    /// nil when there is no all-time profile to show.
    public init?(peaks: PeaksTrend, period: PeakPeriod, weightKg: Double, sex: Sex) {
        let cur = peaks.range(period.rawValue)?.powerCurve ?? []
        let all = peaks.range(PeakPeriod.all.rawValue)?.powerCurve ?? []
        guard let best = PerformanceMath.powerProfile(all, weightKg: weightKg, sex: sex) else { return nil }
        let prof = PerformanceMath.powerProfile(cur, weightKg: weightKg, sex: sex)
        let shown = prof ?? best
        typeLabel = shown.type.label
        typeBlurb = shown.type.blurb
        fallbackNote = prof == nil && period != .all ? "Not enough rides in this period \u{2014} showing all-time." : nil
        // zoom to the rider's level so the shape is readable; rings name the class at their radius
        let top = (shown.axes + best.axes).map(\.score).max() ?? 0
        let d = max(50, min(100, ((top + 12) / 25).rounded(.up) * 25))
        func r(_ s: Double) -> Double { max(0.06, s / d) }
        let compare = period != .all && prof != nil
        showsComparisonKey = compare
        radar = RadarModel(
            axes: shown.axes.enumerated().map { RadarModel.Axis(id: $0.offset, label: $0.element.key.shortLabel,
                                                                value: "\(Format.number($0.element.wkg, decimals: 1)) W/kg") },
            primary: shown.axes.map { r($0.score) },
            comparison: compare ? best.axes.map { r($0.score) } : nil,
            ringLabels: [0.25, 0.5, 0.75, 1].map { PerformanceMath.powerClass($0 * d - 0.01) },
            accessibilitySummary: "Power profile: " + shown.axes.map { "\($0.label) \(Format.number($0.wkg, decimals: 1)) W/kg (\($0.klass))" }.joined(separator: ", ") + ". Rider type \(shown.type.label).")
        rows = shown.axes.map { a in
            ProfileRow(id: a.key.rawValue, label: a.label, value: Format.power(a.watts.rounded()),
                       detail: "\(Format.number(a.wkg, decimals: 2)) W/kg", trailing: a.klass)
        }
    }
}

// MARK: - Ride: power calculator

public struct PowerCalculatorModel: Hashable, Sendable {
    public struct DecayColumn: Hashable, Sendable, Identifiable {
        public var id: Int { minutes }
        public var minutes: Int
        /// "3 min", "1 h"
        public var label: String
        public var model: String
        public var best: String
        public var percentOfCP: String
    }

    public var cp: Double
    public var wPrime: Double
    public var weightKg: Double?
    /// "From your critical-power model (90-day bests): CP 280 W, W′ 20.0 kJ. Most reliable between 2 and 30 minutes."
    public var description: String
    public var decay: [DecayColumn]
    /// placeholder for the watts field: CP × 1.1
    public var wattsPlaceholder: String

    public static let decayMinutes = [3, 5, 10, 20, 30, 60]

    /// nil without a valid CP fit (or W′ under 5 kJ), like the web.
    public init?(estimate: CriticalPowerEstimate?, curve90: [DurationValue], weightKg: Double?) {
        guard let e = estimate, e.valid, e.wPrime >= 5000 else { return nil }
        cp = e.cp; wPrime = e.wPrime; self.weightKg = weightKg
        description = "From your critical-power model (90-day bests): CP \(Format.number(e.cp)) W, W\u{2032} \(Format.number(e.wPrime / 1000, decimals: 1)) kJ. Most reliable between 2 and 30 minutes."
        decay = PowerCalculatorModel.decayMinutes.map { m in
            let p = PerformanceMath.cpPower(cp: e.cp, wPrime: e.wPrime, durationSec: Double(m * 60))
            let b = PerformanceMath.curveAt(curve90, Double(m * 60))
            return DecayColumn(minutes: m, label: m < 60 ? "\(m) min" : "1 h", model: Format.number(p.rounded()),
                               best: b.map { Format.number($0.rounded()) } ?? Format.placeholder,
                               percentOfCP: Format.number((p / e.cp * 100).rounded()) + "%")
        }
        wattsPlaceholder = Format.number((e.cp * 1.1).rounded())
    }

    /// "I want to ride for 20:00" → "312 W · 4.30 W/kg" (nil text when unreadable); sprints under 1 min are outside the model.
    public func power(forDuration text: String) -> (value: String, note: String?) {
        guard let s = PerformanceMath.parseDuration(text, minutesSeconds: true), s > 0 else { return (Format.placeholder, nil) }
        if s < 60 { return (Format.placeholder, "Sprints are outside the model.") }
        let p = PerformanceMath.cpPower(cp: cp, wPrime: wPrime, durationSec: s)
        return (Format.power(p.rounded()), weightKg.map { "\(Format.number(p / $0, decimals: 2)) W/kg" })
    }

    /// "I want to hold 320 W" → "For about 8:20"; at or below CP: sustainable.
    public func duration(forWatts text: String) -> String {
        guard let w = Double(text.replacingOccurrences(of: ",", with: ".").trimmingCharacters(in: .whitespaces)), w > 0 else {
            return "Type a power to see how long you can hold it."
        }
        let t = PerformanceMath.timeToExhaustion(cp: cp, wPrime: wPrime, watts: w)
        if t == .infinity { return "At or below CP: sustainable for a long time (until glycogen and fatigue say otherwise)." }
        return "For about \(Format.duration(t, style: .hms))"
    }
}

// MARK: - Run: running profile

public struct RunProfileModel: Hashable, Sendable {
    public var radar: RadarModel
    public var typeLabel: String
    public var typeBlurb: String
    public var fallbackNote: String?
    public var rows: [ProfileRow]
    public var showsComparisonKey: Bool

    public static let description = "VDOT of each best effort \u{2014} one fitness scale for every distance, so the shape shows where you\u{2019}re strong. Further out is better."

    public init?(peaks: PeaksTrend, period: PeakPeriod, units: UnitSystem) {
        guard let all = peaks.range(PeakPeriod.all.rawValue)?.efforts, let best = PerformanceMath.runProfile(all) else { return nil }
        let prof = peaks.range(period.rawValue)?.efforts.flatMap { PerformanceMath.runProfile($0) }
        let shown = prof ?? best
        typeLabel = shown.type.label
        typeBlurb = shown.type.blurb
        fallbackNote = prof == nil && period != .all ? "Not enough runs in this period \u{2014} showing all-time." : nil
        let dists = best.axes.map(\.distanceM)
        func vd(_ p: RunProfile, _ d: Double) -> Double? { p.axes.first { $0.distanceM == d }?.vdot }
        let allV = best.axes.map(\.vdot)
        let lo = ((allV.min() ?? 0) - 6).rounded(.down)
        let hi = ((allV.max() ?? 0) + 2).rounded(.up)
        func f(_ v: Double?) -> Double { v.map { ($0 - lo) / (hi - lo) } ?? 0 }
        let compare = period != .all && prof != nil
        showsComparisonKey = compare
        let name = { (d: Double) in RecordsModel.effortLabel(d, sport: .run, units: units) }
        radar = RadarModel(
            axes: dists.enumerated().map { RadarModel.Axis(id: $0.offset, label: name($0.element),
                                                           value: vd(shown, $0.element).map { "VDOT \(Format.number($0, decimals: 1))" } ?? Format.placeholder) },
            primary: dists.map { f(vd(shown, $0)) },
            comparison: compare ? dists.map { f(vd(best, $0)) } : nil,
            ringLabels: [0.25, 0.5, 0.75, 1].map { "VDOT \(Format.number(lo + $0 * (hi - lo)))" },
            accessibilitySummary: "Running profile: " + shown.axes.map { "\(name($0.distanceM)) VDOT \(Format.number($0.vdot, decimals: 1))" }.joined(separator: ", ") + ". \(shown.type.label).")
        rows = shown.axes.map { a in
            ProfileRow(id: "\(a.distanceM)", label: name(a.distanceM), value: Format.duration(a.timeSec, style: .hms),
                       detail: Format.pace(a.distanceM / a.timeSec, sport: .run, units: units), trailing: Format.number(a.vdot, decimals: 1))
        }
    }
}

// MARK: - Run: race calculator

public struct RaceRow: Hashable, Sendable, Identifiable {
    public var id: String { label }
    public var label: String
    public var time: String
    public var pace: String
    /// "+6.2%" against 5 km pace, or "5 km pace"
    public var fade: String
}

public struct RaceCalculatorModel: Hashable, Sendable {
    public var fit: FatigueFit
    public var units: UnitSystem
    /// "From your own fade rate, fitted on 6 best efforts: exponent 1.081 — you slow 5.8% per metre …"
    public var description: String
    /// "km, e.g. 15" / "mi, e.g. 13.1"
    public var customPlaceholder: String

    static let races: [(m: Double, label: String)] = [(5000, "5 km"), (10000, "10 km"), (21097.5, "Half"), (42195, "Marathon")]

    public init?<E: DistanceTimed>(efforts: [E], units: UnitSystem) {
        guard let fit = PerformanceMath.fatigueFit(efforts) else { return nil }
        self.fit = fit
        self.units = units
        let slow = PerformanceMath.slowdownPerDoubling(fit.exponent)
        let typical = PerformanceMath.slowdownPerDoubling(1.06)
        let verdict = slow > typical + 0.01 ? "You fade more than most: longer runs and tempo work pay off."
            : slow < typical - 0.01 ? "You hold pace better than most: speed work is your lever." : "Right on the typical fade."
        description = "From your own fade rate, fitted on \(fit.n) best efforts: exponent \(Format.number(fit.exponent, decimals: 3)) \u{2014} you slow \(Format.number(slow * 100, decimals: 1))% per metre each time the distance doubles (typical: \(Format.number(typical * 100, decimals: 1))%, Riegel 1.06). \(verdict)"
        customPlaceholder = units == .imperial ? "mi, e.g. 13.1" : "km, e.g. 15"
    }

    /// The four race distances, plus `custom` (in km / mi) when it is over 400 m.
    public func rows(custom: String = "") -> [RaceRow] {
        let imperial = units == .imperial
        var list = RaceCalculatorModel.races
        let trimmed = custom.trimmingCharacters(in: .whitespaces)
        if let v = Double(trimmed.replacingOccurrences(of: ",", with: ".")) {
            let m = v * (imperial ? Format.metresPerMile : 1000)
            if m > 400 { list.append((m, "\(trimmed) \(imperial ? "mi" : "km")")) }
        }
        let base = PerformanceMath.fatiguePredict(fit, distanceM: 5000) / 5000
        return list.map { r in
            let t = PerformanceMath.fatiguePredict(fit, distanceM: r.m)
            let fade = t / r.m / base - 1
            return RaceRow(label: r.label, time: Format.duration(t, style: .hms), pace: Format.pace(r.m / t, sport: .run, units: units),
                           fade: abs(fade) < 0.005 ? "5 km pace" : Format.percent(fade, decimals: 1, signed: true))
        }
    }
}

// MARK: - Bests over time

public struct OverTimeCell: Hashable, Sendable, Identifiable {
    public var id: String
    /// "312", "4.21", "19:58"; "—" when empty
    public var text: String
    /// 1 = closest to the best (fg1) … 3 = far (fg3); 0 = empty
    public var tone: Int
    /// the month the all-time best was set (highlighted)
    public var isBest: Bool
    public var isAllTime: Bool
    public var activityId: String?
}

public struct OverTimeRow: Hashable, Sendable, Identifiable {
    public var id: String
    public var label: String
    /// one per column (months newest first, then all-time)
    public var cells: [OverTimeCell]
}

/// Peak power per duration (rides) or best time per distance (runs), month by month.
public struct OverTimeModel: Hashable, Sendable {
    public var title: String
    public var description: String
    /// "Nov", "Jan 26" … then "All-time"
    public var columns: [String]
    public var rows: [OverTimeRow]

    public static let powerRows: [Double] = [5, 15, 30, 60, 120, 300, 600, 1200, 3600]
    public static let runRows: [Double] = [400, 1000, 1609.344, 5000, 10000, 21097.5, 42195]

    /// "Nov"; January carries the year ("Jan 26").
    public static func monthLabel(_ ym: String) -> String {
        guard ym.count == 7, let m = Int(ym.suffix(2)), (1...12).contains(m) else { return ym }
        return Format.monthsShort[m - 1] + (m == 1 ? " \(ym.dropFirst(2).prefix(2))" : "")
    }

    /// Text tone from how close a month came to the all-time best (1 = the best).
    public static func tone(_ f: Double) -> Int { f >= 0.97 ? 1 : f >= 0.9 ? 2 : 3 }

    /// Only the months since the sport started (the oldest active month and newer).
    static func shownMonths(_ months: [String], active: (String) -> Bool) -> [String]? {
        guard let last = months.lastIndex(where: active) else { return nil }
        return Array(months[...last])
    }

    /// Rides: `perKg` shows W/kg (needs `weightKg`).
    public static func power(peaks: PeaksTrend, months: [String], weightKg: Double?, perKg: Bool) -> OverTimeModel? {
        let byKey = Dictionary(peaks.ranges.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
        guard let shown = shownMonths(months, active: { !(byKey[$0]?.power ?? []).isEmpty }) else { return nil }
        let allPow = byKey["all"]?.powerCurve ?? []
        let cols = shown + ["all"]
        let rows = powerRows.map { d -> OverTimeRow in
            let cells = cols.map { col -> OverTimeCell in
                let pts = byKey[col]?.power ?? []
                let pt = pts.first { $0.durationSec == d }
                let v = pt?.value
                let best = PerformanceMath.curveAt(allPow, d)
                guard let v, let best, best > 0 else {
                    return OverTimeCell(id: col, text: Format.placeholder, tone: 0, isBest: false, isAllTime: col == "all", activityId: nil)
                }
                let text = perKg && (weightKg ?? 0) > 0 ? Format.number(v / weightKg!, decimals: 2) : Format.number(v.rounded())
                return OverTimeCell(id: col, text: text, tone: tone(v / best), isBest: abs(v - best) < 0.5 && col != "all",
                                    isAllTime: col == "all", activityId: pt?.activityId)
            }
            return OverTimeRow(id: "\(d)", label: RecordsModel.durationLabel(d), cells: cells)
        }
        return OverTimeModel(title: "Power over time", description: "Your peak power for each duration, month by month.",
                             columns: shown.map(monthLabel) + ["All-time"], rows: rows)
    }

    public static func pace(peaks: PeaksTrend, months: [String], units: UnitSystem) -> OverTimeModel? {
        let byKey = Dictionary(peaks.ranges.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
        guard let shown = shownMonths(months, active: { !(byKey[$0]?.efforts ?? []).isEmpty }) else { return nil }
        let allE = byKey["all"]?.efforts ?? []
        let cols = shown + ["all"]
        let dists = runRows.filter { m in allE.contains { abs($0.distanceM - m) < 1 } }
        let rows = dists.map { m -> OverTimeRow in
            let best = allE.first { abs($0.distanceM - m) < 1 }
            let cells = cols.map { col -> OverTimeCell in
                guard let e = byKey[col]?.efforts?.first(where: { abs($0.distanceM - m) < 1 }), let best else {
                    return OverTimeCell(id: col, text: Format.placeholder, tone: 0, isBest: false, isAllTime: col == "all", activityId: nil)
                }
                return OverTimeCell(id: col, text: Format.duration(e.timeSec, style: .hms), tone: tone(best.timeSec / e.timeSec),
                                    isBest: abs(e.timeSec - best.timeSec) < 0.5 && col != "all", isAllTime: col == "all", activityId: e.activityId)
            }
            return OverTimeRow(id: "\(m)", label: RecordsModel.effortLabel(m, sport: .run, units: units), cells: cells)
        }
        guard !rows.isEmpty else { return nil }
        return OverTimeModel(title: "Pace over time", description: "Your best time over each distance, month by month.",
                             columns: shown.map(monthLabel) + ["All-time"], rows: rows)
    }
}

// MARK: - Trends → Peaks: race predictions

public struct RacePredictionTile: Hashable, Sendable, Identifiable {
    public var id: String { label }
    /// "5 km", "Half"
    public var label: String
    /// "19:58"
    public var time: String
    /// "from 10 km, 21 Nov"
    public var basis: String
    public var activityId: String
}

public struct RacePredictionsModel: Hashable, Sendable {
    /// "VDOT 52.3 from 10 km in 40:12"
    public var vdotText: String
    /// "Riegel from your 90 d best efforts, each from the nearest distance. …"
    public var description: String
    public var tiles: [RacePredictionTile]

    /// nil without an effort long enough, or with fewer than two of the four distances.
    public init?(efforts: [SourcedBestEffort], rangeLabel: String, units: UnitSystem) {
        guard let r = PerformanceMath.predictRaces(efforts), r.predictions.count >= 2 else { return nil }
        func label(_ m: Double) -> String { RecordsModel.effortLabel(m, sport: .run, units: units, mileWord: "1 mile") }
        vdotText = "VDOT \(Format.number(r.vdot, decimals: 1)) from \(label(r.vdotBasis.distanceM)) in \(Format.duration(r.vdotBasis.timeSec, style: .hms))"
        description = "Riegel from your \(rangeLabel) best efforts, each from the nearest distance. Efforts inside training runs predict slower than races."
        tiles = r.predictions.map { p in
            RacePredictionTile(label: label(p.distanceM), time: Format.duration(p.timeSec.rounded(), style: .hms),
                               basis: "from \(label(p.basis.distanceM)), \(Format.dayMonth(p.basis.date))", activityId: p.basis.activityId)
        }
    }
}

// MARK: - Week: load pattern

/// Foster monotony and strain of a completed week (web week/pages LoadPattern).
public struct WeekLoadPattern: Hashable, Sendable {
    /// "1.4"
    public var monotony: String
    /// "1,020"
    public var strain: String
    /// monotony above 2
    public var isHigh: Bool
    public var sentence: String

    public init?(dailyLoad: [Double]) {
        guard let mo = PerformanceMath.monotony(dailyLoad), let st = PerformanceMath.strain(dailyLoad) else { return nil }
        monotony = Format.number(mo, decimals: 1)
        strain = Format.number(st)
        isHigh = mo > 2
        sentence = isHigh
            ? "Monotony above 2: the days were too alike. Harder hard days and easier easy days lower it."
            : "Monotony is the average daily Load over its spread from day to day; strain is the week\u{2019}s Load \u{00D7} monotony."
    }
}
