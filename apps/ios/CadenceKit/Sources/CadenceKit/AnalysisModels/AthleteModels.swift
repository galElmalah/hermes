import Foundation

// The Athlete screen (`Route.athlete(sport:)`): who you are, how much you train, what you train
// with, and a view per sport. Port of web features/athlete/AthletePage.tsx.
//
//   All     this year / last 4 weeks by sport · fitness now · gear in use · thresholds
//   <sport> summary · power / running profile · thresholds · calculator · records · bests over
//           time · gear · weekly volume · recent sessions

/// One figure tile: label, value, optional unit and hint.
public struct AthleteTile: Hashable, Sendable, Identifiable {
    public var id: String { label }
    public var label: String
    public var value: String
    public var unit: String
    public var hint: String?

    public init(label: String, value: String, unit: String = "", hint: String? = nil) {
        self.label = label; self.value = value; self.unit = unit; self.hint = hint
    }
}

public struct WeeklyTotals: Hashable, Sendable {
    public var sec: Double = 0
    public var distanceM: Double = 0
    public var count: Int = 0
    public var elevationM: Double = 0

    /// Sum of done totals over `weeks`, all sports or one.
    public init(_ weeks: [WeekSummary], sport: Sport? = nil) {
        for w in weeks {
            for s in w.bySport where sport == nil || s.sport == sport {
                sec += s.doneSec
                distanceM += s.doneDistanceM
                count += s.doneCount
                elevationM += s.elevationGainM
            }
        }
    }
}

public enum AthleteModels {
    /// The sports actually done in the last 52 weeks, most time first (the sport tabs after "All").
    public static func sports(_ weeks: [WeekSummary]) -> [Sport] {
        var t: [Sport: Double] = [:]
        var order: [Sport] = []
        for w in weeks.suffix(52) {
            for s in w.bySport where s.doneCount > 0 && s.sport != .unknown {
                if t[s.sport] == nil { order.append(s.sport) }
                t[s.sport, default: 0] += s.doneSec
            }
        }
        // stable: ties keep first-seen order
        return order.enumerated().sorted { a, b in
            let ta = t[a.element] ?? 0, tb = t[b.element] ?? 0
            return ta != tb ? ta > tb : a.offset < b.offset
        }.map(\.element)
    }

    /// Weeks that have started by `today` (the server's list may include the current week only).
    public static func done(_ weeks: [WeekSummary], today: LocalDate) -> [WeekSummary] {
        weeks.filter { $0.startDate <= today }
    }

    /// "2026"
    public static func year(_ today: LocalDate) -> String { String(today.prefix(4)) }

    /// Distance in km/mi with no decimals: (value, unit).
    static func wholeDistance(_ m: Double, units: UnitSystem) -> (String, String) {
        let per = units == .imperial ? Format.metresPerMile : 1000
        return (Format.number(m / per), units == .imperial ? "mi" : "km")
    }

    static func elevation(_ m: Double, units: UnitSystem) -> (String, String) {
        units == .imperial ? (Format.number(m / Format.metresPerFoot), "ft") : (Format.number(m), "m")
    }

    /// "21 Nov", with the year when it is not this year ("21 Nov 2025").
    public static func dayText(_ date: LocalDate, today: LocalDate) -> String {
        date.prefix(4) == today.prefix(4) ? Format.dayMonth(date) : "\(Format.dayMonth(date)) \(date.prefix(4))"
    }
}

// MARK: - Header

public struct AthleteHeaderModel: Hashable, Sendable {
    /// "AL"; "·" without a name
    public var initials: String
    /// the name, or "You"
    public var name: String
    /// "38 years · Male · 72.6 kg · Training here since Nov 2025"
    public var facts: String

    public init(settings: AthleteSettings?, weightKg: Double?, weeks: [WeekSummary], today: LocalDate, units: UnitSystem) {
        let n = (settings?.name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let ini = n.split(whereSeparator: \.isWhitespace).prefix(2).compactMap { $0.first.map { String($0).uppercased() } }.joined()
        initials = ini.isEmpty ? "\u{00B7}" : ini
        name = n.isEmpty ? "You" : n
        var f: [String] = []
        if let by = settings?.birthYear, let y = Int(today.prefix(4)), y - by > 0 { f.append("\(y - by) years") }
        switch settings?.sex {
        case .male?: f.append("Male")
        case .female?: f.append("Female")
        default: break
        }
        if let w = weightKg { f.append(Format.weight(w, units: units)) }
        if let first = weeks.first(where: { $0.bySport.contains { $0.doneCount > 0 } }), let d = Day(first.startDate) {
            f.append("Training here since \(Format.monthsShort[d.month - 1]) \(d.year)")
        }
        facts = f.joined(separator: Format.dot)
    }

    /// The athlete's weight from any sport's thresholds.
    public static func weight(_ th: CurrentThresholds?) -> Double? {
        guard let th else { return nil }
        for s in Sport.knownCases { if let w = th.sports[s.rawValue]?.weightKg { return w } }
        return th.sports.values.compactMap(\.weightKg).first
    }
}

// MARK: - Overview (All)

public struct SportShare: Hashable, Sendable, Identifiable {
    public var id: Sport { sport }
    public var sport: Sport
    public var seconds: Double
    /// share of the total, 0…1
    public var fraction: Double
    /// "52h"
    public var text: String
}

public struct AthleteOverviewModel: Hashable, Sendable {
    /// "2026 so far"
    public var title: String
    /// "196 sessions · last 4 weeks 7h 40m a week on average."
    public var description: String
    public var tiles: [AthleteTile]
    /// time per sport this year (shown with more than one sport)
    public var mix: [SportShare]
    /// Fitness, Fatigue, Form of the latest week
    public var fitness: [AthleteTile]

    public init(weeks: [WeekSummary], sports: [Sport], today: LocalDate, units: UnitSystem) {
        let year = AthleteModels.year(today)
        let done = AthleteModels.done(weeks, today: today)
        let thisYear = done.filter { $0.endDate.prefix(4) == year }
        let y = WeeklyTotals(thisYear)
        let last4 = WeeklyTotals(Array(done.suffix(4)))
        title = "\(year) so far"
        description = "\(y.count) session\(y.count == 1 ? "" : "s")\(Format.dot)last 4 weeks \(Format.duration(last4.sec / 4, style: .short)) a week on average."
        let d = AthleteModels.wholeDistance(y.distanceM, units: units)
        let e = AthleteModels.elevation(y.elevationM, units: units)
        tiles = [
            AthleteTile(label: "Time", value: Format.number(y.sec / 3600), unit: "h"),
            AthleteTile(label: "Distance", value: d.0, unit: d.1),
            AthleteTile(label: "Sessions", value: Format.number(Double(y.count))),
            AthleteTile(label: "Elevation", value: e.0, unit: e.1),
        ]
        let secs = sports.map { ($0, WeeklyTotals(thisYear, sport: $0).sec) }.filter { $0.1 > 0 }
        let total = secs.reduce(0) { $0 + $1.1 }
        mix = secs.count > 1 ? secs.map { SportShare(sport: $0.0, seconds: $0.1, fraction: total > 0 ? $0.1 / total : 0,
                                                     text: Format.duration($0.1, style: .short)) } : []
        if let now = done.last {
            let hint = now.form < -20 ? "Deep in a block" : now.form > 5 ? "Fresh" : "Training"
            fitness = [
                AthleteTile(label: "Fitness", value: Format.fitness(now.fitness), hint: "Chronic load (42 days)"),
                AthleteTile(label: "Fatigue", value: Format.fitness(now.fatigue), hint: "Acute load (7 days)"),
                AthleteTile(label: "Form", value: Format.form(now.form), hint: hint),
            ]
        } else {
            fitness = []
        }
    }
}

// MARK: - Thresholds

public struct ThresholdsModel: Hashable, Sendable {
    public var tiles: [AthleteTile]
    /// "Effective 1 Dec. They set your zones and load."
    public var description: String?

    /// `sport` nil = all (the bike snapshot, every kind but row/sport-specific filters off).
    public init(thresholds: CurrentThresholds?, sport: Sport?, units: UnitSystem) {
        let snap = thresholds?.sports[(sport ?? .bike).rawValue] ?? ThresholdSnapshot()
        tiles = ThresholdsModel.tiles(snap, sport: sport, units: units)
        description = thresholds.map { "Effective \(Format.dayMonth($0.date)). They set your zones and load." }
    }

    public static func tiles(_ th: ThresholdSnapshot, sport: Sport?, units: UnitSystem) -> [AthleteTile] {
        func want(_ s: Sport) -> Bool { sport == nil || sport == s }
        var out: [AthleteTile] = []
        if want(.bike), let ftp = th.ftp {
            out.append(AthleteTile(label: "FTP", value: Format.number(ftp), unit: "W",
                                   hint: th.weightKg.map { "\(Format.number(ftp / $0, decimals: 2)) W/kg" }))
        }
        if want(.run), let v = th.runThresholdMps {
            let p = Format.paceParts(v, sport: .run, units: units)
            out.append(AthleteTile(label: "Threshold pace", value: p.value, unit: p.unit))
        }
        if want(.swim), let v = th.swimCssMps {
            let p = Format.paceParts(v, sport: .swim, units: units)
            out.append(AthleteTile(label: "CSS", value: p.value, unit: p.unit))
        }
        if want(.row), let w = th.rowThresholdW { out.append(AthleteTile(label: "Threshold power", value: Format.number(w), unit: "W")) }
        if let v = th.lthr { out.append(AthleteTile(label: "Threshold HR", value: Format.number(v), unit: "bpm")) }
        if let v = th.hrMax { out.append(AthleteTile(label: "Max HR", value: Format.number(v), unit: "bpm")) }
        if sport == nil, let v = th.hrRest { out.append(AthleteTile(label: "Resting HR", value: Format.number(v), unit: "bpm")) }
        return out
    }
}

// MARK: - One sport

public struct SportWeekBar: Hashable, Sendable, Identifiable {
    public var id: IsoWeek { isoWeek }
    public var isoWeek: IsoWeek
    /// "16 Nov"
    public var label: String
    public var value: Double
    /// "42 km" / "5:30 h"
    public var valueText: String
    public var isCurrent: Bool
}

public struct AthleteSportModel: Hashable, Sendable {
    public var sport: Sport
    /// "Run in 2026"
    public var title: String
    /// "Last 4 weeks: 12 sessions · 9h 40m · 112 km"
    public var description: String
    public var tiles: [AthleteTile]
    /// up to the last 26 weeks of this sport (at least 8)
    public var volume: [SportWeekBar]
    /// "Distance per week (km). Tap a week to review it."
    public var volumeCaption: String
    public var volumeTicks: [ChartTick]
    public var volumeDomain: ClosedRange<Double>
    /// the weeks that carry an x-axis label (about four)
    public var labelledWeeks: [IsoWeek]

    public init(sport: Sport, weeks: [WeekSummary], today: LocalDate, units: UnitSystem) {
        self.sport = sport
        let year = AthleteModels.year(today)
        let done = AthleteModels.done(weeks, today: today)
        let y = WeeklyTotals(done.filter { $0.endDate.prefix(4) == year }, sport: sport)
        let l4 = WeeklyTotals(Array(done.suffix(4)), sport: sport)
        let hasDist = sport.style.hasDistance
        title = "\(sport.label) in \(year)"
        var desc = "Last 4 weeks: \(l4.count) session\(l4.count == 1 ? "" : "s")\(Format.dot)\(Format.duration(l4.sec, style: .short))"
        if hasDist && l4.distanceM > 0 { desc += Format.dot + AthleteSportModel.distance(l4.distanceM, sport: sport, units: units) }
        description = desc
        var t = [
            AthleteTile(label: "Sessions", value: Format.number(Double(y.count))),
            AthleteTile(label: "Time", value: Format.number(y.sec / 3600), unit: "h"),
        ]
        if hasDist {
            let u = Format.distanceUnit(sport: sport, units: units)
            t.append(AthleteTile(label: "Distance", value: Format.number(y.distanceM / u.metresPer), unit: u.unit))
            let e = AthleteModels.elevation(y.elevationM, units: units)
            t.append(AthleteTile(label: "Elevation", value: e.0, unit: e.1))
        }
        tiles = t
        // the last 26 weeks, from the first week with this sport (but at least 8 weeks)
        let recent = Array(weeks.suffix(26))
        let first = recent.firstIndex { $0.bySport.contains { $0.sport == sport && $0.doneCount > 0 } } ?? 0
        let start = max(0, min(first, recent.count - 8))
        let u = Format.distanceUnit(sport: sport, units: units)
        volume = recent[start...].map { w in
            let s = w.bySport.first { $0.sport == sport }
            let v = hasDist ? (s?.doneDistanceM ?? 0) / u.metresPer : (s?.doneSec ?? 0) / 3600
            let text = hasDist ? Format.number(v, decimals: v < 10 && v > 0 ? 1 : 0, trim: true) + Format.unitSpace + u.unit
                               : Format.duration((s?.doneSec ?? 0), style: .clock) + Format.unitSpace + "h"
            return SportWeekBar(isoWeek: w.isoWeek, label: Format.dayMonth(w.startDate), value: v, valueText: text,
                             isCurrent: w.startDate <= today && today <= w.endDate)
        }
        volumeCaption = hasDist ? "Distance per week (\(u.unit)). Tap a week to review it." : "Hours per week. Tap a week to review it."
        let hi = max(volume.map(\.value).max() ?? 0, 1)
        volumeDomain = 0...(hi * 1.1)
        volumeTicks = ChartMath.niceTicks(lo: 0, hi: hi, maxCount: 3).map {
            ChartTick(value: $0, label: hasDist ? Format.number($0) : Format.number($0, decimals: 1, trim: true) + "h")
        }
        let stride = max(1, Int((Double(volume.count) / 4).rounded(.up)))
        var labelled: [IsoWeek] = []
        var i = volume.count - 1
        while i >= 0 { labelled.append(volume[i].isoWeek); i -= stride }
        labelledWeeks = labelled.reversed()
    }

    public func bar(_ week: IsoWeek?) -> SportWeekBar? { volume.first { $0.isoWeek == week } }

    /// The in-chart label of a selected week: "36 km" and "Week of 16 Nov" / "This week".
    public func scrubLabel(week: IsoWeek?) -> ChartScrubLabel? {
        guard let i = volume.firstIndex(where: { $0.isoWeek == week }) else { return nil }
        let b = volume[i]
        return ChartScrubLabel(x: Double(i), items: [ChartScrubLabel.Item(value: b.valueText)],
                               position: b.isCurrent ? "This week" : "Week of \(b.label)", plotY: b.value)
    }

    static func distance(_ m: Double, sport: Sport, units: UnitSystem) -> String {
        let u = Format.distanceUnit(sport: sport, units: units)
        return Format.number(m / u.metresPer) + Format.unitSpace + u.unit
    }
}

// MARK: - Records

public struct RecordRow: Hashable, Sendable, Identifiable {
    public var id: String
    /// "5 s", "20 min", "5 km", "Half"
    public var label: String
    /// "1,024 W" / "19:58"
    public var best: String
    /// "4:00 /km · 21 Nov"
    public var detail: String
    public var activityId: String?
    /// the comparison column ("—" when none)
    public var other: String
}

/// Best power per duration (bike, row) or fastest time per distance, for one range against another.
public struct RecordsModel: Hashable, Sendable {
    public var isPower: Bool
    /// "Best average power for each duration." / "Fastest time over each distance."
    public var description: String
    /// "Duration" / "Distance"
    public var firstColumn: String
    public var rows: [RecordRow]

    public static let powerDurations: [Double] = [5, 60, 300, 1200, 3600]

    /// "5 s", "1 min", "20 min", "1 h"
    public static func durationLabel(_ s: Double) -> String {
        if s < 60 { return "\(Format.number(s)) s" }
        if s < 3600 { return "\(Format.number(s / 60, decimals: 1, trim: true)) min" }
        return "\(Format.number(s / 3600, decimals: 1, trim: true)) h"
    }

    /// "Half", "Marathon", "Mile", "400 m", "5 km", "1.5 km"
    public static func effortLabel(_ m: Double, sport: Sport, units: UnitSystem, mileWord: String = "Mile") -> String {
        if abs(m - 21097.5) < 1 { return "Half" }
        if abs(m - 42195) < 1 { return "Marathon" }
        if abs(m - 1609.344) < 1 { return mileWord }
        if m < 1000 || sport == .swim || sport == .row { return "\(Format.number(m)) m" }
        let u = Format.distanceUnit(sport: sport, units: units)
        let dec = m.truncatingRemainder(dividingBy: 1000) == 0 ? 0 : 1
        return Format.number(m / u.metresPer, decimals: dec) + Format.unitSpace + u.unit
    }

    /// `range` gives the bests, `other` the comparison column; nil when there is nothing to show.
    public init?(sport: Sport, range: PeakRange?, other: PeakRange?, today: LocalDate, units: UnitSystem) {
        let power = (sport == .bike || sport == .row) && !(range?.power ?? []).isEmpty
        isPower = power
        description = power ? "Best average power for each duration." : "Fastest time over each distance."
        firstColumn = power ? "Duration" : "Distance"
        if power {
            let curve = range?.power ?? []
            rows = RecordsModel.powerDurations.compactMap { d in
                guard let b = curve.first(where: { $0.durationSec == d }) else { return nil }
                let r = other?.power?.first { $0.durationSec == d }
                return RecordRow(id: "\(Int(d))", label: RecordsModel.durationLabel(d), best: Format.power(b.value.rounded()),
                                 detail: b.date.map { AthleteModels.dayText($0, today: today) } ?? "",
                                 activityId: b.activityId, other: r.map { Format.power($0.value.rounded()) } ?? Format.placeholder)
            }
        } else {
            rows = (range?.efforts ?? []).map { e in
                let r = other?.efforts?.first { abs($0.distanceM - e.distanceM) < 1 }
                let pace = Format.pace(e.distanceM / e.timeSec, sport: sport, units: units)
                return RecordRow(id: "\(e.distanceM)", label: RecordsModel.effortLabel(e.distanceM, sport: sport, units: units),
                                 best: Format.duration(e.timeSec, style: .hms),
                                 detail: [pace, AthleteModels.dayText(e.date, today: today)].joined(separator: Format.dot),
                                 activityId: e.activityId, other: r.map { Format.duration($0.timeSec, style: .hms) } ?? Format.placeholder)
            }
        }
        if rows.isEmpty { return nil }
    }
}

// MARK: - Peak ranges

/// The period choices of the profiles and Trends → Peaks.
public enum PeakPeriod: String, CaseIterable, Hashable, Sendable, Identifiable {
    case sixWeeks = "42d"
    case ninetyDays = "90d"
    case season
    case all

    public var id: String { rawValue }
    public var label: String {
        switch self {
        case .sixWeeks: return "6 wk"
        case .ninetyDays: return "90 d"
        case .season: return "Season"
        case .all: return "All-time"
        }
    }

    public static var keys: [String] { allCases.map(\.rawValue) }
}

extension PeaksTrend {
    public func range(_ key: String) -> PeakRange? { ranges.first { $0.key == key } }
}

extension PeakRange {
    /// The power curve as plain points.
    public var powerCurve: [DurationValue] { (power ?? []).map { DurationValue(durationSec: $0.durationSec, value: $0.value) } }
}

/// The last `n` calendar months as "YYYY-MM", newest first.
public func lastMonths(_ today: LocalDate, _ n: Int) -> [String] {
    guard let t = Day(today) else { return [] }
    var y = t.year, m = t.month
    var out: [String] = []
    for _ in 0..<max(0, n) {
        out.append("\(y)-\(m < 10 ? "0" : "")\(m)")
        m -= 1
        if m == 0 { m = 12; y -= 1 }
    }
    return out
}
