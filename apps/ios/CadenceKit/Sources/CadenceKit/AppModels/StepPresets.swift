import Foundation

// What the step editor offers: target kinds per sport and their defaults, pace ↔ speed for the
// pickers, fresh steps for the "+" menu and whole-workout templates. The web builder's equivalents
// live in apps/web/src/features/workouts/model.ts (targetKinds, defaultTarget, presetNode).

/// The sport, units and thresholds the editor works with (thresholds turn "threshold pace" into a
/// clock time; nil = unknown, the defaults fall back to typical values).
public struct StepContext: Hashable, Sendable {
    public var sport: Sport
    public var units: UnitSystem
    public var thresholds: ThresholdSnapshot?

    public init(sport: Sport, units: UnitSystem = .metric, thresholds: ThresholdSnapshot? = nil) {
        self.sport = sport; self.units = units; self.thresholds = thresholds
    }

    /// Threshold speed for pace targets (run threshold pace, swim CSS), or a typical value.
    var thresholdMps: Double {
        switch sport {
        case .swim: return thresholds?.swimCssMps ?? 1.3
        case .row: return 4.4
        case .run: return thresholds?.runThresholdMps ?? 3.8
        default: return thresholds?.runThresholdMps ?? 3.5
        }
    }

    var hasThresholdPace: Bool {
        switch sport {
        case .run: return thresholds?.runThresholdMps != nil
        case .swim: return thresholds?.swimCssMps != nil
        default: return false
        }
    }
}

// MARK: - Labels

public enum StepLabels {
    /// "Warm-up", "Run" (the active role is named after the sport), "Recovery", "Rest", "Cool-down".
    public static func role(_ role: StepRole?, sport: Sport) -> String {
        switch role {
        case .warmup?: return "Warm-up"
        case .active?: return activeName(sport)
        case .recovery?: return "Recovery"
        case .rest?: return "Rest"
        case .cooldown?: return "Cool-down"
        default: return "Step"
        }
    }

    public static func activeName(_ sport: Sport) -> String {
        switch sport {
        case .run: return "Run"
        case .bike: return "Ride"
        case .swim: return "Swim"
        case .row: return "Row"
        case .walk, .hike: return "Walk"
        default: return "Active"
        }
    }

    /// The roles the editor offers, in menu order.
    public static let roles: [StepRole] = [.warmup, .active, .recovery, .rest, .cooldown]

    /// SF Symbol for a role (menus and the type picker).
    public static func symbol(_ role: StepRole?) -> String {
        switch role {
        case .warmup?: return "sunrise"
        case .active?: return "bolt"
        case .recovery?: return "wind"
        case .rest?: return "pause"
        case .cooldown?: return "sunset"
        default: return "circle"
        }
    }
}

// MARK: - Targets

/// The kinds of target a step can have, as the editor names them (`none` = no target).
public enum TargetKind: String, CaseIterable, Hashable, Sendable, Identifiable {
    case none, pace, pacePct, hrZone, hrBpm, hrPctLthr, powerPct, powerW, rpe, cadence, ramp
    public var id: String { rawValue }

    public init(_ target: Target?) {
        switch target?.type {
        case nil, .open?, .unknown?: self = .none
        case .pace?: self = .pace
        case .pacePct?: self = .pacePct
        case .hrZone?: self = .hrZone
        case .hrBpm?: self = .hrBpm
        case .hrPctLthr?: self = .hrPctLthr
        case .powerPct?: self = .powerPct
        case .powerW?: self = .powerW
        case .rpe?: self = .rpe
        case .cadence?: self = .cadence
        case .ramp?: self = .ramp
        }
    }

    public func label(sport: Sport) -> String {
        switch self {
        case .none: return "No target"
        case .pace: return sport == .row ? "Split" : "Pace"
        case .pacePct: return sport == .swim ? "% of CSS" : (sport == .row ? "% of threshold split" : "% of threshold pace")
        case .hrZone: return "Heart rate zone"
        case .hrBpm: return "Heart rate range"
        case .hrPctLthr: return "% of threshold HR"
        case .powerPct: return "% of FTP"
        case .powerW: return "Power"
        case .rpe: return "Effort (RPE)"
        case .cadence: return sport == .run ? "Cadence (spm)" : (sport == .row ? "Stroke rate" : "Cadence (rpm)")
        case .ramp: return "Ramp"
        }
    }

    public var symbol: String {
        switch self {
        case .none: return "circle.dashed"
        case .pace, .pacePct: return "speedometer"
        case .hrZone, .hrBpm, .hrPctLthr: return "heart"
        case .powerPct, .powerW: return "bolt"
        case .rpe: return "gauge.with.dots.needle.33percent"
        case .cadence: return "metronome"
        case .ramp: return "chart.line.uptrend.xyaxis"
        }
    }

    /// Kinds offered for a sport, in menu order (RPE last: only when the athlete asks for it).
    public static func kinds(for sport: Sport) -> [TargetKind] {
        switch sport {
        case .run: return [.none, .pace, .hrZone, .hrBpm, .pacePct, .hrPctLthr, .powerW, .cadence, .ramp, .rpe]
        case .bike: return [.none, .powerPct, .powerW, .hrZone, .hrBpm, .hrPctLthr, .cadence, .ramp, .rpe]
        case .swim: return [.none, .pace, .pacePct, .rpe]
        case .row: return [.none, .pace, .pacePct, .powerW, .hrZone, .hrBpm, .cadence, .rpe]
        default: return [.none, .hrZone, .hrBpm, .hrPctLthr, .rpe]
        }
    }

    /// The numeric range editor's settings for the low/high kinds: unit, step and bounds.
    public var rangeSpec: (unit: String, step: Double, min: Double, max: Double)? {
        switch self {
        case .powerPct, .pacePct, .hrPctLthr: return ("%", 1, 20, 250)
        case .powerW: return ("W", 5, 10, 2000)
        case .hrBpm: return ("bpm", 1, 40, 230)
        case .rpe: return ("", 1, 1, 10)
        case .cadence: return ("", 1, 10, 220)
        default: return nil
        }
    }
}

public enum StepTargets {
    /// Rough level of a role as a fraction of threshold, used to seed a new target.
    public static func level(for role: StepRole?) -> Double {
        switch role {
        case .warmup?: return 0.65
        case .active?: return 0.95
        case .recovery?: return 0.6
        case .rest?: return 0.5
        case .cooldown?: return 0.6
        default: return 0.7
        }
    }

    /// Speed as a fraction of threshold speed for an intensity level (pace moves less than power).
    static func speedFraction(_ level: Double) -> Double { 1 - (1 - level) * 0.6 }

    /// A sensible target of `kind` for a step at `level` (fraction of threshold).
    public static func make(_ kind: TargetKind, level: Double, context ctx: StepContext) -> Target? {
        let pct = (level * 100).rounded()
        switch kind {
        case .none: return nil
        case .powerPct: return Target(type: .powerPct, low: pct - 3, high: pct + 2)
        case .powerW:
            let thr = ctx.sport == .row ? (ctx.thresholds?.rowThresholdW ?? 200) : (ctx.thresholds?.ftp ?? 250)
            let mid = (thr * level / 5).rounded() * 5
            return Target(type: .powerW, low: mid - 5, high: mid + 5)
        case .pace:
            let mid = ctx.thresholdMps * speedFraction(level)
            return pace(fastMps: mid * 1.02, slowMps: mid * 0.98, context: ctx)
        case .pacePct:
            let p = (speedFraction(level) * 100).rounded()
            return Target(type: .pacePct, low: p - 2, high: p + 2)
        case .hrZone:
            let z = level >= 1.05 ? 5 : level >= 0.95 ? 4 : level >= 0.85 ? 3 : level >= 0.6 ? 2 : 1
            return Target(type: .hrZone, zone: z)
        case .hrBpm:
            let mid = ((ctx.thresholds?.lthr ?? 165) * (0.55 + 0.45 * min(1.1, level))).rounded()
            return Target(type: .hrBpm, low: mid - 4, high: mid + 4)
        case .hrPctLthr:
            let p = ((0.55 + 0.45 * min(1.1, level)) * 100).rounded()
            return Target(type: .hrPctLthr, low: p - 2, high: p + 2)
        case .rpe:
            let r = min(10, max(1, ((level - 0.4) * 12).rounded()))
            return Target(type: .rpe, low: r, high: min(10, r + 1))
        case .cadence:
            switch ctx.sport {
            case .run: return Target(type: .cadence, low: 170, high: 180)
            case .row: return Target(type: .cadence, low: 20, high: 24)
            default: return Target(type: .cadence, low: 85, high: 95)
            }
        case .ramp:
            switch ctx.sport {
            case .bike: return Target(type: .ramp, basis: "power_pct", from: 50, to: 75)
            case .run, .swim, .row: return Target(type: .ramp, basis: "pace_pct", from: 75, to: 88)
            default: return Target(type: .ramp, basis: "hr_pct_lthr", from: 75, to: 88)
            }
        }
    }

    /// A pace target whose bounds are whole seconds on the athlete's pace basis (4:05, not 4:05.3).
    public static func pace(fastMps: Double, slowMps: Double, context ctx: StepContext) -> Target {
        let fast = PaceMath.seconds(fastMps, sport: ctx.sport, units: ctx.units)
        let slow = PaceMath.seconds(slowMps, sport: ctx.sport, units: ctx.units)
        return Target(type: .pace,
                      lowMps: PaceMath.mps(Double(max(fast, slow)), sport: ctx.sport, units: ctx.units),
                      highMps: PaceMath.mps(Double(min(fast, slow)), sport: ctx.sport, units: ctx.units))
    }

    /// The target a template or preset gives a step: the sport's natural kind, or none.
    /// (Run: pace only when the threshold pace is known; RPE is never chosen for the athlete.)
    static func natural(level: Double, role: StepRole, context ctx: StepContext) -> Target? {
        switch ctx.sport {
        case .bike: return make(.powerPct, level: level, context: ctx)
        case .run: return role == .active && ctx.hasThresholdPace ? make(.pace, level: level, context: ctx) : nil
        case .swim: return role == .active ? make(.pacePct, level: level, context: ctx) : nil
        case .row: return role == .active ? make(.pacePct, level: level, context: ctx) : nil
        default: return nil
        }
    }
}

// MARK: Sport changes

extension StepTargets {
    /// Whether a sport can use a target (a ride cannot use pace, a swim cannot use power). A ramp
    /// fits when the sport offers ramps and the ramp's basis.
    public static func fits(_ target: Target?, sport: Sport) -> Bool {
        let kind = TargetKind(target)
        guard kind != .none else { return true }
        let offered = TargetKind.kinds(for: sport)
        guard offered.contains(kind) else { return false }
        guard kind == .ramp, let basis = target?.basis else { return true }
        switch basis {
        case "power_pct": return offered.contains(.powerPct)
        case "pace_pct": return offered.contains(.pacePct)
        case "hr_pct_lthr": return offered.contains(.hrPctLthr)
        default: return true
        }
    }

    /// Steps (through repeats) whose target or secondary target the sport cannot use.
    public static func misfitCount(_ nodes: [StructureNode], sport: Sport) -> Int {
        StepTree.allSteps(nodes).filter { !fits($0.target, sport: sport) || !fits($0.secondary, sport: sport) }.count
    }

    /// The steps with those targets removed (everything else untouched).
    public static func clearingMisfits(_ nodes: [StructureNode], sport: Sport) -> [StructureNode] {
        nodes.map { n in
            var n = n
            if let kids = n.steps { n.steps = clearingMisfits(kids, sport: sport) }
            if !fits(n.target, sport: sport) { n.target = nil }
            if !fits(n.secondary, sport: sport) { n.secondary = nil }
            return n
        }
    }
}

/// Pace pickers work in seconds per the athlete's pace basis (/km or /mi, /100m, /500m).
public enum PaceMath {
    public static func basis(sport: Sport, units: UnitSystem) -> (label: String, metres: Double) {
        Format.paceBasis(sport: sport, units: units)
    }

    /// m/s → whole seconds per basis.
    public static func seconds(_ mps: Double, sport: Sport, units: UnitSystem) -> Int {
        guard mps > 0, mps.isFinite else { return 0 }
        return Int((basis(sport: sport, units: units).metres / mps).rounded())
    }

    /// Seconds per basis → m/s.
    public static func mps(_ seconds: Double, sport: Sport, units: UnitSystem) -> Double {
        guard seconds > 0 else { return 0 }
        return basis(sport: sport, units: units).metres / seconds
    }

    /// 245 → "4:05"
    public static func clock(_ seconds: Int) -> String { "\(seconds / 60):\(zeroPad(seconds % 60, 2))" }
}

// MARK: - Presets

/// A fresh step for the editor's "+" menu.
public enum StepPreset: String, CaseIterable, Hashable, Sendable, Identifiable {
    case warmup, active, recovery, rest, cooldown, repeatBlock, exercise
    public var id: String { rawValue }

    public func title(sport: Sport) -> String {
        switch self {
        case .warmup: return "Warm-up"
        case .active: return StepLabels.activeName(sport)
        case .recovery: return "Recovery"
        case .rest: return "Rest"
        case .cooldown: return "Cool-down"
        case .repeatBlock: return sport == .strength ? "Circuit" : "Repeat"
        case .exercise: return "Exercise"
        }
    }

    public var symbol: String {
        switch self {
        case .warmup: return StepLabels.symbol(.warmup)
        case .active: return StepLabels.symbol(.active)
        case .recovery: return StepLabels.symbol(.recovery)
        case .rest: return StepLabels.symbol(.rest)
        case .cooldown: return StepLabels.symbol(.cooldown)
        case .repeatBlock: return "repeat"
        case .exercise: return "dumbbell"
        }
    }

    /// What the "+" menu lists for a sport.
    public static func menu(for sport: Sport) -> [StepPreset] {
        sport == .strength ? [.exercise, .rest, .repeatBlock] : [.warmup, .active, .recovery, .rest, .cooldown, .repeatBlock]
    }

    /// Presets that make sense inside a repeat.
    public static func repeatMenu(for sport: Sport) -> [StepPreset] {
        sport == .strength ? [.exercise, .rest] : [.active, .recovery, .rest]
    }
}

public enum StepPresets {
    static func step(_ role: StepRole, _ measure: StepMeasure, level: Double? = nil, _ ctx: StepContext,
                     swim stroke: SwimStroke? = nil) -> StructureNode {
        var n = StructureNode.step(id: StepTree.newId("s"), role: role, measure: measure)
        n.target = StepTargets.natural(level: level ?? StepTargets.level(for: role), role: role, context: ctx)
        if ctx.sport == .swim, role != .rest { n.swim = SwimStepOptions(stroke: stroke ?? .free) }
        return n
    }

    static func exercise(_ name: String, sets: Int, reps: Int? = nil, seconds: Double? = nil, restSec: Double = 90) -> StructureNode {
        let p = StrengthPrescription(exercise: name, sets: sets, reps: seconds == nil ? (reps ?? 8) : nil,
                                     durationSec: seconds, restSec: restSec)
        return StructureNode(kind: .step, id: StepTree.newId("s"), role: .active,
                             measure: seconds.map { .time($0) } ?? .reps(p.reps ?? 8), strength: p)
    }

    /// A fresh node for `preset` with sensible defaults for the sport.
    public static func node(_ preset: StepPreset, context ctx: StepContext) -> StructureNode {
        let swim = ctx.sport == .swim, row = ctx.sport == .row
        switch preset {
        case .warmup:
            if swim { return step(.warmup, .distance(400), ctx) }
            if ctx.sport == .bike {
                var n = step(.warmup, .time(600), ctx)
                n.target = StepTargets.make(.ramp, level: 0.65, context: ctx)
                return n
            }
            return step(.warmup, .time(ctx.sport == .run ? 900 : 600), ctx)
        case .active:
            if swim { return step(.active, .distance(100), level: 1.0, ctx) }
            if row { return step(.active, .distance(500), level: 1.02, ctx) }
            return step(.active, .time(300), level: 1.0, ctx)
        case .recovery:
            if swim { return step(.rest, .time(30), ctx) }
            return step(.recovery, .time(ctx.sport == .bike ? 180 : 120), ctx)
        case .rest:
            return StructureNode.step(id: StepTree.newId("s"), role: .rest, measure: .time(swim ? 30 : 60))
        case .cooldown:
            if swim { return step(.cooldown, .distance(200), ctx, swim: .choice) }
            return step(.cooldown, .time(600), ctx)
        case .repeatBlock:
            if ctx.sport == .strength {
                return .repeatBlock(id: StepTree.newId("r"), count: 3, steps: [exercise("Push-up", sets: 1, reps: 12, restSec: 0),
                                                                               exercise("Air squat", sets: 1, reps: 15, restSec: 60)])
            }
            let inner = swim ? [node(.active, context: ctx), node(.recovery, context: ctx)]
                             : [node(.active, context: ctx), node(.recovery, context: ctx)]
            return .repeatBlock(id: StepTree.newId("r"), count: swim ? 8 : 5, steps: inner)
        case .exercise:
            return exercise("", sets: 3, reps: 8)
        }
    }
}

// MARK: - Templates

/// A whole workout to start from ("6 × 400 m", "3 × 10 min threshold").
public struct WorkoutTemplate: Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    /// one line under the name: "Track intervals", "Sweet spot"
    public var detail: String
    public var intensity: IntensityClass
    public var nodes: [StructureNode]
}

public enum WorkoutTemplates {
    public static func all(context ctx: StepContext) -> [WorkoutTemplate] {
        typealias S = StepPresets
        func s(_ role: StepRole, _ m: StepMeasure, _ level: Double? = nil, stroke: SwimStroke? = nil) -> StructureNode {
            S.step(role, m, level: level, ctx, swim: stroke)
        }
        func rep(_ n: Int, _ steps: StructureNode...) -> StructureNode { .repeatBlock(id: StepTree.newId("r"), count: n, steps: steps) }
        func t(_ id: String, _ name: String, _ detail: String, _ intensity: IntensityClass, _ nodes: StructureNode...) -> WorkoutTemplate {
            WorkoutTemplate(id: id, name: name, detail: detail, intensity: intensity, nodes: nodes)
        }
        let min = 60.0
        switch ctx.sport {
        case .run:
            return [
                t("run-400", "6 \u{00D7} 400 m", "Track intervals", .high,
                  s(.warmup, .time(15 * min)), rep(6, s(.active, .distance(400), 1.12), s(.recovery, .time(90))), s(.cooldown, .time(10 * min))),
                t("run-1k", "5 \u{00D7} 1 km", "VO\u{2082}max", .high,
                  s(.warmup, .time(15 * min)), rep(5, s(.active, .distance(1000), 1.05), s(.recovery, .time(2 * min))), s(.cooldown, .time(10 * min))),
                t("run-thr", "3 \u{00D7} 10 min threshold", "Cruise intervals", .threshold,
                  s(.warmup, .time(15 * min)), rep(3, s(.active, .time(10 * min), 1.0), s(.recovery, .time(2 * min))), s(.cooldown, .time(10 * min))),
                t("run-tempo", "Tempo 20 min", "Steady and strong", .tempo,
                  s(.warmup, .time(15 * min)), s(.active, .time(20 * min), 0.94), s(.cooldown, .time(10 * min))),
                t("run-strides", "Easy + strides", "35 min easy, 6 strides", .endurance,
                  s(.warmup, .time(35 * min)), rep(6, s(.active, .time(20), 1.15), s(.recovery, .time(60))), s(.cooldown, .time(5 * min))),
            ]
        case .bike:
            return [
                t("bike-ss", "2 \u{00D7} 20 min sweet spot", "Sweet spot", .tempo,
                  S.node(.warmup, context: ctx), rep(2, s(.active, .time(20 * min), 0.9), s(.recovery, .time(5 * min), 0.52)), s(.cooldown, .time(10 * min), 0.5)),
                t("bike-thr", "3 \u{00D7} 10 min threshold", "Threshold", .threshold,
                  S.node(.warmup, context: ctx), rep(3, s(.active, .time(10 * min), 0.98), s(.recovery, .time(5 * min), 0.52)), s(.cooldown, .time(10 * min), 0.5)),
                t("bike-vo2", "5 \u{00D7} 4 min VO\u{2082}max", "Hard, short rests", .high,
                  S.node(.warmup, context: ctx), rep(5, s(.active, .time(4 * min), 1.15), s(.recovery, .time(4 * min), 0.5)), s(.cooldown, .time(10 * min), 0.5)),
                t("bike-end", "Endurance 90 min", "Zone 2", .endurance, s(.active, .time(90 * min), 0.7)),
            ]
        case .swim:
            return [
                t("swim-100", "8 \u{00D7} 100 m", "CSS pace", .threshold,
                  s(.warmup, .distance(400)), rep(8, s(.active, .distance(100), 1.0), s(.rest, .time(20))), s(.cooldown, .distance(200), stroke: .choice)),
                t("swim-50", "10 \u{00D7} 50 m fast", "Speed", .high,
                  s(.warmup, .distance(300)), rep(10, s(.active, .distance(50), 1.08), s(.rest, .time(30))), s(.cooldown, .distance(200), stroke: .choice)),
                t("swim-200", "4 \u{00D7} 200 m", "Threshold", .threshold,
                  s(.warmup, .distance(400)), rep(4, s(.active, .distance(200), 0.98), s(.rest, .time(30))), s(.cooldown, .distance(200), stroke: .choice)),
            ]
        case .row:
            return [
                t("row-1k", "4 \u{00D7} 1000 m", "Threshold", .threshold,
                  s(.warmup, .time(10 * min)), rep(4, s(.active, .distance(1000), 1.02), s(.recovery, .time(3 * min))), s(.cooldown, .time(5 * min))),
                t("row-2k", "3 \u{00D7} 2000 m", "Steady state", .tempo,
                  s(.warmup, .time(10 * min)), rep(3, s(.active, .distance(2000), 0.96), s(.recovery, .time(4 * min))), s(.cooldown, .time(5 * min))),
            ]
        case .strength:
            return [
                t("str-full", "Full body", "Squat, press, row, plank", .unknown,
                  S.exercise("Back squat", sets: 4, reps: 6, restSec: 120), S.exercise("Bench press", sets: 4, reps: 6, restSec: 120),
                  S.exercise("Bent-over row", sets: 3, reps: 8), S.exercise("Plank", sets: 3, seconds: 45, restSec: 60)),
                t("str-lower", "Lower body", "Squat, hinge, lunge", .unknown,
                  S.exercise("Back squat", sets: 4, reps: 5, restSec: 150), S.exercise("Romanian deadlift", sets: 3, reps: 8, restSec: 120),
                  S.exercise("Walking lunge", sets: 3, reps: 10), S.exercise("Calf raise", sets: 3, reps: 15, restSec: 60)),
            ]
        default:
            return []
        }
    }
}
