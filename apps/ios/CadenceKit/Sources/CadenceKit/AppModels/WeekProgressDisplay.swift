import Foundation

// "This week" vs the same point last week (Strava-style): the Today bar, its detail sheet and the
// This week widget all lay out these view-models. Deltas always carry an arrow AND a sign word for
// VoiceOver, so colour is never the only signal.

// MARK: - Delta formatting

/// One "▲ 12%" change against the same point last week.
public struct WeekDelta: Hashable, Sendable {
    /// nil when there is nothing to compare (last week had none of it). `DeltaDirection` is shared
    /// with the activity compare deltas.
    public var direction: DeltaDirection?
    /// "▲ 12%", "▼ 8%", "±0%", "—"
    public var text: String
    /// "12%", "8%", "0%", "—" (for a chip that draws its own arrow)
    public var magnitudeText: String
    /// SF Symbol for the arrow; nil when there is nothing to compare
    public var symbol: String?
    /// "up 12 percent versus this time last week"
    public var accessibilityText: String

    public init(percent: Double?, reference: String = WeekDelta.defaultReference) {
        direction = WeekDelta.direction(percent)
        text = Format.deltaPercent(percent)
        magnitudeText = Format.deltaMagnitude(percent)
        switch direction {
        case .up: symbol = "arrowtriangle.up.fill"
        case .down: symbol = "arrowtriangle.down.fill"
        case .flat: symbol = "equal"
        case nil: symbol = nil
        }
        accessibilityText = SpokenText.deltaPercent(percent, reference: reference)
    }

    public static let defaultReference = "this time last week"

    /// Whole-percent rounding decides the direction: +0.4 % reads as flat.
    static func direction(_ percent: Double?) -> DeltaDirection? {
        guard let p = percent, p.isFinite else { return nil }
        let r = Int(p.rounded())
        return r > 0 ? .up : r < 0 ? .down : .flat
    }
}

/// "+2" sessions against the same point last week.
public struct CountDelta: Hashable, Sendable {
    public var direction: DeltaDirection
    /// "+2", "−1", "±0"
    public var text: String
    /// "2 more than this time last week"
    public var accessibilityText: String

    public init(_ delta: Int, noun: String = "session", reference: String = WeekDelta.defaultReference) {
        direction = delta > 0 ? .up : delta < 0 ? .down : .flat
        text = delta == 0 ? "\u{00B1}0" : (delta > 0 ? "+\(delta)" : Format.minus + "\(-delta)")
        accessibilityText = SpokenText.countDelta(delta, noun: noun, reference: reference)
    }
}

extension Format {
    /// Percent change (12.5 = +12.5 %) as "▲ 13%" / "▼ 8%" / "±0%"; nil → "—". Whole percent;
    /// changes of 1000 % or more read "▲ 999+%".
    public static func deltaPercent(_ percent: Double?) -> String {
        switch WeekDelta.direction(percent) {
        case nil: return placeholder
        case .flat?: return "\u{00B1}0%"
        case .up?: return "\u{25B2} " + deltaMagnitude(percent)
        case .down?: return "\u{25BC} " + deltaMagnitude(percent)
        }
    }

    /// "13%", "8%", "0%", "999+%"; nil → "—".
    public static func deltaMagnitude(_ percent: Double?) -> String {
        guard let p = percent, p.isFinite else { return placeholder }
        let r = abs(Int(p.rounded()))
        return r > 999 ? "999+%" : "\(r)%"
    }
}

extension SpokenText {
    /// "up 12 percent versus this time last week", "down 8 percent …", "same as this time last week",
    /// nil → "nothing to compare with this time last week".
    public static func deltaPercent(_ percent: Double?, reference: String = WeekDelta.defaultReference) -> String {
        guard let p = percent, p.isFinite else { return "nothing to compare with \(reference)" }
        let r = Int(p.rounded())
        if r == 0 { return "same as \(reference)" }
        let n = abs(r) > 999 ? "more than 999" : "\(abs(r))"
        return (r > 0 ? "up " : "down ") + n + " percent versus " + reference
    }

    /// "2 more than this time last week", "1 fewer than …", "same number as …"
    public static func countDelta(_ delta: Int, noun: String = "session", reference: String = WeekDelta.defaultReference) -> String {
        if delta == 0 { return "same number as \(reference)" }
        return "\(abs(delta)) \(delta > 0 ? "more" : "fewer") than \(reference)"
    }

    /// "42.3 kilometres", "1 mile", "2,500 metres"
    public static func distance(_ parts: Format.Parts) -> String {
        let one = parts.value == "1" || parts.value == "1.0"
        switch parts.unit {
        case "km": return parts.value + (one ? " kilometre" : " kilometres")
        case "mi": return parts.value + (one ? " mile" : " miles")
        case "m": return parts.value + (one ? " metre" : " metres")
        case "yd": return parts.value + (one ? " yard" : " yards")
        default: return parts.joined
        }
    }
}

// MARK: - Rolling a cached value forward

extension WeekProgress {
    /// The value as seen on `today`: unchanged within its week (dayIndex follows the day), rolled
    /// into the next week when a cached value outlives its week (current = nothing yet, last week =
    /// this value's days up to the same weekday), nil when it is older than that.
    public func resolved(today: LocalDate) -> WeekProgress? {
        guard let start = Day(weekStart), let t = Day(today) else { return self }
        let offset = start.days(until: t)
        if offset < 0 { return self }
        if offset <= 6 {
            var p = self
            p.dayIndex = max(dayIndex, offset)
            return p
        }
        guard offset <= 13, days.count == 7 else { return nil }
        let newStart = start.adding(days: 7)
        let idx = offset - 7
        let toDate = days.prefix(idx + 1)
        let prev = WeekTotals(distanceM: toDate.reduce(0) { $0 + $1.distanceM }, movingSec: toDate.reduce(0) { $0 + $1.movingSec },
                              sessions: toDate.reduce(0) { $0 + $1.sessions })
        let newDays = (0..<7).map { WeekProgressDay(date: newStart.adding(days: $0).string) }
        // elevation / load of last week to date are unknown here: leave them out of the comparison
        var change = WeekChange.between(.zero, prev)
        change.elevationPct = nil
        change.loadPct = nil
        return WeekProgress(asOf: t.string + "T00:00:00", weekStart: newStart.string, weekEnd: newStart.adding(days: 6).string,
                            dayIndex: idx, current: .zero, previousToDate: prev, previousFull: current, change: change,
                            days: newDays, previousDays: days, planned: WeekPlannedRemaining(), bySport: [])
    }
}

// MARK: - Summary (bar + widget)

public enum WeekProgressMetric: String, Hashable, Sendable {
    case distance, time
}

/// One day bar of the seven-day strip.
public struct WeekProgressBar: Hashable, Sendable, Identifiable {
    public var id: LocalDate { date }
    public var date: LocalDate
    /// "M"
    public var initial: String
    /// distance (display units) or hours, per `WeekProgressSummary.metric`
    public var value: Double
    /// 0…1 of the largest day of both weeks
    public var fraction: Double
    /// last week's same weekday, 0…1 on the same scale
    public var previousFraction: Double
    public var isToday: Bool
    public var isFuture: Bool
    /// "Monday, 12.4 kilometres"
    public var accessibilityLabel: String
}

public struct WeekProgressSummary: Hashable, Sendable {
    /// "This week"
    public var title: String
    /// "7–13 Dec"
    public var rangeText: String
    /// "vs same time last week" (or why there is no comparison)
    public var comparisonText: String
    /// nil when neither week has any distance (strength-only weeks): lead with time then
    public var distance: Format.Parts?
    public var distanceDelta: WeekDelta
    /// "5h 12m"
    public var timeText: String
    public var timeDelta: WeekDelta
    /// nil when unknown (widget fallback without `weekProgress`)
    public var sessions: Int?
    /// "6 sessions"
    public var sessionsText: String?
    public var sessionsDelta: CountDelta?
    public var metric: WeekProgressMetric
    public var bars: [WeekProgressBar]
    /// false when built from the snapshot's plan week only (older server): no deltas
    public var hasComparison: Bool
    public var accessibilityLabel: String

    /// Leading figure: distance when there is any, else time.
    public var leadText: String { distance?.joined ?? timeText }
    public var leadDelta: WeekDelta { distance != nil ? distanceDelta : timeDelta }
}

extension WeekProgressSummary {
    public init(_ p: WeekProgress, units: UnitSystem, today: LocalDate? = nil) {
        let todayDate = today ?? String(p.asOf.prefix(10))
        let hasDistance = p.current.distanceM > 0 || p.previousToDate.distanceM > 0 || p.previousFull.distanceM > 0
        let metric: WeekProgressMetric = hasDistance ? .distance : .time
        let distance = hasDistance ? Format.distanceParts(p.current.distanceM, sport: .run, units: units) : nil
        let distanceDelta = WeekDelta(percent: p.change.distancePct)
        let timeText = WeekProgressSummary.time(p.current.movingSec)
        let timeDelta = WeekDelta(percent: p.change.movingPct)
        let sessionsDelta = CountDelta(p.change.sessionsDelta)

        let comparison: String
        if p.previousToDate.sessions == 0 && p.previousToDate.movingSec == 0 {
            comparison = p.previousFull.sessions == 0 ? "Nothing last week to compare with" : "Nothing by this time last week"
        } else {
            comparison = "vs same time last week"
        }

        var spoken = ["This week"]
        if let distance { spoken.append(SpokenText.distance(distance) + ", " + distanceDelta.accessibilityText) }
        spoken.append((p.current.movingSec > 0 ? SpokenText.duration(p.current.movingSec) : "no time yet") + ", " + timeDelta.accessibilityText)
        spoken.append(WeekProgressSummary.sessionsWord(p.current.sessions) + ", " + sessionsDelta.accessibilityText)

        self.init(title: "This week",
                  rangeText: Day(p.weekStart).map { Format.weekRange(from: $0) } ?? Format.placeholder,
                  comparisonText: comparison,
                  distance: distance, distanceDelta: distanceDelta,
                  timeText: timeText, timeDelta: timeDelta,
                  sessions: p.current.sessions, sessionsText: WeekProgressSummary.sessionsWord(p.current.sessions),
                  sessionsDelta: sessionsDelta,
                  metric: metric,
                  bars: WeekProgressSummary.bars(p.days, previous: p.previousDays, metric: metric, units: units, today: todayDate),
                  hasComparison: true,
                  accessibilityLabel: spoken.joined(separator: ". "))
    }

    /// Without `weekProgress` (older server): this week's done time from the plan week, no deltas.
    public init(planWeek w: SnapshotWeek, today: LocalDate) {
        let none = WeekDelta(percent: nil)
        let days = w.days.map { WeekProgressDay(date: $0.date, movingSec: $0.doneSec) }
        let start = w.days.first.flatMap { Day($0.date) }
        self.init(title: "This week",
                  rangeText: start.map { Format.weekRange(from: $0) } ?? Format.weekLabel(w.isoWeek),
                  comparisonText: "Open Hermes to compare with last week",
                  distance: nil, distanceDelta: none,
                  timeText: WeekProgressSummary.time(w.doneSec), timeDelta: none,
                  sessions: nil, sessionsText: nil, sessionsDelta: nil,
                  metric: .time,
                  bars: WeekProgressSummary.bars(days, previous: [], metric: .time, units: .metric, today: today),
                  hasComparison: false,
                  accessibilityLabel: "This week: " + (w.doneSec > 0 ? SpokenText.duration(w.doneSec) : "no training yet"))
    }

    /// "5h 12m", "45m", "0m"
    static func time(_ seconds: Double) -> String {
        seconds > 0 ? Format.duration(seconds, style: .short) : "0m"
    }

    static func sessionsWord(_ n: Int) -> String { "\(n) session\(n == 1 ? "" : "s")" }

    static func barValue(_ d: WeekProgressDay, metric: WeekProgressMetric, units: UnitSystem) -> Double {
        switch metric {
        case .distance: return d.distanceM / (units == .imperial ? Format.metresPerMile : 1000)
        case .time: return d.movingSec / 3600
        }
    }

    static func bars(_ days: [WeekProgressDay], previous: [WeekProgressDay], metric: WeekProgressMetric,
                     units: UnitSystem, today: LocalDate) -> [WeekProgressBar] {
        let values = days.map { barValue($0, metric: metric, units: units) }
        let prev = previous.map { barValue($0, metric: metric, units: units) }
        let top = max(values.max() ?? 0, prev.max() ?? 0)
        func frac(_ v: Double) -> Double { top > 0 ? min(1, max(0, v / top)) : 0 }
        return days.enumerated().map { i, d in
            let spoken: String
            switch metric {
            case .distance:
                spoken = d.distanceM > 0 ? SpokenText.distance(Format.distanceParts(d.distanceM, sport: .run, units: units)) : "nothing"
            case .time:
                spoken = d.movingSec > 0 ? SpokenText.duration(d.movingSec) : "nothing"
            }
            let isToday = d.date == today
            return WeekProgressBar(date: d.date, initial: Format.weekdayInitial(d.date), value: values[i], fraction: frac(values[i]),
                                   previousFraction: i < prev.count ? frac(prev[i]) : 0,
                                   isToday: isToday, isFuture: d.date > today,
                                   accessibilityLabel: WidgetModels.weekdayLong(d.date) + (isToday ? ", today" : "") + ", " + spoken)
        }
    }
}

// MARK: - Detail sheet

public struct WeekProgressDetail: Hashable, Sendable {
    public struct SportRow: Hashable, Sendable, Identifiable {
        public var id: String { sport.rawValue }
        public var sport: Sport
        /// "Run"
        public var label: String
        /// "32.1 km" (or time when the sport has no distance)
        public var valueText: String
        /// "3 sessions · 2h 50m"
        public var detailText: String
        public var delta: WeekDelta
        public var accessibilityLabel: String
    }

    /// One point of a cumulative line: x is days since the week start (0 = start, 7 = end).
    public struct Point: Hashable, Sendable, Identifiable {
        public var id: Double { x }
        public var x: Double
        public var value: Double
    }

    public var summary: WeekProgressSummary
    /// this week vs last week to date (Time, Distance, Elevation, Sessions, Load): the same rows and
    /// view as the week page's "vs last week"; nil when both are empty
    public var comparison: WeekComparison?
    public var sports: [SportRow]
    /// cumulative distance (display units) or hours
    public var current: [Point]
    public var previous: [Point]
    /// y axis of the cumulative chart (0 … a tick above both lines), ≤ 3 labelled gridlines
    public var chartDomain: ClosedRange<Double>
    public var chartTicks: [ChartTick]
    /// per-day values, this week / last week (display units), and their y axis
    public var dailyCurrent: [Double]
    public var dailyPrevious: [Double]
    public var dailyDomain: ClosedRange<Double>
    public var dailyTicks: [ChartTick]
    /// "km", "mi" or "h"
    public var chartUnit: String
    /// "Distance" / "Time"
    public var chartTitle: String
    /// "M", "T", … for x = 0.5 … 6.5
    public var dayInitials: [String]
    /// "Last week by now 37.8 km · all of last week 61.2 km"
    public var chartCaption: String
    /// "2 sessions · 1h 45m · 18 km still planned" / nil when nothing is left
    public var remainingText: String?
    /// "Up to Sun 09:30 in both weeks"
    public var asOfText: String
    public var chartAccessibilityLabel: String
}

extension WeekProgressDetail {
    public init(_ p: WeekProgress, units: UnitSystem, today: LocalDate? = nil) {
        let summary = WeekProgressSummary(p, units: units, today: today)
        func dist(_ m: Double) -> String { Format.distance(m, sport: .run, units: units) }
        func time(_ s: Double) -> String { WeekProgressSummary.time(s) }

        let sports = p.bySport.filter { $0.sport != .unknown }.map { s -> SportRow in
            let usesDistance = s.current.distanceM > 0 || s.previousToDate.distanceM > 0
            let value = usesDistance ? Format.distance(s.current.distanceM, sport: s.sport, units: units) : time(s.current.movingSec)
            let delta = WeekDelta(percent: usesDistance ? s.change.distancePct : s.change.movingPct)
            var detail = [WeekProgressSummary.sessionsWord(s.current.sessions)]
            if usesDistance && s.current.movingSec > 0 { detail.append(time(s.current.movingSec)) }
            let spokenValue = usesDistance
                ? SpokenText.distance(Format.distanceParts(s.current.distanceM, sport: s.sport, units: units))
                : (s.current.movingSec > 0 ? SpokenText.duration(s.current.movingSec) : "nothing yet")
            return SportRow(sport: s.sport, label: s.sport.label, valueText: value, detailText: detail.joined(separator: Format.dot),
                            delta: delta,
                            accessibilityLabel: "\(s.sport.label): \(spokenValue), \(WeekProgressSummary.sessionsWord(s.current.sessions)), \(delta.accessibilityText)")
        }

        // cumulative lines; this week stops at today (the partial day counts at its end)
        let metric = summary.metric
        func cumulative(_ days: [WeekProgressDay], through last: Int) -> [Point] {
            var out = [Point(x: 0, value: 0)]
            var sum = 0.0
            for (i, d) in days.prefix(last + 1).enumerated() {
                sum += WeekProgressSummary.barValue(d, metric: metric, units: units)
                out.append(Point(x: Double(i + 1), value: sum))
            }
            return out
        }
        let current = cumulative(p.days, through: min(p.dayIndex, max(0, p.days.count - 1)))
        let previous = cumulative(p.previousDays, through: 6)
        let unit = metric == .time ? "h" : (units == .imperial ? "mi" : "km")
        // 0 plus at most three labelled gridlines at a nice step; the domain ends a little above the
        // data (a cumulative line of 155 km labels 50/100/150, not 100/200 over an empty half)
        func axis(_ top: Double) -> (ClosedRange<Double>, [ChartTick]) {
            let hi = max(top, metric == .time ? 1 : 5)
            var step = ChartMath.niceStep(hi / 6)
            while (hi / step).rounded(.down) > 3 { step = ChartMath.niceStep(step * 1.01) }
            let n = Int((hi / step + 1e-9).rounded(.down))
            let ticks = (0...max(1, n)).map { Double($0) * step }
            let domain = 0...max(hi * 1.06, ticks.last ?? hi)
            return (domain, ticks.map { ChartTick(value: $0, label: Format.number($0, decimals: 1, trim: true)) })
        }
        let cumAxis = axis(max(current.last?.value ?? 0, previous.last?.value ?? 0))
        let dailyCurrent = p.days.map { WeekProgressSummary.barValue($0, metric: metric, units: units) }
        let dailyPrevious = p.previousDays.map { WeekProgressSummary.barValue($0, metric: metric, units: units) }
        let dailyAxis = axis(max(dailyCurrent.max() ?? 0, dailyPrevious.max() ?? 0))
        let prevByNow = metric == .distance ? dist(p.previousToDate.distanceM) : time(p.previousToDate.movingSec)
        let prevFull = metric == .distance ? dist(p.previousFull.distanceM) : time(p.previousFull.movingSec)

        var remaining: String? = nil
        if p.planned.remainingSessions > 0 {
            var parts = [WeekProgressSummary.sessionsWord(p.planned.remainingSessions)]
            if p.planned.remainingSec > 0 { parts.append(time(p.planned.remainingSec)) }
            if let m = p.planned.remainingDistanceM, m > 0 { parts.append(dist(m)) }
            remaining = parts.joined(separator: Format.dot) + " still planned"
        }

        let asOfDate = String(p.asOf.prefix(10))
        let clock = p.asOf.count >= 16 ? String(p.asOf.dropFirst(11).prefix(5)) : ""
        let asOfText = "Last week counted up to " + Format.weekdayShort(asOfDate) + (clock.isEmpty || clock == "00:00" ? "" : " " + clock)

        let curLead = metric == .distance ? (summary.distance.map(SpokenText.distance) ?? "") : SpokenText.duration(p.current.movingSec)
        self.init(summary: summary, comparison: WeekComparison(progress: p, units: units), sports: sports, current: current, previous: previous,
                  chartDomain: cumAxis.0, chartTicks: cumAxis.1, dailyCurrent: dailyCurrent, dailyPrevious: dailyPrevious,
                  dailyDomain: dailyAxis.0, dailyTicks: dailyAxis.1, chartUnit: unit,
                  chartTitle: metric == .distance ? "Distance" : "Time",
                  dayInitials: p.days.map { Format.weekdayInitial($0.date) },
                  chartCaption: "Last week by now \(prevByNow)\(Format.dot)all of last week \(prevFull)",
                  remainingText: remaining,
                  asOfText: asOfText,
                  chartAccessibilityLabel: "Cumulative \(metric == .distance ? "distance" : "time"): this week \(curLead.isEmpty ? "nothing yet" : curLead), last week by now \(prevByNow), all of last week \(prevFull)")
    }
}

// MARK: - Widget

extension WidgetModels {
    /// The This week widget: `weekProgress` from the snapshot (rolled forward when the snapshot
    /// outlived its week), else the plan week's done time without a comparison.
    public static func thisWeek(_ s: MobileSnapshot, now: Date, timeZone: TimeZone = .current) -> WeekProgressSummary {
        let today = Day(now, timeZone: timeZone).string
        if let p = s.weekProgress?.resolved(today: today) {
            return WeekProgressSummary(p, units: s.units, today: today)
        }
        return WeekProgressSummary(planWeek: s.week, today: today)
    }
}
