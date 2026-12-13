import Foundation

// The step editor's state: the steps being edited (sent to the server as `structure`, exactly the
// shape `GET /api/workouts/:id` returns), an undo history, the totals shown above the list, row copy,
// and the per-step edits behind the step sheet. Shared by "Edit workout" and "New workout".

/// The steps of a workout being edited, with undo.
public struct StepsDraft: Hashable, Sendable {
    public private(set) var nodes: [StructureNode]
    public var poolLengthM: Double?
    private var history: [[StructureNode]] = []
    public static let historyLimit = 50

    public init(nodes: [StructureNode] = [], poolLengthM: Double? = nil) {
        self.nodes = nodes; self.poolLengthM = poolLengthM
    }

    public init(_ structure: WorkoutStructure?) {
        self.init(nodes: structure?.steps ?? [], poolLengthM: structure?.poolLengthM)
    }

    public var isEmpty: Bool { nodes.isEmpty }
    /// What the server gets (nil = no steps).
    public var structure: WorkoutStructure? { nodes.isEmpty ? nil : WorkoutStructure(steps: nodes, poolLengthM: poolLengthM) }
    public var rows: [StepTree.Row] { StepTree.rows(nodes) }
    public var canUndo: Bool { !history.isEmpty }

    public func node(at path: NodePath) -> StructureNode? { StepTree.node(nodes, at: path) }
    public func path(of id: String) -> NodePath? { StepTree.path(of: id, in: nodes) }

    /// Apply an edit; recorded for undo when it changed something. Returns whether it did.
    @discardableResult
    public mutating func apply(_ edit: ([StructureNode]) -> [StructureNode]) -> Bool {
        let next = edit(nodes)
        guard next != nodes else { return false }
        history.append(nodes)
        if history.count > Self.historyLimit { history.removeFirst(history.count - Self.historyLimit) }
        nodes = next
        return true
    }

    /// Back to the steps before the last edit.
    @discardableResult
    public mutating func undo() -> Bool {
        guard let last = history.popLast() else { return false }
        nodes = last
        return true
    }

    // MARK: Edits

    @discardableResult
    public mutating func add(_ node: StructureNode, to parent: NodePath = []) -> Bool {
        apply { StepTree.append($0, node, to: parent) }
    }

    /// A deleted node and where it was, for the undo toast.
    public struct Deleted: Hashable, Sendable {
        public var node: StructureNode
        /// the repeat it was in (nil = the top level)
        public var parentId: String?
        public var index: Int
        /// index of its top-level ancestor (where it returns when its repeat is gone)
        public var topIndex: Int
    }

    /// Delete the node at `path`; returns it and its place (for undo).
    @discardableResult
    public mutating func delete(at path: NodePath) -> Deleted? {
        guard let n = node(at: path), let index = path.last, let top = path.first else { return nil }
        let parentId = path.count > 1 ? node(at: Array(path.dropLast()))?.id : nil
        return apply { StepTree.remove($0, at: path) } ? Deleted(node: n, parentId: parentId, index: index, topIndex: top) : nil
    }

    /// Put a deleted node back where it was, even after other edits; at the top level when its
    /// repeat is gone. No-op when it is already there.
    @discardableResult
    public mutating func restore(_ d: Deleted) -> Bool {
        guard path(of: d.node.id) == nil else { return false }
        return apply { nodes in
            if let pid = d.parentId, let parent = StepTree.path(of: pid, in: nodes), let kids = StepTree.node(nodes, at: parent)?.steps {
                let out = StepTree.insert(nodes, d.node, at: parent + [min(d.index, kids.count)])
                if out != nodes { return out }
            }
            let at = d.parentId == nil ? d.index : d.topIndex
            return StepTree.insert(nodes, d.node, at: [min(at, nodes.count)])
        }
    }

    @discardableResult
    public mutating func duplicate(at path: NodePath) -> Bool { apply { StepTree.duplicate($0, at: path) } }

    /// Replace the node at `path` (the step sheet's Done). The id is kept.
    @discardableResult
    public mutating func replace(at path: NodePath, with node: StructureNode) -> Bool {
        apply { StepTree.update($0, at: path) { old in var n = node; n.id = old.id; return n } }
    }

    @discardableResult
    public mutating func moveRow(from: Int, to: Int) -> Bool { apply { StepTree.moveRow($0, from: from, to: to) } }

    @discardableResult
    public mutating func setCount(at path: NodePath, _ count: Int) -> Bool { apply { StepTree.setCount($0, at: path, count) } }

    @discardableResult
    public mutating func setLabel(at path: NodePath, _ label: String) -> Bool {
        let t = label.trimmingCharacters(in: .whitespacesAndNewlines)
        return apply { StepTree.update($0, at: path) { var n = $0; n.label = t.isEmpty ? nil : t; return n } }
    }

    @discardableResult
    public mutating func wrapInRepeat(at path: NodePath) -> Bool { apply { StepTree.wrapInRepeat($0, at: path) } }

    @discardableResult
    public mutating func unwrap(at path: NodePath) -> Bool { apply { StepTree.unwrap($0, at: path) } }

    @discardableResult
    public mutating func unroll(at path: NodePath) -> Bool { apply { StepTree.unroll($0, at: path) } }

    /// Replace every step (a template, or pasted text); undoable.
    @discardableResult
    public mutating func replaceAll(_ nodes: [StructureNode], poolLengthM: Double? = nil) -> Bool {
        let changed = apply { _ in nodes }
        if let poolLengthM { self.poolLengthM = poolLengthM }
        return changed
    }

    /// Remove the targets the sport cannot use (after a sport change); undoable.
    @discardableResult
    public mutating func clearMisfitTargets(sport: Sport) -> Bool {
        apply { StepTargets.clearingMisfits($0, sport: sport) }
    }

    @discardableResult
    public mutating func append(contentsOf more: [StructureNode]) -> Bool { apply { $0 + more } }

    /// Problems that block saving (the editor's controls keep values in range, so these are rare:
    /// steps from elsewhere with a zero duration, repeats without a count).
    public var errors: [String] {
        var out: [String] = []
        func walk(_ list: [StructureNode]) {
            for n in list {
                if n.kind == .repeat {
                    if (n.count ?? 0) < 1 { out.append("A repeat needs a count of at least 1") }
                    walk(n.steps ?? [])
                    continue
                }
                guard let m = n.measure else { out.append("A step has no duration"); continue }
                switch m.type {
                case .time where !((m.sec ?? 0) > 0): out.append("A step has no duration")
                case .distance where !((m.m ?? 0) > 0): out.append("A step has no distance")
                case .reps where !((m.n ?? 0) > 0): out.append("An exercise has no reps")
                default: break
                }
            }
        }
        walk(nodes)
        return out
    }
}

// MARK: - Totals

/// The totals above the editor: estimated time, distance (when every step's distance is known or
/// follows from a pace target), time spent in work (active) steps and the number of steps once
/// repeats are expanded.
public struct StepsSummary: Hashable, Sendable {
    public var totalSec: Double
    /// seconds in `active` steps (repeats expanded), estimated like `totalSec`
    public var workSec: Double = 0
    public var distanceM: Double?
    public var stepCount: Int
    public var exerciseCount: Int
    public var setCount: Int
    /// some durations are estimates (distance steps, lap-button steps, strength sets)
    public var isEstimate: Bool

    public static func make(_ nodes: [StructureNode], sport: Sport) -> StepsSummary {
        var distance: Double? = 0
        var estimate = false
        func dist(_ n: StructureNode) -> Double? {
            if n.kind == .repeat {
                let block = (n.steps ?? []).reduce(Double?(0)) { acc, c in
                    guard let acc, let d = dist(c) else { return nil }
                    return acc + d
                }
                return block.map { $0 * Double(max(1, n.count ?? 1)) }
            }
            if n.strength != nil { return nil }
            guard let m = n.measure else { return nil }
            switch m.type {
            case .distance: estimate = true; return m.m
            case .time:
                if let v = WorkoutScreenModel.paceMps(n.target) { return (m.sec ?? 0) * v }
                return n.role == .rest ? 0 : nil
            case .lapButton: estimate = true; return nil
            default: return nil
            }
        }
        for n in nodes {
            if let d = dist(n), let acc = distance { distance = acc + d } else { distance = nil }
        }
        let steps = StepTree.allSteps(nodes)
        let strength = steps.compactMap(\.strength)
        if !strength.isEmpty { estimate = true }
        if steps.contains(where: { $0.measure?.type == .lapButton }) { estimate = true }
        let total = nodes.reduce(0.0) { $0 + WorkoutScreenModel.stepSeconds($1, sport: sport) }
        func work(_ n: StructureNode) -> Double {
            if n.kind == .repeat {
                return (n.steps ?? []).reduce(0.0) { $0 + work($1) } * Double(max(1, n.count ?? 1))
            }
            return n.role == .active ? WorkoutScreenModel.stepSeconds(n, sport: sport) : 0
        }
        return StepsSummary(totalSec: total, workSec: nodes.reduce(0.0) { $0 + work($1) }, distanceM: (distance ?? 0) > 0 && sport != .strength ? distance : nil,
                            stepCount: StepTree.unrolledCount(nodes), exerciseCount: strength.count,
                            setCount: strength.reduce(0) { $0 + $1.sets }, isEstimate: estimate)
    }
}

// MARK: - Row copy

/// What one row of the editor says.
public struct StepEditorRow: Hashable, Sendable {
    public var title: String
    /// target, cue and sport options on one line
    public var detail: String?
    /// "5:00", "400 m", "4 × 6"
    public var amount: String
    /// zone ramp index 1…7 for the leading dot (nil for strength and repeats)
    public var zone: Int?
    public var accessibilityLabel: String

    public static func step(_ n: StructureNode, sport: Sport, units: UnitSystem) -> StepEditorRow {
        let base = WorkoutScreenModel.stepRow(n, sport: sport, units: units, depth: 0)
        let title: String
        if let s = n.strength { title = s.exercise.isEmpty ? "Exercise" : s.exercise }
        else if let label = n.label, !label.isEmpty { title = label }
        else { title = StepLabels.role(n.role, sport: sport) }
        let amount: String
        if n.strength == nil, let m = n.measure, m.type == .time { amount = StepFormat.time(m.sec ?? 0) }
        else { amount = base.amountText }
        let detail = [base.targetText, base.note].compactMap { $0 }.joined(separator: Format.dot)
        var spoken = [title, amount]
        if !detail.isEmpty { spoken.append(detail) }
        if n.strength == nil, n.label != nil, let role = n.role { spoken.append(StepLabels.role(role, sport: sport)) }
        return StepEditorRow(title: title, detail: detail.isEmpty ? nil : detail, amount: amount,
                             zone: n.strength == nil && sport != .strength ? base.rampIndex : nil,
                             accessibilityLabel: spoken.filter { !$0.isEmpty }.joined(separator: ", "))
    }

    /// A repeat's header: "Repeat" (or its label), and the block's total ("4 × 6:30 · 26 min").
    public static func repeatHeader(_ n: StructureNode, sport: Sport) -> StepEditorRow {
        let count = max(1, n.count ?? 1)
        let block = (n.steps ?? []).reduce(0.0) { $0 + WorkoutScreenModel.stepSeconds($1, sport: sport) }
        let total = block * Double(count)
        let title = (n.label?.isEmpty == false ? n.label! : (sport == .strength ? "Circuit" : "Repeat"))
        let amount = total > 0 ? StepFormat.time(total) : ""
        return StepEditorRow(title: title, detail: nil, amount: amount, zone: nil,
                             accessibilityLabel: "\(title), \(count) times" + (amount.isEmpty ? "" : ", \(amount) in total"))
    }
}

public enum StepFormat {
    /// 20 → "20 s", 90 → "1:30", 900 → "15 min", 4500 → "1 h 15 min", 3725 → "1:02:05"
    public static func time(_ seconds: Double) -> String {
        let t = Int(seconds.rounded())
        if t < 60 { return "\(t)\(Format.unitSpace)s" }
        let h = t / 3600, m = (t % 3600) / 60, s = t % 60
        if s == 0 {
            if h == 0 { return "\(m)\(Format.unitSpace)min" }
            return m == 0 ? "\(h)\(Format.unitSpace)h" : "\(h)\(Format.unitSpace)h \(m)\(Format.unitSpace)min"
        }
        return h > 0 ? "\(h):\(zeroPad(m, 2)):\(zeroPad(s, 2))" : "\(m):\(zeroPad(s, 2))"
    }
}

// MARK: - Step sheet edits

/// How a step is measured in the sheet.
public enum MeasureKind: String, CaseIterable, Hashable, Sendable, Identifiable {
    case time, distance, lapButton
    public var id: String { rawValue }
    public var label: String {
        switch self {
        case .time: return "Time"
        case .distance: return "Distance"
        case .lapButton: return "Open"
        }
    }

    public init(_ m: StepMeasure?) {
        switch m?.type {
        case .distance?: self = .distance
        case .lapButton?: self = .lapButton
        default: self = .time
        }
    }
}

public enum StepEdit {
    /// Switch between time, distance and lap button, converting at the step's pace (or a typical one)
    /// to a round number: distance to 100 m (25 m for swim), time to 30 s.
    public static func setMeasure(_ n: StructureNode, to kind: MeasureKind, context ctx: StepContext) -> StructureNode {
        var out = n
        guard MeasureKind(n.measure) != kind || n.measure == nil else { return n }
        let speed = WorkoutScreenModel.paceMps(n.target) ?? WorkoutScreenModel.typicalSpeed(ctx.sport)
        let sec = n.measure?.type == .time ? (n.measure?.sec ?? 300) : nil
        let m = n.measure?.type == .distance ? (n.measure?.m ?? 1000) : nil
        switch kind {
        case .time:
            let s = m.map { $0 / speed } ?? 300
            out.measure = .time(max(30, (s / 30).rounded() * 30))
        case .distance:
            let grain: Double = ctx.sport == .swim ? 25 : (ctx.sport == .row ? 50 : 100)
            let d = sec.map { $0 * speed } ?? (ctx.sport == .swim ? 100 : 1000)
            out.measure = .distance(max(grain, (d / grain).rounded() * grain))
        case .lapButton:
            out.measure = .lapButton
        }
        return out
    }

    /// Change the target kind, seeding a value at the step's current level (or its role's).
    public static func setTarget(_ n: StructureNode, to kind: TargetKind, context ctx: StepContext) -> StructureNode {
        guard TargetKind(n.target) != kind else { return n }
        var out = n
        let current = n.target.map { WorkoutScreenModel.intensityFraction($0, role: n.role, sport: ctx.sport) }
        out.target = StepTargets.make(kind, level: current ?? StepTargets.level(for: n.role), context: ctx)
        return out
    }

    /// Strength: reps ↔ timed sets; the measure mirrors the prescription (as the text parser does).
    public static func setStrength(_ n: StructureNode, _ change: (inout StrengthPrescription) -> Void) -> StructureNode {
        var out = n
        var p = n.strength ?? StrengthPrescription(exercise: "", sets: 3, reps: 8)
        change(&p)
        p.sets = max(1, p.sets)
        if let r = p.reps { p.reps = max(1, r) }
        out.strength = p
        if let d = p.durationSec, p.reps == nil { out.measure = .time(max(1, d)) } else { out.measure = .reps(p.reps ?? 8) }
        return out
    }

    /// Clean up before the step goes back into the list: an unnamed exercise is "Exercise", blank
    /// texts are dropped.
    public static func finalized(_ n: StructureNode) -> StructureNode {
        var out = n
        func clean(_ s: String?) -> String? {
            let t = (s ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return t.isEmpty ? nil : t
        }
        out.label = clean(n.label)
        out.cue = clean(n.cue)
        if var p = n.strength {
            p.exercise = clean(p.exercise) ?? "Exercise"
            out.strength = p
        }
        return out
    }
}
