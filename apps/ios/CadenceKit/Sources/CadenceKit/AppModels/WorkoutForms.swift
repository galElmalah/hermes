import Foundation

// Drafts behind the "new workout" and "edit basics" forms: the views bind to these values and ask
// them for the request body, so the rules (title fallback, rounding, what changed) are tested here.

/// "HH:MM" wall-clock times ↔ `Date` for the system time pickers.
public enum ClockTime {
    /// "07:05"
    public static func string(hour: Int, minute: Int) -> String {
        "\(zeroPad(min(23, max(0, hour)), 2)):\(zeroPad(min(59, max(0, minute)), 2))"
    }

    /// "07:05" → (7, 5)
    public static func parse(_ hhmm: String?) -> (hour: Int, minute: Int)? {
        guard let hhmm else { return nil }
        let p = hhmm.split(separator: ":")
        guard p.count >= 2, let h = Int(p[0]), let m = Int(p[1]), (0...23).contains(h), (0...59).contains(m) else { return nil }
        return (h, m)
    }

    /// The wall-clock time of `date` in `timeZone` as "HH:MM".
    public static func string(from date: Date, timeZone: TimeZone = .current) -> String {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        let c = cal.dateComponents([.hour, .minute], from: date)
        return string(hour: c.hour ?? 0, minute: c.minute ?? 0)
    }

    /// A `Date` on `day` at "HH:MM" (09:00 when nil/invalid) for a time picker.
    public static func date(_ hhmm: String?, on day: LocalDate, timeZone: TimeZone = .current) -> Date {
        let t = parse(hhmm) ?? (hour: 9, minute: 0)
        let base = (Day(day) ?? Day(Date(), timeZone: timeZone)).startDate(in: timeZone)
        return base.addingTimeInterval(TimeInterval(t.hour * 3600 + t.minute * 60))
    }
}

/// `LocalDate` ↔ `Date` for the system date pickers (midnight in the device zone).
public enum PickerDate {
    public static func date(_ local: LocalDate, timeZone: TimeZone = .current) -> Date {
        (Day(local) ?? Day(Date(), timeZone: timeZone)).startDate(in: timeZone)
    }

    public static func local(_ date: Date, timeZone: TimeZone = .current) -> LocalDate {
        Day(date, timeZone: timeZone).string
    }
}

/// Durations in the forms: minutes, stepped by 5 (1 below 10 minutes).
public enum DurationField {
    public static let range = 5...600

    public static func step(below minutes: Int) -> Int { minutes < 10 ? 1 : 5 }

    /// "45m", "1h 30m"
    public static func text(minutes: Int) -> String { Format.duration(Double(minutes) * 60, style: .short) }

    /// Seconds → whole minutes for editing (nil stays nil).
    public static func minutes(_ seconds: Double?) -> Int? {
        guard let seconds, seconds > 0 else { return nil }
        return max(1, Int((seconds / 60).rounded()))
    }
}

public struct NewWorkoutDraft: Hashable, Sendable {
    public var date: LocalDate
    public var sport: Sport
    public var title: String
    /// the planned duration when there are no steps
    public var durationMin: Int
    public var intensity: IntensityClass
    public var isKey: Bool
    /// "HH:MM" or nil (untimed)
    public var startTime: String?
    public var description: String
    public var preNote: String
    /// The steps (empty = a simple session of `durationMin`).
    public var steps: StepsDraft

    public init(date: LocalDate, sport: Sport = .run, title: String = "", durationMin: Int = 45,
                intensity: IntensityClass = .endurance, isKey: Bool = false, startTime: String? = nil,
                description: String = "", preNote: String = "", steps: StepsDraft = StepsDraft()) {
        self.date = date; self.sport = sport; self.title = title; self.durationMin = durationMin
        self.intensity = intensity; self.isKey = isKey; self.startTime = startTime
        self.description = description; self.preNote = preNote; self.steps = steps
    }

    /// Placeholder / fallback title: "Endurance run", "Threshold ride".
    public var suggestedTitle: String {
        let s = sport == .unknown ? "session" : sport.label.lowercased()
        return intensity == .unknown ? sport.label : "\(intensity.label) \(s)"
    }

    public var isValid: Bool { Day(date) != nil && sport != .unknown && durationMin > 0 && steps.errors.isEmpty }

    public var durationText: String { DurationField.text(minutes: durationMin) }

    public func input() -> WorkoutInput {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let note = { (s: String) -> String? in
            let v = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return v.isEmpty ? nil : v
        }
        let structure = steps.structure
        return WorkoutInput(date: date, sport: sport, title: t.isEmpty ? suggestedTitle : t, startTime: startTime,
                            description: note(description), preNote: note(preNote),
                            plannedDurationSec: structure == nil ? Double(durationMin * 60) : nil,
                            structure: structure, isKey: isKey, intensity: intensity == .unknown ? nil : intensity)
    }
}

/// Edit a whole workout: title, sport, day/time, intensity, key, description, pre-note and the
/// steps (edited as structure, sent as `structure`). Duration is only editable without steps: with
/// steps the server derives the planned totals from the structure.
public struct WorkoutEditDraft: Hashable, Sendable {
    public var title: String
    public var sport: Sport
    public var date: LocalDate
    /// nil = untimed
    public var startTime: String?
    /// nil = no planned duration (only used without steps)
    public var durationMin: Int?
    public var intensity: IntensityClass
    public var isKey: Bool
    public var description: String
    public var preNote: String
    public var steps: StepsDraft

    public init(_ w: PlannedWorkout) {
        title = w.title
        sport = w.sport
        date = w.date
        startTime = w.startTime
        durationMin = DurationField.minutes(w.plannedDurationSec)
        intensity = w.intensity
        isKey = w.isKey
        description = w.description ?? ""
        preNote = w.preNote ?? ""
        steps = StepsDraft(w.structure)
    }

    /// Whether the steps differ from the original's.
    public func stepsChanged(from original: PlannedWorkout) -> Bool {
        let o = original.structure?.steps ?? []
        if steps.nodes != o { return true }
        return !o.isEmpty && steps.poolLengthM != original.structure?.poolLengthM
    }

    /// Whether the edited workout has steps (decides whether duration is editable).
    public var hasSteps: Bool { !steps.isEmpty }

    /// Only the fields that differ from `original`; nil when nothing changed.
    public func patch(from original: PlannedWorkout) -> WorkoutPatch? {
        var p = WorkoutPatch()
        var changed = false
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        if !t.isEmpty && t != original.title { p.title = t; changed = true }
        if sport != original.sport && sport != .unknown { p.sport = sport; changed = true }
        if date != original.date && Day(date) != nil { p.date = date; changed = true }
        if startTime != original.startTime { p.startTime = Nullable(startTime); changed = true }
        if intensity != original.intensity && intensity != .unknown { p.intensity = intensity; changed = true }
        if isKey != original.isKey { p.isKey = isKey; changed = true }
        if let v = Self.noteChange(description, original.description) { p.description = v; changed = true }
        if let v = Self.noteChange(preNote, original.preNote) { p.preNote = v; changed = true }

        let stepsDiffer = stepsChanged(from: original)
        if stepsDiffer {
            if let s = steps.structure {
                p.structure = .value(s)
                changed = true
            } else if original.structure != nil {
                p.structure = .null
                changed = true
            }
        }
        if !hasSteps {
            let cleared = stepsDiffer && !(original.structure?.steps.isEmpty ?? true)
            if cleared || durationMin != DurationField.minutes(original.plannedDurationSec) {
                p.plannedDurationSec = Nullable(durationMin.map { Double($0 * 60) })
                changed = true
            }
        }
        return changed ? p : nil
    }

    /// Ready to save: a title, a valid day, a known sport and steps without errors.
    public func isValid(original: PlannedWorkout) -> Bool {
        isValid && sport != .unknown && (!stepsChanged(from: original) || steps.errors.isEmpty)
    }

    /// Basic validity without the steps (title, day).
    public var isValid: Bool { !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && Day(date) != nil }

    /// A note's patch value: nil = unchanged, `.null` = cleared.
    static func noteChange(_ text: String, _ original: String?) -> Nullable<String>? {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let o = (original ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard t != o else { return nil }
        return t.isEmpty ? .null : .value(t)
    }
}

/// The workout text syntax in a nutshell (packages/core/src/workout/text.ts; same examples as the
/// web builder's text pane). Only used by "Paste workout text", which converts into the step editor.
public enum WorkoutTextHelp {
    /// Undo the keyboard's smart punctuation (curly quotes), which the workout text syntax doesn't read.
    public static func plainText(_ text: String) -> String {
        guard text.contains(where: { "\u{201C}\u{201D}\u{201E}\u{2018}\u{2019}".contains($0) }) else { return text }
        return text.replacingOccurrences(of: "\u{201C}", with: "\"").replacingOccurrences(of: "\u{201D}", with: "\"")
            .replacingOccurrences(of: "\u{201E}", with: "\"").replacingOccurrences(of: "\u{2018}", with: "'")
            .replacingOccurrences(of: "\u{2019}", with: "'")
    }

    public struct Row: Hashable, Sendable, Identifiable {
        public var example: String
        public var meaning: String
        public var id: String { example }
    }

    /// An empty editor's placeholder: a typical session for the sport.
    public static func placeholder(for sport: Sport) -> String {
        switch sport {
        case .bike: return "- 10m ramp 50-75%\n5x\n  - 4m 110-120%\n  - 3m 50%\n- 10m 50%"
        case .run: return "- 15m z2\n6x\n  - 800m 3:30/km\n  - r 400m\n- 10m z1"
        case .swim: return "pool 25m\n- 400m free z2\n8x\n  - 100m free css+3s on 1:50 +pull\n- 200m choice"
        case .row: return "- 10m rpe3 20spm\n3x\n  - 2000m 1:52/500m 24-26spm\n  - r 5m\n- 5m rpe2"
        case .strength: return "Back squat 4x6 @80kg rpe8 r2m\nPull-up 3x8 @bw + Push-up 3x15 @bw r60s"
        default: return "- 45m z2"
        }
    }

    public static func rows(for sport: Sport) -> [Row] {
        var rows: [Row] = []
        if sport == .strength {
            rows += [
                Row(example: "Squat 4x6 @80kg rpe8 r2m", meaning: "Exercise, sets \u{00D7} reps, load, effort, rest"),
                Row(example: "Plank 3x45s @bw", meaning: "Timed sets, body weight"),
                Row(example: "A 3x8 + B 3x10", meaning: "Superset"),
            ]
        }
        rows += [
            Row(example: "- 8m 95-100%", meaning: "A step: time or distance, then a target"),
            Row(example: "5x", meaning: "Repeat the indented lines below"),
            Row(example: "  - 4m 110%", meaning: "Two spaces = inside the repeat"),
            Row(example: "6x 3m 110% / 3m 50%", meaning: "Repeat on one line"),
            Row(example: "- 1h15m \u{00B7} 400m \u{00B7} 10k \u{00B7} lap", meaning: "Durations, distances, lap button"),
            Row(example: "ramp 50-75%", meaning: "Ramp target"),
            Row(example: "z2 \u{00B7} rpe 7 \u{00B7} 150-160bpm", meaning: "Zone, RPE, heart rate"),
            Row(example: "4:30/km \u{00B7} 4:20-4:30/km", meaning: "Pace"),
            Row(example: "250w \u{00B7} 90rpm", meaning: "Watts, cadence"),
            Row(example: "- wu \u{00B7} - cd \u{00B7} - r", meaning: "Role: warm-up, cool-down, recovery"),
            Row(example: "Main set: 4x", meaning: "A labelled repeat"),
            Row(example: "- 5m z2 // relax the shoulders", meaning: "A cue shown on the watch"),
        ]
        switch sport {
        case .swim:
            rows += [
                Row(example: "pool 25m", meaning: "Pool length (25m, 50m, 25y)"),
                Row(example: "css+3s \u{00B7} on 1:50 \u{00B7} r 20s \u{00B7} +pull", meaning: "CSS offset, send-off, rest, equipment"),
            ]
        case .row:
            rows.append(Row(example: "1:52/500m 24-26spm", meaning: "Split and stroke rate"))
        case .bike:
            rows.append(Row(example: "95% \u{00B7} 95%ftp", meaning: "Bare % is % of FTP"))
        case .run:
            rows.append(Row(example: "97% \u{00B7} thr-5s", meaning: "% of threshold pace, threshold offset"))
        default:
            break
        }
        return rows
    }
}
