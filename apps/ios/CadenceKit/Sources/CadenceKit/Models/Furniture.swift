import Foundation

// Calendar furniture: events, phases, day markers, notes, wellness (domain.ts + routes/furniture.ts).

public struct Event: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var date: LocalDate
    public var name: String
    public var priority: EventPriority
    public var sport: Sport?
    public var distanceM: Double?
    /// free-text goal ("sub 40, even splits"), kept beside the structured `goalTimeSec`
    public var goal: String?
    /// structured goal finish time; with `distanceM` it gives the target pace
    public var goalTimeSec: Double?
    public var location: String?
    /// local "HH:MM"
    public var startTime: String?
    /// what the event is: course, logistics (Markdown)
    public var description: String?
    /// the athlete's plan before / race report after (Markdown)
    public var note: String?
    public var url: String?
    /// absent = planned (older servers never send it)
    public var status: EventStatus?
    public var resultActivityId: String?
    /// official finish time; falls back to the linked activity's elapsed time
    public var resultTimeSec: Double?

    public init(id: String, date: LocalDate, name: String, priority: EventPriority, sport: Sport? = nil, distanceM: Double? = nil,
                goal: String? = nil, goalTimeSec: Double? = nil, location: String? = nil, startTime: String? = nil,
                description: String? = nil, note: String? = nil, url: String? = nil, status: EventStatus? = nil,
                resultActivityId: String? = nil, resultTimeSec: Double? = nil) {
        self.id = id; self.date = date; self.name = name; self.priority = priority; self.sport = sport; self.distanceM = distanceM
        self.goal = goal; self.goalTimeSec = goalTimeSec; self.location = location; self.startTime = startTime
        self.description = description; self.note = note; self.url = url; self.status = status
        self.resultActivityId = resultActivityId; self.resultTimeSec = resultTimeSec
    }

    /// `status`, absent = planned
    public var effectiveStatus: EventStatus { status ?? .planned }
}

/// `POST /api/events` body (priority defaults to B on the server).
public struct EventInput: Codable, Hashable, Sendable {
    public var date: LocalDate
    public var name: String
    public var priority: EventPriority?
    public var sport: Sport?
    public var distanceM: Double?
    public var goal: String?
    public var goalTimeSec: Double?
    public var location: String?
    public var startTime: String?
    public var description: String?
    public var note: String?
    public var url: String?
    public var status: EventStatus?

    public init(date: LocalDate, name: String, priority: EventPriority? = nil, sport: Sport? = nil, distanceM: Double? = nil,
                goal: String? = nil, goalTimeSec: Double? = nil, location: String? = nil, startTime: String? = nil,
                description: String? = nil, note: String? = nil, url: String? = nil, status: EventStatus? = nil) {
        self.date = date; self.name = name; self.priority = priority; self.sport = sport; self.distanceM = distanceM
        self.goal = goal; self.goalTimeSec = goalTimeSec; self.location = location; self.startTime = startTime
        self.description = description; self.note = note; self.url = url; self.status = status
    }
}

/// `PATCH /api/events/:id` body. `nil` = unchanged, `.null` = clear.
public struct EventPatch: Codable, Hashable, Sendable {
    public var date: LocalDate?
    public var name: String?
    public var priority: EventPriority?
    public var sport: Nullable<Sport>?
    public var distanceM: Nullable<Double>?
    public var goal: Nullable<String>?
    public var goalTimeSec: Nullable<Double>?
    public var location: Nullable<String>?
    public var startTime: Nullable<String>?
    public var description: Nullable<String>?
    public var note: Nullable<String>?
    public var url: Nullable<String>?
    /// `.null` = back to planned
    public var status: Nullable<EventStatus>?
    public var resultActivityId: Nullable<String>?
    public var resultTimeSec: Nullable<Double>?

    public init() {}

    /// true when nothing would change
    public var isEmpty: Bool { self == EventPatch() }
}

/// An activity as an event's result, or a candidate to link (`EventDetail`).
public struct EventResultActivity: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var sport: Sport
    public var startedAt: IsoInstant
    /// elapsed
    public var durationSec: Double
    public var movingSec: Double
    public var distanceM: Double?
    public var load: Double
}

/// Fitness / fatigue / form on one day (`EventDetail`).
public struct EventFitness: Codable, Hashable, Sendable {
    public var date: LocalDate
    public var fitness: Double
    public var fatigue: Double
    public var form: Double
    public var formZone: FormZone?
    public var projected: Bool
}

public struct EventPhaseWeek: Codable, Hashable, Sendable {
    public var index: Int
    public var count: Int
}

/// `GET /api/events/:id/detail`: the event plus what its page shows around it.
public struct EventDetail: Codable, Hashable, Sendable {
    public var event: Event
    public var today: LocalDate
    /// negative once the event has passed
    public var daysUntil: Int
    public var phase: Phase?
    public var phaseWeek: EventPhaseWeek?
    public var goalSpeedMps: Double?
    public var fitnessNow: EventFitness?
    /// projected while ≤ 8 weeks ahead, actual once past
    public var eventDay: EventFitness?
    public var result: EventResultActivity?
    /// official time, else the linked activity's elapsed time
    public var resultTimeSec: Double?
    /// result − goal (negative = faster than the goal)
    public var goalDeltaSec: Double?
    /// activities on the event day (to pick the result from)
    public var candidates: [EventResultActivity]
}

public struct Phase: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var type: PhaseType
    public var label: String
    /// inclusive, the first day of a week (Monday, or Sunday with weekStart = sunday)
    public var startDate: LocalDate
    /// inclusive, the last day of a week (Sunday, or Saturday)
    public var endDate: LocalDate
    public var weeklyLoadTarget: Double?
}

extension Phase {
    /// whole weeks in the phase
    public var weekCount: Int { max(1, ((Day(startDate).flatMap { a in Day(endDate).map { a.days(until: $0) } } ?? 6) + 1) / 7) }
    /// 1-based week of the phase that starts on `weekStart`
    public func weekIndex(of weekStart: LocalDate) -> Int? {
        guard let a = Day(startDate), let b = Day(weekStart), startDate <= weekStart, weekStart <= endDate else { return nil }
        return a.days(until: b) / 7 + 1
    }
}

/// `POST /api/phases`, `PATCH /api/phases/:id`
public struct PhaseInput: Codable, Hashable, Sendable {
    public var type: PhaseType?
    public var label: String?
    public var startDate: LocalDate?
    public var endDate: LocalDate?
    public var weeklyLoadTarget: Nullable<Double>?

    public init(type: PhaseType? = nil, label: String? = nil, startDate: LocalDate? = nil, endDate: LocalDate? = nil,
                weeklyLoadTarget: Nullable<Double>? = nil) {
        self.type = type; self.label = label; self.startDate = startDate; self.endDate = endDate; self.weeklyLoadTarget = weeklyLoadTarget
    }
}

public struct DayMarker: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var type: DayMarkerType
    public var date: LocalDate
    /// inclusive
    public var endDate: LocalDate?
    public var label: String?
}

public struct DayNote: Codable, Hashable, Sendable {
    public var date: LocalDate
    public var body: String
    public var updatedAt: IsoInstant
}

public struct WeekNote: Codable, Hashable, Sendable {
    public var isoWeek: IsoWeek
    public var body: String
    public var targetHours: Double?
    public var targetLoad: Double?
    public var updatedAt: IsoInstant
}

/// `PUT /api/week-notes/:isoWeek` body: omitted body keeps the stored reflection; "" clears it.
public struct WeekNoteInput: Codable, Hashable, Sendable {
    public var body: String?
    public var targetHours: Nullable<Double>?
    public var targetLoad: Nullable<Double>?

    public init(body: String? = nil, targetHours: Nullable<Double>? = nil, targetLoad: Nullable<Double>? = nil) {
        self.body = body; self.targetHours = targetHours; self.targetLoad = targetLoad
    }
}

public struct WellnessDay: Codable, Hashable, Sendable {
    public var date: LocalDate
    /// overnight rMSSD
    public var hrvMs: Double?
    /// Garmin's label, e.g. "BALANCED"
    public var hrvStatus: String?
    public var restingHr: Double?
    public var sleepSec: Double?
    public var sleepScore: Double?
    public var weightKg: Double?
    public var bodyBattery: Double?
    public var stress: Double?
    /// device training readiness 0–100
    public var readiness: Double?
    public var vo2max: Double?
    /// manual morning check-in 1…5
    public var feel: Int?
    /// 1…5
    public var soreness: Int?
    public var note: String?
}

/// `PUT /api/wellness/:date` body — the manual morning check-in (also used by the interactive widget).
public struct WellnessCheckIn: Codable, Hashable, Sendable {
    /// 1 awful … 5 great
    public var feel: Nullable<Int>?
    /// 1 none … 5 very sore
    public var soreness: Nullable<Int>?
    public var note: Nullable<String>?
    public var weightKg: Nullable<Double>?

    public init(feel: Nullable<Int>? = nil, soreness: Nullable<Int>? = nil, note: Nullable<String>? = nil, weightKg: Nullable<Double>? = nil) {
        self.feel = feel; self.soreness = soreness; self.note = note; self.weightKg = weightKg
    }
}

extension WellnessCheckIn {
    /// A rating check-in: `.some(n)` sets a rating, `.some(nil)` clears it (sent as JSON null),
    /// `nil` leaves it alone. Returns nil when nothing would change.
    public static func ratings(feel: Int?? = nil, soreness: Int?? = nil) -> WellnessCheckIn? {
        guard feel != nil || soreness != nil else { return nil }
        return WellnessCheckIn(feel: feel.map { Nullable($0) }, soreness: soreness.map { Nullable($0) })
    }
}

/// `DELETE /api/day-notes/:date` response.
public struct DeletedDayNote: Codable, Hashable, Sendable {
    public var deleted: DayNote?
}
