import Foundation

// The event (race / goal) page and its edit form (`Route.event`, `Route.editEvent`).

extension EventStatus {
    public var label: String {
        switch self {
        case .planned, .unknown: return "Planned"
        case .completed: return "Completed"
        case .dnf: return "Did not finish"
        case .dns: return "Did not start"
        }
    }
    /// "DNF" / "DNS" for chips
    public var shortLabel: String {
        switch self {
        case .dnf: return "DNF"
        case .dns: return "DNS"
        default: return label
        }
    }
}

extension EventPriority {
    /// "Main goal", "Important", "Training race"
    public var meaning: String {
        switch self {
        case .a: return "Main goal"
        case .b: return "Important"
        case .c: return "Training race"
        case .unknown: return "Event"
        }
    }
}

/// One labelled number on the event page ("Goal 39:30", "Target 3:57 /km").
public struct EventStat: Hashable, Sendable, Identifiable {
    public var id: String { label }
    public var label: String
    public var value: String
    public var unit: String?
}

/// An activity row on the event page (the linked result or a candidate to link).
public struct EventActivityLine: Hashable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var sport: Sport
    /// "39:12 · 10.0 km · 4:00 /km"
    public var detail: String
}

/// The event page (`Route.event`). Built from the event alone (cached list, offline) and enriched
/// by `EventDetail` (period, fitness, result) when it has arrived.
public struct EventScreenModel: Hashable, Sendable {
    public var id: String
    public var name: String
    /// "A race · Main goal"
    public var priorityText: String
    public var priority: EventPriority
    /// "Sunday 4 May 2031 · 09:15"
    public var dateLine: String
    /// "in 26 days", "Tomorrow", "3 days ago"
    public var relativeText: String
    public var daysTo: Int
    public var isPast: Bool
    /// "26" + "days to go" / "Race day" / "3" + "days ago"
    public var countdownValue: String
    public var countdownUnit: String
    /// "3 weeks 5 days" under "26 days to go" (more than a week ahead)
    public var weeksText: String?
    public var status: EventStatus
    public var sport: Sport?
    /// "Run · 10 km"
    public var sportText: String?
    /// distance, goal time and target pace / speed
    public var stats: [EventStat]
    /// the free-text goal
    public var goalText: String?
    public var location: String?
    public var url: URL?
    public var description: String?
    public var note: String?
    /// "Build 1" + "Build · week 3 of 4"
    public var phaseTitle: String?
    public var phaseDetail: String?
    public var phaseType: PhaseType?
    /// fitness / fatigue / form today
    public var fitnessNow: [EventStat]
    /// on the event day (projected ahead, actual after)
    public var eventDay: [EventStat]
    /// "Projected for race day" / "On race day"
    public var eventDayTitle: String?
    /// "Fresh — Rested and ready. Ideal before a race."
    public var eventDayZone: String?
    public var formZone: FormZone?
    public var result: EventActivityLine?
    /// time, goal and the difference once raced
    public var resultStats: [EventStat]
    /// true = faster than (or on) the goal
    public var beatGoal: Bool?
    public var candidates: [EventActivityLine]

    public static func build(event e: Event, detail: EventDetail?, today: LocalDate, units: UnitSystem) -> EventScreenModel {
        let t = detail?.today ?? today
        let daysTo = detail?.daysUntil ?? (Day(t).flatMap { a in Day(e.date).map { a.days(until: $0) } } ?? 0)
        let isPast = daysTo < 0
        let status = e.effectiveStatus
        let sport = e.sport.flatMap { $0 == .unknown ? nil : $0 }

        var dateLine = Format.dateLong(e.date, withYear: true)
        if let st = e.startTime { dateLine += Format.dot + Format.clock(st) }

        let countdownValue: String, countdownUnit: String
        switch daysTo {
        case 0: countdownValue = "Today"; countdownUnit = "race day"
        case 1: countdownValue = "1"; countdownUnit = "day to go"
        case 2...: countdownValue = "\(daysTo)"; countdownUnit = "days to go"
        case -1: countdownValue = "1"; countdownUnit = "day ago"
        default: countdownValue = "\(-daysTo)"; countdownUnit = "days ago"
        }
        var weeksText: String? = nil
        if daysTo > 7 {
            let w = daysTo / 7, d = daysTo % 7
            weeksText = "\(w) week\(w == 1 ? "" : "s")" + (d > 0 ? " \(d) day\(d == 1 ? "" : "s")" : "")
        }

        var sportParts: [String] = []
        if let s = sport { sportParts.append(s.label) }
        if let d = e.distanceM, d > 0 { sportParts.append(Format.distance(d, sport: sport ?? .run, units: units)) }

        var stats: [EventStat] = []
        if let d = e.distanceM, d > 0 {
            let p = Format.distanceParts(d, sport: sport ?? .run, units: units)
            stats.append(EventStat(label: "Distance", value: p.value, unit: p.unit))
        }
        if let g = e.goalTimeSec, g > 0 {
            stats.append(EventStat(label: "Goal time", value: Format.duration(g, style: .hms)))
            let speed = detail?.goalSpeedMps ?? e.distanceM.flatMap { $0 > 0 ? $0 / g : nil }
            if let v = speed, v > 0 {
                let s = sport ?? .run
                if Format.usesPace(s) {
                    let p = Format.paceParts(v, sport: s, units: units)
                    stats.append(EventStat(label: "Target pace", value: p.value, unit: p.unit))
                } else {
                    let p = Format.speedParts(v, units: units)
                    stats.append(EventStat(label: "Target speed", value: p.value, unit: p.unit))
                }
            }
        }

        var phaseTitle: String? = nil, phaseDetail: String? = nil
        if let p = detail?.phase {
            phaseTitle = p.label
            var d = p.type.label
            if let w = detail?.phaseWeek { d += Format.dot + "week \(w.index) of \(w.count)" }
            phaseDetail = d
        }

        func fitnessStats(_ f: EventFitness?) -> [EventStat] {
            guard let f else { return [] }
            return [
                EventStat(label: "Form", value: Format.signed(f.form.rounded())),
                EventStat(label: "Fitness", value: Format.number(f.fitness.rounded())),
                EventStat(label: "Fatigue", value: Format.number(f.fatigue.rounded())),
            ]
        }
        let dayFit = detail?.eventDay
        let eventDayTitle: String? = dayFit.map { isPast || !$0.projected ? (daysTo == 0 ? "Race day" : "On race day") : "Projected for race day" }
        let zone = dayFit?.formZone.flatMap { $0 == .unknown ? nil : $0 }

        func line(_ a: EventResultActivity) -> EventActivityLine {
            var parts = [Format.duration(a.durationSec, style: .hms)]
            if let d = a.distanceM, d > 0 {
                parts.append(Format.distance(d, sport: a.sport, units: units))
                if a.durationSec > 0 { parts.append(Format.speedOrPace(d / a.durationSec, sport: a.sport, units: units)) }
            }
            return EventActivityLine(id: a.id, title: a.title, sport: a.sport, detail: parts.joined(separator: Format.dot))
        }

        var resultStats: [EventStat] = []
        var beatGoal: Bool? = nil
        let resultTime = detail?.resultTimeSec ?? e.resultTimeSec
        if let r = resultTime, r > 0 {
            resultStats.append(EventStat(label: e.resultTimeSec != nil ? "Official time" : "Time", value: Format.duration(r, style: .hms)))
            if let g = e.goalTimeSec, g > 0 {
                let delta = (detail?.goalDeltaSec ?? (r - g)).rounded()
                beatGoal = delta <= 0
                resultStats.append(EventStat(label: "Goal", value: Format.duration(g, style: .hms)))
                let sign = delta < 0 ? Format.minus : (delta > 0 ? "+" : "")
                resultStats.append(EventStat(label: delta <= 0 ? "Under goal" : "Over goal", value: sign + Format.duration(abs(delta), style: .hms)))
            }
            if let d = e.distanceM, d > 0 {
                let s = sport ?? .run
                resultStats.append(EventStat(label: "Average", value: Format.usesPace(s) ? Format.paceParts(d / r, sport: s, units: units).value : Format.speedParts(d / r, units: units).value,
                                             unit: Format.usesPace(s) ? Format.paceBasis(sport: s, units: units).label : Format.speedParts(d / r, units: units).unit))
            }
        }

        return EventScreenModel(
            id: e.id, name: e.name,
            priorityText: e.priority.label + Format.dot + e.priority.meaning, priority: e.priority,
            dateLine: dateLine, relativeText: Format.relativeDay(e.date, today: t), daysTo: daysTo, isPast: isPast,
            countdownValue: countdownValue, countdownUnit: countdownUnit, weeksText: weeksText,
            status: status, sport: sport, sportText: sportParts.isEmpty ? nil : sportParts.joined(separator: Format.dot),
            stats: stats, goalText: e.goal.nonBlank, location: e.location.nonBlank,
            url: e.url.nonBlank.flatMap(EventEditDraft.normalizedURL),
            description: e.description.nonBlank, note: e.note.nonBlank,
            phaseTitle: phaseTitle, phaseDetail: phaseDetail, phaseType: detail?.phase?.type,
            fitnessNow: isPast ? [] : fitnessStats(detail?.fitnessNow),
            eventDay: fitnessStats(dayFit), eventDayTitle: eventDayTitle,
            eventDayZone: zone.map { $0.label + " \u{2014} " + $0.style.summary }, formZone: zone,
            result: detail?.result.map(line), resultStats: resultStats, beatGoal: beatGoal,
            candidates: (detail?.candidates ?? []).filter { $0.id != e.resultActivityId }.map(line)
        )
    }
}

/// The event edit form: every field, sending only what changed (`patch(from:)`).
public struct EventEditDraft: Hashable, Sendable {
    public var name: String
    public var date: LocalDate
    public var priority: EventPriority
    public var status: EventStatus
    public var sport: Sport?
    /// metres
    public var distanceM: Double?
    public var goal: String
    /// whole seconds; nil = no goal time
    public var goalTimeSec: Int?
    /// "HH:MM"; nil = no start time
    public var startTime: String?
    public var location: String
    public var url: String
    public var description: String
    public var note: String
    /// official result time, whole seconds
    public var resultTimeSec: Int?

    public init(_ e: Event) {
        name = e.name; date = e.date; priority = e.priority == .unknown ? .b : e.priority
        status = e.effectiveStatus == .unknown ? .planned : e.effectiveStatus
        sport = e.sport == .unknown ? nil : e.sport; distanceM = e.distanceM
        goal = e.goal ?? ""; goalTimeSec = e.goalTimeSec.map { Int($0.rounded()) }
        startTime = e.startTime; location = e.location ?? ""; url = e.url ?? ""
        description = e.description ?? ""; note = e.note ?? ""
        resultTimeSec = e.resultTimeSec.map { Int($0.rounded()) }
    }

    /// Common race distances for the distance menu.
    public static let presets: [(label: String, metres: Double)] = [
        ("5K", 5000), ("10K", 10000), ("Half marathon", 21097.5), ("Marathon", 42195),
    ]

    public var isValid: Bool {
        !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && (url.trimmingCharacters(in: .whitespaces).isEmpty || Self.normalizedURL(url) != nil)
            && (goalTimeSec ?? 1) > 0 && (distanceM ?? 1) > 0
    }

    /// Target pace / speed text for the goal ("3:57 /km"), live while editing.
    public func targetText(units: UnitSystem) -> String? {
        guard let g = goalTimeSec, g > 0, let d = distanceM, d > 0 else { return nil }
        return Format.speedOrPace(d / Double(g), sport: sport ?? .run, units: units)
    }

    /// "example.com/race" → "https://example.com/race"; nil when it is not a web address.
    public static func normalizedURL(_ raw: String) -> URL? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty, !s.contains(" ") else { return nil }
        let full = s.contains("://") ? s : "https://" + s
        guard let u = URL(string: full), let scheme = u.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = u.host, host.contains(".") else { return nil }
        return u
    }

    /// Only the fields that differ from `e` (nil when nothing changed). Blank text clears.
    public func patch(from e: Event) -> EventPatch? {
        var p = EventPatch()
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmedName != e.name { p.name = trimmedName }
        if date != e.date { p.date = date }
        if priority != e.priority { p.priority = priority }
        if status != e.effectiveStatus { p.status = status == .planned ? .null : .value(status) }
        if sport != (e.sport == .unknown ? nil : e.sport) { p.sport = Nullable(sport) }
        if distanceM != e.distanceM { p.distanceM = Nullable(distanceM) }
        if let g = Self.text(goal, e.goal) { p.goal = g }
        if goalTimeSec.map(Double.init) != e.goalTimeSec.map({ $0.rounded() }) { p.goalTimeSec = Nullable(goalTimeSec.map(Double.init)) }
        if startTime != e.startTime { p.startTime = Nullable(startTime) }
        if let l = Self.text(location, e.location) { p.location = l }
        let u = url.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalized = u.isEmpty ? nil : (Self.normalizedURL(u)?.absoluteString ?? u)
        if normalized != e.url.nonBlank { p.url = Nullable(normalized) }
        if let d = Self.text(description, e.description, trim: false) { p.description = d }
        if let n = Self.text(note, e.note, trim: false) { p.note = n }
        if resultTimeSec.map(Double.init) != e.resultTimeSec.map({ $0.rounded() }) { p.resultTimeSec = Nullable(resultTimeSec.map(Double.init)) }
        return p.isEmpty ? nil : p
    }

    /// A text field's change: nil = unchanged, `.null` = cleared.
    private static func text(_ draft: String, _ original: String?, trim: Bool = true) -> Nullable<String>? {
        let blank = draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let value: String? = blank ? nil : (trim ? draft.trimmingCharacters(in: .whitespacesAndNewlines) : draft)
        return value == original.nonBlank ? nil : Nullable(value)
    }
}

extension Optional where Wrapped == String {
    /// nil for nil, "" and whitespace
    var nonBlank: String? {
        guard let s = self, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return s
    }
}
