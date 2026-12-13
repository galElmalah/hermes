import SwiftUI
import CadenceKit

// The sheets behind a tap on a row: a step (type, name, time/distance/open, target, swim stroke, cue),
// an exercise (sets × reps or time, load, effort, rest) and a repeat (count, name, ungroup/expand).
// Each edits a local copy; Done hands it back, Cancel drops it.

/// Edit one endurance step.
@MainActor
struct StepSheet: View {
    let context: StepContext
    let isNew: Bool
    let onDone: (StructureNode) -> Void
    let onDelete: () -> Void
    @State private var node: StructureNode
    @State private var openPace: PaceEnd? = nil
    @Environment(\.dismiss) private var dismiss
    @Environment(\.hermesAccent) private var accent

    enum PaceEnd { case fast, slow }

    init(node: StructureNode, context: StepContext, isNew: Bool, onDone: @escaping (StructureNode) -> Void, onDelete: @escaping () -> Void) {
        self.context = context; self.isNew = isNew; self.onDone = onDone; self.onDelete = onDelete
        _node = State(initialValue: node)
    }

    private var sport: Sport { context.sport }
    private var role: StepRole { node.role ?? .active }

    var body: some View {
        let c = Theme.colors(accent)
        NavigationStack {
            Form {
                Section {
                    RolePicker(role: Binding(get: { role }, set: { node.role = $0 }), sport: sport)
                        .listRowInsets(EdgeInsets(top: Theme.Space.xs, leading: Theme.Space.xs, bottom: Theme.Space.xs, trailing: Theme.Space.xs))
                    TextField("Name", text: Binding(get: { node.label ?? "" }, set: { node.label = $0 }),
                              prompt: Text(StepLabels.role(role, sport: sport) + " (optional name)"))
                        .accessibilityIdentifier("step-name")
                }
                .listRowBackground(c.surface1)

                durationSection(c)
                targetSection(c)

                if sport == .swim && role != .rest {
                    // the row says "Stroke"; a section header saying it again added nothing
                    Section {
                        Picker("Stroke", selection: Binding(get: { node.swim?.stroke ?? .free }, set: { s in
                            var o = node.swim ?? SwimStepOptions(); o.stroke = s; node.swim = o
                        })) {
                            ForEach(SwimStroke.knownCases, id: \.self) { s in Text(StepSheet.strokeName(s)).tag(s) }
                        }
                    }
                    .listRowBackground(c.surface1)
                }

                Section {
                    TextField("Cue", text: Binding(get: { node.cue ?? "" }, set: { node.cue = $0 }),
                              prompt: Text("\u{201C}Relax the shoulders\u{201D}"), axis: .vertical)
                        .lineLimit(1...4)
                        .accessibilityIdentifier("step-cue")
                } header: {
                    Text("Note")
                } footer: {
                    Text("Shown on your watch during the step.")
                }
                .listRowBackground(c.surface1)

                if !isNew {
                    Section {
                        Button("Delete step", role: .destructive) { onDelete(); dismiss() }
                            .frame(maxWidth: .infinity)
                            .accessibilityIdentifier("step-delete")
                    }
                    .listRowBackground(c.surface1)
                }
            }
            .scrollContentBackground(.hidden)
            .screenBackground()
            .animation(Theme.Motion.snappy, value: MeasureKind(node.measure))
            .animation(Theme.Motion.snappy, value: TargetKind(node.target))
            .animation(Theme.Motion.snappy, value: openPace)
            .navigationTitle(isNew ? "New step" : "Edit step")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { onDone(StepEdit.finalized(node)); dismiss() }
                        .fontWeight(.semibold)
                        .disabled(!StepsDraft(nodes: [node]).errors.isEmpty)
                        .accessibilityIdentifier("step-done")
                }
            }
        }
        .accessibilityIdentifier("step-sheet")
    }

    // MARK: Duration

    @ViewBuilder
    private func durationSection(_ c: ThemeColors) -> some View {
        let kind = MeasureKind(node.measure)
        Section {
            Picker("Measure by", selection: Binding(get: { kind }, set: { k in node = StepEdit.setMeasure(node, to: k, context: context) })) {
                ForEach(MeasureKind.allCases) { Text($0.label).tag($0) }
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("step-measure")
            switch kind {
            case .time:
                DurationWheel(seconds: Binding(get: { node.measure?.sec ?? 0 }, set: { node.measure = .time($0) }))
            case .distance:
                DistanceField(metres: Binding(get: { node.measure?.m ?? 0 }, set: { node.measure = .distance($0) }),
                              sport: sport, units: context.units)
            case .lapButton:
                Label("Ends when you press the lap button.", systemImage: "hand.tap")
                    .font(Theme.Typography.bodySmall)
                    .foregroundStyle(c.fg2)
            }
        } header: {
            Text("Duration")
        }
        .listRowBackground(c.surface1)
    }

    // MARK: Target

    @ViewBuilder
    private func targetSection(_ c: ThemeColors) -> some View {
        let kind = TargetKind(node.target)
        let kinds = TargetKind.kinds(for: sport).contains(kind) ? TargetKind.kinds(for: sport) : TargetKind.kinds(for: sport) + [kind]
        Section {
            // the section is "Target"; the row picks its kind ("Type: Pace"), not "Target" again
            Picker("Type", selection: Binding(get: { kind }, set: { k in openPace = nil; node = StepEdit.setTarget(node, to: k, context: context) })) {
                ForEach(kinds) { k in Label(k.label(sport: sport), systemImage: k.symbol).tag(k) }
            }
            .pickerStyle(.menu)
            .accessibilityIdentifier("step-target-kind")
            targetEditor(kind, c)
        } header: {
            Text("Target")
        } footer: {
            if let t = node.target, kind != .none, kind != .pace, let text = WorkoutScreenModel.targetText(t, sport: sport, units: context.units) {
                Text(text)
            }
        }
        .listRowBackground(c.surface1)
    }

    @ViewBuilder
    private func targetEditor(_ kind: TargetKind, _ c: ThemeColors) -> some View {
        switch kind {
        case .none:
            EmptyView()
        case .pace:
            paceRow("Fastest", end: .fast)
            paceRow("Slowest", end: .slow)
        case .hrZone:
            let top = max(5, node.target?.zone ?? 1)
            Picker("Zone", selection: Binding(get: { node.target?.zone ?? 2 }, set: { node.target?.zone = $0 })) {
                ForEach(1...top, id: \.self) { Text("Z\($0)").tag($0) }
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("step-hr-zone")
        case .ramp:
            let unit = node.target?.basis == "hr_pct_lthr" ? "% LTHR" : (node.target?.basis == "pace_pct" ? "% pace" : "% FTP")
            Stepper(value: Binding(get: { node.target?.from ?? 50 }, set: { node.target?.from = $0 }), in: 20...200, step: 1) {
                valueRow("Start", Format.number(node.target?.from ?? 50) + unit, c)
            }
            Stepper(value: Binding(get: { node.target?.to ?? 75 }, set: { node.target?.to = $0 }), in: 20...200, step: 1) {
                valueRow("End", Format.number(node.target?.to ?? 75) + unit, c)
            }
        default:
            if let spec = kind.rangeSpec {
                RangeSteppers(low: Binding(get: { node.target?.low ?? spec.min }, set: { node.target?.low = $0 }),
                              high: Binding(get: { node.target?.high ?? spec.min }, set: { node.target?.high = $0 }),
                              unit: spec.unit, step: spec.step, bounds: spec.min...spec.max)
            }
        }
    }

    private func valueRow(_ title: String, _ value: String, _ c: ThemeColors) -> some View {
        HStack {
            Text(title)
            Spacer()
            Text(value).monospacedDigit().foregroundStyle(c.fg2)
        }
    }

    /// One end of a pace range: lowMps is the slower bound, highMps the faster (domain.ts).
    private func paceRow(_ title: String, end: PaceEnd) -> some View {
        let basis = PaceMath.basis(sport: sport, units: context.units)
        let mps = end == .fast ? (node.target?.highMps ?? 0) : (node.target?.lowMps ?? 0)
        let secs = PaceMath.seconds(mps, sport: sport, units: context.units)
        let binding = Binding<Int>(get: { secs }, set: { v in
            let s = max(1, v)
            let new = PaceMath.mps(Double(s), sport: sport, units: context.units)
            if end == .fast {
                node.target?.highMps = new
                if (node.target?.lowMps ?? 0) > new { node.target?.lowMps = new }
            } else {
                node.target?.lowMps = new
                if (node.target?.highMps ?? .infinity) < new { node.target?.highMps = new }
            }
        })
        return ExpandingRow(title: title, isOpen: openPace == end, toggle: { openPace = openPace == end ? nil : end }) {
            Text(PaceMath.clock(secs) + Format.unitSpace + basis.label)
        } editor: {
            PaceWheel(seconds: binding, unit: basis.label)
        }
        .accessibilityIdentifier(end == .fast ? "step-pace-fast" : "step-pace-slow")
    }

    static func strokeName(_ s: SwimStroke) -> String {
        switch s {
        case .free: return "Freestyle"
        case .back: return "Backstroke"
        case .breast: return "Breaststroke"
        case .fly: return "Butterfly"
        case .im: return "IM"
        case .choice: return "Choice"
        case .kick: return "Kick"
        case .drill: return "Drill"
        case .unknown: return "Other"
        }
    }
}

/// Edit one strength exercise: sets × reps (or timed sets), load, effort, rest.
@MainActor
struct ExerciseSheet: View {
    let units: UnitSystem
    let isNew: Bool
    let onDone: (StructureNode) -> Void
    let onDelete: () -> Void
    @State private var node: StructureNode
    @State private var weightText = ""
    @FocusState private var nameFocused: Bool
    @FocusState private var weightFocused: Bool
    @Environment(\.dismiss) private var dismiss
    @Environment(\.hermesAccent) private var accent

    static let suggestions = ["Back squat", "Deadlift", "Bench press", "Overhead press", "Pull-up", "Bent-over row",
                              "Romanian deadlift", "Walking lunge", "Push-up", "Plank", "Hip thrust", "Calf raise"]

    init(node: StructureNode, units: UnitSystem, isNew: Bool, onDone: @escaping (StructureNode) -> Void, onDelete: @escaping () -> Void) {
        self.units = units; self.isNew = isNew; self.onDone = onDone; self.onDelete = onDelete
        _node = State(initialValue: node)
        if let kg = node.strength?.weightKg {
            let v = units == .imperial ? kg / 0.45359237 : kg
            _weightText = State(initialValue: Format.number(v, decimals: 1, trim: true))
        }
    }

    private var p: StrengthPrescription { node.strength ?? StrengthPrescription(exercise: "", sets: 3, reps: 8) }
    private func edit(_ change: (inout StrengthPrescription) -> Void) { node = StepEdit.setStrength(node, change) }
    private var timed: Bool { p.reps == nil && p.durationSec != nil }

    var body: some View {
        let c = Theme.colors(accent)
        NavigationStack {
            Form {
                Section {
                    TextField("Exercise", text: Binding(get: { p.exercise }, set: { v in edit { $0.exercise = v } }), prompt: Text("Exercise name"))
                        .font(Theme.Typography.title3)
                        .focused($nameFocused)
                        .submitLabel(.done)
                        .accessibilityIdentifier("exercise-name")
                    if p.exercise.trimmingCharacters(in: .whitespaces).isEmpty {
                        suggestionsRow(c)
                    }
                }
                .listRowBackground(c.surface1)

                Section("Sets and reps") {
                    Stepper(value: Binding(get: { p.sets }, set: { v in edit { $0.sets = v } }), in: 1...20) {
                        valueRow("Sets", "\(p.sets)", c)
                    }
                    .accessibilityIdentifier("exercise-sets")
                    Picker("Each set", selection: Binding(get: { timed }, set: { t in
                        edit { if t { $0.reps = nil; $0.durationSec = $0.durationSec ?? 45 } else { $0.durationSec = nil; $0.reps = $0.reps ?? 8 } }
                    })) {
                        Text("Reps").tag(false)
                        Text("Time").tag(true)
                    }
                    .pickerStyle(.segmented)
                    if timed {
                        DurationWheel(seconds: Binding(get: { p.durationSec ?? 45 }, set: { v in edit { $0.durationSec = max(1, v) } }),
                                      showHours: false, accessibilityName: "Time per set")
                    } else {
                        Stepper(value: Binding(get: { p.reps ?? 8 }, set: { v in edit { $0.reps = v } }), in: 1...100) {
                            valueRow("Reps", "\(p.reps ?? 8)", c)
                        }
                        .accessibilityIdentifier("exercise-reps")
                    }
                }
                .listRowBackground(c.surface1)

                Section {
                    HStack {
                        Text("Weight")
                        Spacer()
                        TextField("Body weight", text: $weightText)
                            .keyboardType(.decimalPad)
                            .multilineTextAlignment(.trailing)
                            .focused($weightFocused)
                            .frame(maxWidth: 140)
                            .onChange(of: weightText) { _, t in
                                let v = Double(t.replacingOccurrences(of: ",", with: "."))
                                edit { $0.weightKg = v.map { units == .imperial ? $0 * 0.45359237 : $0 } }
                            }
                            .accessibilityIdentifier("exercise-weight")
                        Text(units == .imperial ? "lb" : "kg").foregroundStyle(c.fg3)
                    }
                    Toggle("Effort (RPE)", isOn: Binding(get: { p.rpe != nil }, set: { on in edit { $0.rpe = on ? 8 : nil } }))
                    if let rpe = p.rpe {
                        Stepper(value: Binding(get: { rpe }, set: { v in edit { $0.rpe = v } }), in: 1...10, step: 0.5) {
                            valueRow("RPE", Format.number(rpe, decimals: 1, trim: true), c)
                        }
                    }
                } header: {
                    Text("Load")
                } footer: {
                    Text("Leave the weight empty for body weight.")
                }
                .listRowBackground(c.surface1)

                Section("Rest") {
                    Stepper(value: Binding(get: { p.restSec ?? 0 }, set: { v in edit { $0.restSec = v > 0 ? v : nil } }), in: 0...600, step: 15) {
                        valueRow("Between sets", (p.restSec ?? 0) > 0 ? StepFormat.time(p.restSec ?? 0) : "None", c)
                    }
                    .accessibilityIdentifier("exercise-rest")
                }
                .listRowBackground(c.surface1)

                Section("Note") {
                    TextField("Cue", text: Binding(get: { node.cue ?? "" }, set: { node.cue = $0 }), prompt: Text("Tempo, setup, cues"), axis: .vertical)
                        .lineLimit(1...4)
                }
                .listRowBackground(c.surface1)

                if !isNew {
                    Section {
                        Button("Delete exercise", role: .destructive) { onDelete(); dismiss() }
                            .frame(maxWidth: .infinity)
                    }
                    .listRowBackground(c.surface1)
                }
            }
            .scrollContentBackground(.hidden)
            .screenBackground()
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(isNew ? "New exercise" : "Edit exercise")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { onDone(StepEdit.finalized(node)); dismiss() }
                        .fontWeight(.semibold)
                        .accessibilityIdentifier("step-done")
                }
                if weightFocused {
                    ToolbarItemGroup(placement: .keyboard) {
                        Spacer()
                        Button("Done") { weightFocused = false }
                    }
                }
            }
            .onAppear { if isNew && p.exercise.isEmpty { nameFocused = true } }
        }
        .accessibilityIdentifier("exercise-sheet")
    }

    private func suggestionsRow(_ c: ThemeColors) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: Theme.Space.xs) {
                ForEach(Self.suggestions, id: \.self) { name in
                    Button { edit { $0.exercise = name }; nameFocused = false } label: {
                        Text(name)
                            .font(Theme.Typography.bodySmall)
                            .foregroundStyle(c.fg1)
                            .padding(.horizontal, Theme.Space.s)
                            .padding(.vertical, 6)
                            .background(c.surface2, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func valueRow(_ title: String, _ value: String, _ c: ThemeColors) -> some View {
        HStack {
            Text(title)
            Spacer()
            Text(value).monospacedDigit().foregroundStyle(c.fg2)
        }
    }
}

/// Edit a repeat: how many times, an optional name, and the block-level actions.
@MainActor
struct RepeatSheet: View {
    let node: StructureNode
    let sport: Sport
    let onCount: (Int) -> Void
    let onLabel: (String) -> Void
    let onUngroup: () -> Void
    let onUnroll: () -> Void
    let onDuplicate: () -> Void
    let onDelete: () -> Void
    @State private var count: Int
    @State private var label: String
    @Environment(\.dismiss) private var dismiss
    @Environment(\.hermesAccent) private var accent

    init(node: StructureNode, sport: Sport, onCount: @escaping (Int) -> Void, onLabel: @escaping (String) -> Void,
         onUngroup: @escaping () -> Void, onUnroll: @escaping () -> Void, onDuplicate: @escaping () -> Void, onDelete: @escaping () -> Void) {
        self.node = node; self.sport = sport; self.onCount = onCount; self.onLabel = onLabel
        self.onUngroup = onUngroup; self.onUnroll = onUnroll; self.onDuplicate = onDuplicate; self.onDelete = onDelete
        _count = State(initialValue: max(1, node.count ?? 1))
        _label = State(initialValue: node.label ?? "")
    }

    var body: some View {
        let c = Theme.colors(accent)
        let kids = node.steps?.count ?? 0
        NavigationStack {
            Form {
                Section {
                    Stepper(value: $count, in: 1...99) {
                        HStack {
                            Text("Repeat")
                            Spacer()
                            Text("\(count) \u{00D7}")
                                .font(Theme.Typography.statSmall)
                                .foregroundStyle(c.fg1)
                                .contentTransition(.numericText(value: Double(count)))
                        }
                    }
                    .sensoryFeedback(.selection, trigger: count)
                    .accessibilityIdentifier("repeat-sheet-count")
                    TextField("Name", text: $label, prompt: Text("Name (optional), e.g. Main set"))
                } footer: {
                    Text("\(kids) \(kids == 1 ? "step" : "steps") inside, done \(count) \(count == 1 ? "time" : "times").")
                }
                .listRowBackground(c.surface1)

                Section {
                    Button { onUngroup(); dismiss() } label: { Label("Ungroup steps", systemImage: "square.stack.3d.down.right") }
                    Button { onUnroll(); dismiss() } label: { Label("Expand into \(count * kids) separate steps", systemImage: "list.bullet.indent") }
                        .disabled(count * kids > 60)
                    Button { onDuplicate(); dismiss() } label: { Label("Duplicate repeat", systemImage: "plus.square.on.square") }
                    // in the same group so it is visible at the sheet's half height
                    Button(role: .destructive) { onDelete(); dismiss() } label: {
                        Label("Delete repeat and its steps", systemImage: "trash")
                    }
                    .accessibilityIdentifier("repeat-sheet-delete")
                }
                .listRowBackground(c.surface1)
            }
            .listSectionSpacing(.compact)
            .scrollContentBackground(.hidden)
            .screenBackground()
            .navigationTitle(sport == .strength ? "Circuit" : "Repeat")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        if count != node.count { onCount(count) }
                        if label != (node.label ?? "") { onLabel(label) }
                        dismiss()
                    }
                    .fontWeight(.semibold)
                    .accessibilityIdentifier("step-done")
                }
            }
        }
        .accessibilityIdentifier("repeat-sheet")
        .presentationDetents([.medium, .large])
    }
}
