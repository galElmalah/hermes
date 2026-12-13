import Foundation

// `GET /api/weeks/progress` (routes/weeks.ts; domain.ts `WeekProgress`): this week so far vs last
// week up to the same weekday and time of day ("Strava-style"). Also embedded as `weekProgress` in
// `GET /api/today` and `GET /api/mobile/snapshot` (optional: older servers omit it).
// Decoded tolerantly: missing numbers read as 0, a malformed sport row is dropped, and a malformed
// `weekProgress` inside Today / the snapshot decodes as nil instead of failing the whole response.

/// Done totals of a span of time (completed activities). Moving time where recorded, else elapsed.
public struct WeekTotals: Codable, Hashable, Sendable {
    public var distanceM: Double
    public var movingSec: Double
    public var elevationGainM: Double
    public var load: Double
    public var sessions: Int

    public init(distanceM: Double = 0, movingSec: Double = 0, elevationGainM: Double = 0, load: Double = 0, sessions: Int = 0) {
        self.distanceM = distanceM; self.movingSec = movingSec; self.elevationGainM = elevationGainM
        self.load = load; self.sessions = sessions
    }

    public static let zero = WeekTotals()
}

/// Change vs a reference period: percent (12.5 = +12.5 %), nil when the reference is 0.
public struct WeekChange: Codable, Hashable, Sendable {
    public var distancePct: Double?
    public var movingPct: Double?
    public var elevationPct: Double?
    public var loadPct: Double?
    public var sessionsDelta: Int

    public init(distancePct: Double? = nil, movingPct: Double? = nil, elevationPct: Double? = nil, loadPct: Double? = nil, sessionsDelta: Int = 0) {
        self.distancePct = distancePct; self.movingPct = movingPct; self.elevationPct = elevationPct
        self.loadPct = loadPct; self.sessionsDelta = sessionsDelta
    }

    /// The same rule as the server: percent with one decimal, nil when the reference is 0.
    public static func between(_ current: WeekTotals, _ reference: WeekTotals) -> WeekChange {
        func pct(_ a: Double, _ b: Double) -> Double? {
            guard b > 0, a.isFinite, b.isFinite else { return nil }
            return ((a - b) / b * 1000).rounded() / 10
        }
        return WeekChange(distancePct: pct(current.distanceM, reference.distanceM),
                          movingPct: pct(current.movingSec, reference.movingSec),
                          elevationPct: pct(current.elevationGainM, reference.elevationGainM),
                          loadPct: pct(current.load, reference.load),
                          sessionsDelta: current.sessions - reference.sessions)
    }
}

public struct WeekProgressDay: Codable, Hashable, Sendable {
    public var date: LocalDate
    public var distanceM: Double
    public var movingSec: Double
    public var sessions: Int

    public init(date: LocalDate, distanceM: Double = 0, movingSec: Double = 0, sessions: Int = 0) {
        self.date = date; self.distanceM = distanceM; self.movingSec = movingSec; self.sessions = sessions
    }
}

/// Open planned workouts (not done, not skipped) from today to the end of the week.
public struct WeekPlannedRemaining: Codable, Hashable, Sendable {
    public var remainingSec: Double
    /// nil when no remaining workout has a planned distance
    public var remainingDistanceM: Double?
    public var remainingSessions: Int

    public init(remainingSec: Double = 0, remainingDistanceM: Double? = nil, remainingSessions: Int = 0) {
        self.remainingSec = remainingSec; self.remainingDistanceM = remainingDistanceM; self.remainingSessions = remainingSessions
    }
}

public struct WeekSportProgress: Codable, Hashable, Sendable {
    public var sport: Sport
    public var current: WeekTotals
    public var previousToDate: WeekTotals
    public var change: WeekChange

    public init(sport: Sport, current: WeekTotals, previousToDate: WeekTotals, change: WeekChange? = nil) {
        self.sport = sport; self.current = current; self.previousToDate = previousToDate
        self.change = change ?? .between(current, previousToDate)
    }
}

public struct WeekProgress: Codable, Hashable, Sendable {
    /// "2026-12-13T09:30:00", local, no offset
    public var asOf: String
    public var weekStart: LocalDate
    public var weekEnd: LocalDate
    /// 0…6: position of asOf's date in the week (0 = weekStart)
    public var dayIndex: Int
    /// this week from weekStart 00:00 up to asOf
    public var current: WeekTotals
    /// last week up to the same weekday and time of day
    public var previousToDate: WeekTotals
    /// all of last week
    public var previousFull: WeekTotals
    /// current vs previousToDate
    public var change: WeekChange
    /// this week, 7 days (future days zero)
    public var days: [WeekProgressDay]
    /// last week, 7 days
    public var previousDays: [WeekProgressDay]
    public var planned: WeekPlannedRemaining
    /// most distance first
    public var bySport: [WeekSportProgress]

    public init(asOf: String, weekStart: LocalDate, weekEnd: LocalDate, dayIndex: Int, current: WeekTotals,
                previousToDate: WeekTotals, previousFull: WeekTotals, change: WeekChange? = nil, days: [WeekProgressDay],
                previousDays: [WeekProgressDay], planned: WeekPlannedRemaining = WeekPlannedRemaining(), bySport: [WeekSportProgress] = []) {
        self.asOf = asOf; self.weekStart = weekStart; self.weekEnd = weekEnd; self.dayIndex = dayIndex
        self.current = current; self.previousToDate = previousToDate; self.previousFull = previousFull
        self.change = change ?? .between(current, previousToDate)
        self.days = days; self.previousDays = previousDays; self.planned = planned; self.bySport = bySport
    }
}

// MARK: - Tolerant decoding

extension WeekTotals {
    private enum CodingKeys: String, CodingKey { case distanceM, movingSec, elevationGainM, load, sessions }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        distanceM = c.lenientNumber(.distanceM) ?? 0
        movingSec = c.lenientNumber(.movingSec) ?? 0
        elevationGainM = c.lenientNumber(.elevationGainM) ?? 0
        load = c.lenientNumber(.load) ?? 0
        sessions = c.lenientInt(.sessions) ?? 0
    }
}

extension WeekChange {
    private enum CodingKeys: String, CodingKey { case distancePct, movingPct, elevationPct, loadPct, sessionsDelta }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        distancePct = c.lenientNumber(.distancePct)
        movingPct = c.lenientNumber(.movingPct)
        elevationPct = c.lenientNumber(.elevationPct)
        loadPct = c.lenientNumber(.loadPct)
        sessionsDelta = c.lenientInt(.sessionsDelta) ?? 0
    }
}

extension WeekProgressDay {
    private enum CodingKeys: String, CodingKey { case date, distanceM, movingSec, sessions }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        date = try c.decode(LocalDate.self, forKey: .date)
        distanceM = c.lenientNumber(.distanceM) ?? 0
        movingSec = c.lenientNumber(.movingSec) ?? 0
        sessions = c.lenientInt(.sessions) ?? 0
    }
}

extension WeekPlannedRemaining {
    private enum CodingKeys: String, CodingKey { case remainingSec, remainingDistanceM, remainingSessions }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        remainingSec = c.lenientNumber(.remainingSec) ?? 0
        remainingDistanceM = c.lenientNumber(.remainingDistanceM)
        remainingSessions = c.lenientInt(.remainingSessions) ?? 0
    }
}

extension WeekSportProgress {
    private enum CodingKeys: String, CodingKey { case sport, current, previousToDate, change }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sport = try c.decode(Sport.self, forKey: .sport)
        current = c.lenient(WeekTotals.self, .current) ?? .zero
        previousToDate = c.lenient(WeekTotals.self, .previousToDate) ?? .zero
        change = c.lenient(WeekChange.self, .change) ?? .between(current, previousToDate)
    }
}

extension WeekProgress {
    private enum CodingKeys: String, CodingKey {
        case asOf, weekStart, weekEnd, dayIndex, current, previousToDate, previousFull, change, days, previousDays, planned, bySport
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        weekStart = try c.decode(LocalDate.self, forKey: .weekStart)
        weekEnd = c.lenient(LocalDate.self, .weekEnd) ?? Day(weekStart)?.adding(days: 6).string ?? weekStart
        asOf = c.lenient(String.self, .asOf) ?? weekStart + "T00:00:00"
        dayIndex = min(6, max(0, c.lenientInt(.dayIndex) ?? 0))
        current = c.lenient(WeekTotals.self, .current) ?? .zero
        previousToDate = c.lenient(WeekTotals.self, .previousToDate) ?? .zero
        previousFull = c.lenient(WeekTotals.self, .previousFull) ?? .zero
        change = c.lenient(WeekChange.self, .change) ?? .between(current, previousToDate)
        days = c.lenient(LossyArray<WeekProgressDay>.self, .days)?.elements ?? []
        previousDays = c.lenient(LossyArray<WeekProgressDay>.self, .previousDays)?.elements ?? []
        planned = c.lenient(WeekPlannedRemaining.self, .planned) ?? WeekPlannedRemaining()
        bySport = c.lenient(LossyArray<WeekSportProgress>.self, .bySport)?.elements ?? []
    }
}

extension KeyedDecodingContainer {
    /// A finite number, or nil when absent, null or not a number.
    func lenientNumber(_ key: Key) -> Double? {
        guard let v = lenient(Double.self, key), v.isFinite else { return nil }
        return v
    }

    /// An integer (a fractional JSON number is rounded), or nil.
    func lenientInt(_ key: Key) -> Int? {
        if let i = lenient(Int.self, key) { return i }
        guard let d = lenientNumber(key), abs(d) < 1e9 else { return nil }
        return Int(d.rounded())
    }
}
