import SwiftUI
import CadenceKit

// The structured step editor shared by "Edit workout" and "New workout". It is a `Section` that
// lives inside the screen's Form, so steps scroll with the rest of the workout:
//
//   totals (time · distance · work time) + the live step profile
//   rows: steps, repeat headers (with an inline − n× + count), their children (indented, one surface
//         step up) and an "Add to repeat" footer
//   "Add step" menu (presets, templates, paste workout text)
//
// Tap a row to edit it in a sheet, swipe for delete / duplicate / repeat, move rows with "Reorder"
// in the header (handles; also into and out of repeats), undo from the header or the delete toast.
// The screen attaches `.stepsEditorSheets(…)` to its Form for the sheets and haptics.

/// The editor's UI state (which sheet, reorder mode, haptic triggers). One per screen.
@MainActor
@Observable
final class StepsEditorController {
    struct Editing: Identifiable, Hashable {
        /// node id (stable across edits)
        let id: String
        var isNew = false
    }

    var editing: Editing? = nil
    var reordering = false
    var pasting = false
    /// haptic triggers
    var added = 0
    var removed = 0
    var moved = 0
}

/// Steps section for a workout Form.
@MainActor
struct StepsEditorSection: View {
    @Binding var steps: StepsDraft
    let context: StepContext
    let controller: StepsEditorController
    /// a template was picked (the screen may adopt its name and intensity)
    var onTemplate: (WorkoutTemplate) -> Void = { _ in }
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var settledDepth: [String: Int] = [:]

    private var sport: Sport { context.sport }

    var body: some View {
        let c = Theme.colors(accent)
        let rows = steps.rows
        Section {
            if steps.isEmpty {
                EmptyStepsRow(templates: WorkoutTemplates.all(context: context), sport: sport, apply: applyTemplate)
                    .listRowBackground(c.surface1)
            } else {
                StepsSummaryView(nodes: steps.nodes, sport: sport, units: context.units)
                    .listRowBackground(c.surface1)
                    .moveDisabled(true)
            }
            let misfits = StepTargets.misfitCount(steps.nodes, sport: sport)
            if misfits > 0 {
                MisfitTargetsRow(count: misfits, sport: sport) {
                    if withAnimation(Theme.Motion.snappy, { steps.clearMisfitTargets(sport: sport) }) { controller.removed += 1 }
                }
                .listRowBackground(c.surface1)
                .moveDisabled(true)
            }
            ForEach(keyed(rows)) { k in
                rowView(k.row, index: k.index, c: c)
            }
            .onMove { from, to in
                guard let i = from.first else { return }
                StepsEditorActions(steps: $steps, model: model, controller: controller).move(from: i, to: to)
            }
            AddStepMenu(sport: sport, templates: WorkoutTemplates.all(context: context), hasSteps: !steps.isEmpty,
                        add: { add($0, to: []) }, template: applyTemplate, paste: { controller.pasting = true })
                .listRowBackground(c.surface1)
                .moveDisabled(true)
        } header: {
            header(c)
        }
        .onAppear { settledDepth = Self.depths(rows) }
        .onChange(of: rows.map { "\($0.id)@\($0.depth)" }) { _, _ in
            // after the drop has finished (changing a row's identity during it trips UIKit's
            // reorder bookkeeping)
            Task {
                try? await Task.sleep(for: .milliseconds(350))
                settledDepth = Self.depths(steps.rows)
            }
        }
    }

    /// Rows keyed by node and its *settled* depth. A row dragged into or out of a repeat keeps its
    /// key for the drop, then gets a new one once `settledDepth` catches up, so the list re-creates
    /// it with its new surface (the moved cell otherwise kept its old background until recycled).
    private struct KeyedRow: Identifiable {
        let id: String
        let index: Int
        let row: StepTree.Row
    }

    private func keyed(_ rows: [StepTree.Row]) -> [KeyedRow] {
        rows.enumerated().map { i, r in KeyedRow(id: "\(r.id)@\(settledDepth[r.id] ?? r.depth)", index: i, row: r) }
    }

    private static func depths(_ rows: [StepTree.Row]) -> [String: Int] {
        Dictionary(rows.map { ($0.id, $0.depth) }, uniquingKeysWith: { a, _ in a })
    }

    private func header(_ c: ThemeColors) -> some View {
        HStack(spacing: Theme.Space.m) {
            Text(sport == .strength ? "Exercises" : "Steps")
            Spacer()
            if steps.canUndo {
                Button {
                    withAnimation(Theme.Motion.snappy) { _ = steps.undo() }
                    // a delete/replace toast would otherwise offer to undo the same change again
                    model.toast = nil
                } label: {
                    Image(systemName: "arrow.uturn.backward")
                        .font(Theme.Typography.bodySmall.weight(.semibold))
                        .frame(minWidth: 32, minHeight: 32)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Undo")
                .accessibilityIdentifier("steps-undo")
            }
            // Reorder mode is the way to move steps (handles on every row). `.onMove` may also allow a
            // long-press drag outside it; that is not relied on (untested on device). Shown once
            // there is something to move.
            if controller.reordering || steps.rows.filter({ $0.kind != .repeatFooter }).count > 1 {
                Button {
                    withAnimation(Theme.Motion.snappy) { controller.reordering.toggle() }
                } label: {
                    if controller.reordering {
                        Text("Done")
                    } else {
                        Label("Reorder", systemImage: "arrow.up.arrow.down")
                    }
                }
                .font(Theme.Typography.bodySmall.weight(controller.reordering ? .semibold : .regular))
                .accessibilityHint(controller.reordering ? "" : "Shows handles to drag steps up and down")
                .accessibilityIdentifier("steps-reorder")
            }
        }
        .textCase(nil)
    }

    // MARK: Rows

    @ViewBuilder
    private func rowView(_ row: StepTree.Row, index: Int, c: ThemeColors) -> some View {
        let level = row.kind == .step ? row.depth : row.depth + 1
        let bg = level == 0 ? c.surface1 : (level == 1 ? c.surface2 : c.surface3)
        let actions = StepsEditorActions(steps: $steps, model: model, controller: controller)
        if let node = steps.node(at: row.path) {
            switch row.kind {
            case .step:
                Button { controller.editing = .init(id: node.id) } label: {
                    StepEditorRowView(row: StepEditorRow.step(node, sport: sport, units: context.units), depth: row.depth, strength: node.strength != nil)
                }
                .buttonStyle(RowButtonStyle())
                .listRowBackground(bg)
                .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                    Button(role: .destructive) { actions.delete(at: row.path, sport: sport) } label: { Label("Delete", systemImage: "trash") }
                    Button { actions.duplicate(at: row.path) } label: { Label("Duplicate", systemImage: "plus.square.on.square") }
                        .tint(.gray)
                }
                .swipeActions(edge: .leading) {
                    if StepTree.canPlace(.repeatBlock(id: "", count: 2, steps: [node]), in: Array(row.path.dropLast())) {
                        Button { actions.wrap(at: row.path) } label: { Label("Repeat", systemImage: "repeat") }
                            .tint(.indigo)
                    }
                }
                .accessibilityHint("Double-tap to edit")
                .accessibilityActions { moveActions(index, actions) }
                .accessibilityIdentifier("step-row-\(index)")
            case .repeatHeader:
                RepeatHeaderRow(row: StepEditorRow.repeatHeader(node, sport: sport), count: node.count ?? 1, depth: row.depth,
                                identifier: "repeat-row-\(index)",
                                setCount: { actions.setCount(at: row.path, $0) },
                                open: { controller.editing = .init(id: node.id) })
                    .listRowBackground(bg)
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        Button(role: .destructive) { actions.delete(at: row.path, sport: sport) } label: { Label("Delete", systemImage: "trash") }
                        Button { actions.duplicate(at: row.path) } label: { Label("Duplicate", systemImage: "plus.square.on.square") }
                            .tint(.gray)
                    }
                    .swipeActions(edge: .leading) {
                        Button { actions.unwrap(at: row.path) } label: { Label("Ungroup", systemImage: "square.stack.3d.down.right") }
                            .tint(.indigo)
                    }
                    .accessibilityActions { moveActions(index, actions) }
            case .repeatFooter:
                RepeatFooterRow(sport: sport, depth: row.depth + 1, canNest: row.path.count < StepTree.maxRepeatDepth) { preset in
                    add(preset, to: row.path)
                }
                .listRowBackground(bg)
                .moveDisabled(true)
                .accessibilityIdentifier("repeat-add-\(index)")
            }
        }
    }

    @ViewBuilder
    private func moveActions(_ index: Int, _ actions: StepsEditorActions) -> some View {
        if let up = StepTree.nudgeDestination(steps.nodes, row: index, by: -1) {
            Button("Move up") { _ = actions.move(from: index, to: up) }
        }
        if let down = StepTree.nudgeDestination(steps.nodes, row: index, by: 1) {
            Button("Move down") { _ = actions.move(from: index, to: down) }
        }
    }

    // MARK: Actions

    private func add(_ preset: StepPreset, to parent: NodePath) {
        let node = StepPresets.node(preset, context: context)
        let changed = withAnimation(Theme.Motion.snappy) { steps.add(node, to: parent) }
        guard changed else { return }
        controller.added += 1
        // a new exercise needs a name: open it straight away
        if preset == .exercise { controller.editing = .init(id: node.id, isNew: true) }
    }

    private func applyTemplate(_ t: WorkoutTemplate) {
        let had = !steps.isEmpty
        withAnimation(Theme.Motion.snappy) { _ = steps.replaceAll(StepTree.reassignIds(t.nodes)) }
        controller.added += 1
        onTemplate(t)
        if had {
            let binding = $steps
            model.showToast("Steps replaced with \(t.name)") { _ = binding.wrappedValue.undo() }
        }
    }
}

/// The edits that need more than the draft: haptics, the undo toast.
@MainActor
struct StepsEditorActions {
    let steps: Binding<StepsDraft>
    let model: AppModel
    let controller: StepsEditorController

    func delete(at path: NodePath, sport: Sport) {
        guard let deleted = withAnimation(Theme.Motion.snappy, { steps.wrappedValue.delete(at: path) }) else { return }
        controller.removed += 1
        let n = deleted.node
        let name: String
        if n.kind == .repeat { name = sport == .strength ? "circuit" : "repeat" }
        else if let s = n.strength { name = s.exercise.isEmpty ? "exercise" : s.exercise }
        else { name = (n.label?.isEmpty == false ? n.label! : StepLabels.role(n.role, sport: sport)).lowercased() }
        let binding = steps
        model.showToast("Deleted \(name)") {
            withAnimation(Theme.Motion.snappy) { _ = binding.wrappedValue.restore(deleted) }
        }
    }

    func duplicate(at path: NodePath) {
        if withAnimation(Theme.Motion.snappy, { steps.wrappedValue.duplicate(at: path) }) { controller.added += 1 }
    }

    func wrap(at path: NodePath) {
        if withAnimation(Theme.Motion.snappy, { steps.wrappedValue.wrapInRepeat(at: path) }) { controller.added += 1 }
    }

    func unwrap(at path: NodePath) {
        if withAnimation(Theme.Motion.snappy, { steps.wrappedValue.unwrap(at: path) }) { controller.moved += 1 }
    }

    func setCount(at path: NodePath, _ count: Int) {
        if steps.wrappedValue.setCount(at: path, count) { controller.moved += 1 }
    }

    @discardableResult
    func move(from: Int, to: Int) -> Bool {
        let ok = withAnimation(Theme.Motion.snappy) { steps.wrappedValue.moveRow(from: from, to: to) }
        if ok { controller.moved += 1 }
        return ok
    }
}

// MARK: - Row views

/// A row that highlights on press like a list cell, without the blue button tint.
struct RowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .contentShape(Rectangle())
            .opacity(configuration.isPressed ? 0.55 : 1)
    }
}

/// One step: zone dot · name / target and cue · amount.
struct StepEditorRowView: View {
    let row: StepEditorRow
    let depth: Int
    let strength: Bool
    @Environment(\.hermesAccent) private var accent
    @ScaledMetric(relativeTo: .body) private var dot: CGFloat = 10

    var body: some View {
        let c = Theme.colors(accent)
        HStack(alignment: .center, spacing: Theme.Space.s) {
            if let zone = row.zone {
                Circle()
                    .fill(DataColor.zone(zone))
                    .frame(width: dot, height: dot)
            } else if strength {
                Image(systemName: "dumbbell")
                    .font(.footnote)
                    .foregroundStyle(c.fg3)
                    .frame(width: 18)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(row.title)
                    .font(Theme.Typography.body)
                    .foregroundStyle(c.fg1)
                    .lineLimit(2)
                if let detail = row.detail {
                    Text(detail)
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg2)
                        .lineLimit(2)
                }
            }
            .layoutPriority(1)
            Spacer(minLength: Theme.Space.xs)
            Text(row.amount)
                .font(Theme.Typography.body.monospacedDigit())
                .foregroundStyle(c.fg1)
                .fixedSize()
        }
        .padding(.vertical, 6)
        .padding(.leading, CGFloat(depth) * Theme.Space.m)
        .frame(minHeight: 44)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(row.accessibilityLabel)
    }
}

/// A repeat's header: repeat glyph · name and block total · − n× + (the count, inline).
struct RepeatHeaderRow: View {
    let row: StepEditorRow
    let count: Int
    let depth: Int
    /// on the open button only: an identifier on the whole row would replace the count's
    var identifier: String = ""
    let setCount: (Int) -> Void
    let open: () -> Void
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let c = Theme.colors(accent)
        // at accessibility sizes the count goes under the title (side by side it squeezed the
        // title to "Rep…")
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Space.xs))
            : AnyLayout(HStackLayout(spacing: Theme.Space.s))
        layout {
            Button(action: open) {
                HStack(spacing: Theme.Space.s) {
                    Image(systemName: "repeat")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(c.fg2)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(row.title)
                            .font(Theme.Typography.body.weight(.semibold))
                            .foregroundStyle(c.fg1)
                            .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                        if !row.amount.isEmpty {
                            Text(row.amount + " in total")
                                .font(Theme.Typography.caption.monospacedDigit())
                                .foregroundStyle(c.fg3)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .padding(.vertical, 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(RowButtonStyle())
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(row.accessibilityLabel)
            .accessibilityHint("Double-tap for repeat options")
            .accessibilityIdentifier(identifier)

            // no extra padding: its 44 pt tap targets already give the row its height
            CountStepper(count: count, set: setCount)
        }
        .padding(.leading, CGFloat(depth) * Theme.Space.m)
        .frame(minHeight: 44)
    }
}

/// − 6× + : compact count control for a repeat row.
struct CountStepper: View {
    let count: Int
    let set: (Int) -> Void
    @Environment(\.hermesAccent) private var accent
    /// the visible capsule; the buttons' tap area is at least 44 pt
    @ScaledMetric(relativeTo: .body) private var pill: CGFloat = 32

    var body: some View {
        let c = Theme.colors(accent)
        // 44 pt tap targets on a 32 pt capsule: the buttons overhang it vertically (the row is 44
        // high anyway), so the control looks as compact as before
        HStack(spacing: 0) {
            button("minus", enabled: count > 1) { set(count - 1) }
                .accessibilityHidden(true)
            Text("\(count)\u{00D7}")
                .font(Theme.Typography.statSmall)
                .foregroundStyle(c.fg1)
                .frame(minWidth: 32)
                .contentTransition(.numericText(value: Double(count)))
                .animation(Theme.Motion.snappy, value: count)
            button("plus", enabled: count < 99) { set(count + 1) }
                .accessibilityHidden(true)
        }
        .background {
            Capsule()
                .fill(c.surface3.opacity(0.6))
                .frame(height: pill)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Repeat count")
        .accessibilityValue("\(count) times")
        .accessibilityAdjustableAction { dir in
            switch dir {
            case .increment: set(min(99, count + 1))
            case .decrement: set(max(1, count - 1))
            @unknown default: break
            }
        }
        .accessibilityIdentifier("repeat-count")
    }

    private func button(_ symbol: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        let c = Theme.colors(accent)
        return Button(action: action) {
            Image(systemName: symbol)
                .font(.footnote.weight(.bold))
                .foregroundStyle(enabled ? c.fg1 : c.fg4)
                .frame(width: 40, height: max(44, pill))
                .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .disabled(!enabled)
    }
}

/// After a sport change: some steps keep targets the new sport cannot use (pace on a ride).
struct MisfitTargetsRow: View {
    let count: Int
    let sport: Sport
    let clear: () -> Void
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        HStack(alignment: .firstTextBaseline, spacing: Theme.Space.s) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.subheadline)
                .foregroundStyle(DataColor.warn)
                .accessibilityHidden(true)
            Text("\(count) \(count == 1 ? "step has a target" : "steps have targets") \(SpokenText.sportNoun(sport)) can\u{2019}t use.")
                .font(Theme.Typography.bodySmall)
                .foregroundStyle(c.fg1)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: Theme.Space.xs)
            Button(count == 1 ? "Clear it" : "Clear them", action: clear)
                .font(Theme.Typography.bodySmall.weight(.semibold))
                .buttonStyle(.borderless)
                .accessibilityIdentifier("steps-clear-misfits")
        }
        .padding(.vertical, Theme.Space.xxs)
    }
}

/// The last row of a repeat: add a step inside it.
struct RepeatFooterRow: View {
    let sport: Sport
    let depth: Int
    let canNest: Bool
    let add: (StepPreset) -> Void
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        Menu {
            ForEach(StepPreset.repeatMenu(for: sport)) { p in
                Button { add(p) } label: { Label(p.title(sport: sport), systemImage: p.symbol) }
            }
            if canNest && sport != .strength {
                Button { add(.repeatBlock) } label: { Label("Repeat inside", systemImage: "repeat") }
            }
        } label: {
            Label(sport == .strength ? "Add to circuit" : "Add to repeat", systemImage: "plus")
                .font(Theme.Typography.bodySmall)
                .foregroundStyle(c.fg2)
                .padding(.leading, CGFloat(depth) * Theme.Space.m)
                .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
                .contentShape(Rectangle())
        }
    }
}

/// The "Add step" row: presets for the sport, templates, paste text.
struct AddStepMenu: View {
    let sport: Sport
    let templates: [WorkoutTemplate]
    let hasSteps: Bool
    let add: (StepPreset) -> Void
    let template: (WorkoutTemplate) -> Void
    let paste: () -> Void
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        Menu {
            Section {
                ForEach(StepPreset.menu(for: sport)) { p in
                    Button { add(p) } label: { Label(p.title(sport: sport), systemImage: p.symbol) }
                        .accessibilityIdentifier("add-\(p.rawValue)")
                }
            }
            if !templates.isEmpty {
                Menu {
                    ForEach(templates) { t in
                        Button { template(t) } label: {
                            Text(t.name)
                            Text(t.detail)
                        }
                    }
                } label: {
                    Label(hasSteps ? "Replace with a template" : "Start from a template", systemImage: "square.grid.2x2")
                }
            }
            Button(action: paste) { Label("Paste workout text\u{2026}", systemImage: "doc.on.clipboard") }
        } label: {
            Label(sport == .strength ? "Add exercise" : "Add step", systemImage: "plus.circle.fill")
                .font(Theme.Typography.body.weight(.semibold))
                .foregroundStyle(c.accentInk)
                .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                .contentShape(Rectangle())
        }
        .accessibilityIdentifier("steps-add")
    }
}

/// Totals and the live profile above the rows.
struct StepsSummaryView: View {
    let nodes: [StructureNode]
    let sport: Sport
    let units: UnitSystem

    var body: some View {
        let sum = StepsSummary.make(nodes, sport: sport)
        let profile = WorkoutScreenModel.profile(nodes, sport: sport, units: units)
        VStack(alignment: .leading, spacing: Theme.Space.m) {
            // one row; stacked when three stats do not fit (large text)
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .top, spacing: Theme.Space.l) { stats(sum) }
                VStack(alignment: .leading, spacing: Theme.Space.s) { stats(sum) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentTransition(.numericText())
            .animation(Theme.Motion.snappy, value: sum)
            if !profile.isEmpty {
                StepProfileChart(profile: profile, height: 64, showsHint: false, interactive: false)
            }
        }
        .padding(.vertical, Theme.Space.xs)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("steps-summary")
    }

    @ViewBuilder
    private func stats(_ sum: StepsSummary) -> some View {
        LabelledStat(label: sum.isEstimate ? "Time (est.)" : "Time",
                     value: Format.duration(sum.totalSec, style: .short), size: .medium)
        if let d = sum.distanceM {
            let parts = Format.distanceParts(d, sport: sport, units: units)
            LabelledStat(label: "Distance", value: parts.value, unit: parts.unit, size: .medium)
        }
        if sport == .strength {
            LabelledStat(label: "Exercises", value: "\(sum.exerciseCount)", size: .medium)
            LabelledStat(label: "Sets", value: "\(sum.setCount)", size: .medium)
        } else if sum.workSec > 0, sum.workSec < sum.totalSec - 1 {
            // the time that matters in an interval session (warm-up, recoveries and
            // cool-down excluded)
            LabelledStat(label: "Work", value: Format.duration(sum.workSec, style: .short), size: .medium)
        }
    }
}

/// No steps yet: a line of copy and the sport's templates as cards.
struct EmptyStepsRow: View {
    let templates: [WorkoutTemplate]
    let sport: Sport
    let apply: (WorkoutTemplate) -> Void
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            Text(sport == .strength ? "No exercises yet. Add them one by one, or start from a template."
                 : templates.isEmpty ? "No steps: a simple session of the planned duration. Add steps to structure it."
                 : "No steps yet. Build it step by step, or start from a template.")
                .font(Theme.Typography.bodySmall)
                .foregroundStyle(c.fg2)
                .fixedSize(horizontal: false, vertical: true)
            if !templates.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: Theme.Space.xs) {
                        ForEach(templates) { t in
                            Button { apply(t) } label: { TemplateCard(template: t, sport: sport) }
                                .buttonStyle(RowButtonStyle())
                                .accessibilityIdentifier("template-\(t.id)")
                        }
                    }
                    .padding(.vertical, 2)
                }
                .scrollClipDisabled()
            }
        }
        .padding(.vertical, Theme.Space.xs)
    }
}

/// A template as a small card: name, one line, and a tiny profile.
struct TemplateCard: View {
    let template: WorkoutTemplate
    let sport: Sport
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        let profile = WorkoutScreenModel.profile(template.nodes, sport: sport)
        VStack(alignment: .leading, spacing: Theme.Space.xs) {
            MiniProfile(profile: profile)
                .frame(height: 22)
            Text(template.name)
                .font(Theme.Typography.bodySmall.weight(.semibold))
                .foregroundStyle(c.fg1)
                .lineLimit(1)
            Text(template.detail)
                .font(Theme.Typography.caption)
                .foregroundStyle(c.fg3)
                .lineLimit(1)
        }
        .padding(Theme.Space.s)
        .frame(width: 150, alignment: .leading)
        .background(c.surface2, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Template: \(template.name), \(template.detail)")
    }
}

/// The step profile as tiny bars (no labels, no interaction) for template cards.
struct MiniProfile: View {
    let profile: StepProfile

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .bottomLeading) {
                ForEach(profile.bars) { bar in
                    RoundedRectangle(cornerRadius: 1, style: .continuous)
                        .fill(DataColor.zone(bar.rampIndex))
                        .frame(width: max(1, geo.size.width * bar.width - 1), height: geo.size.height * bar.height)
                        .offset(x: geo.size.width * bar.start)
                }
            }
        }
        .accessibilityHidden(true)
    }
}

// MARK: - Sheets

extension View {
    /// The step editor's sheets (step, exercise, repeat, paste text), reorder mode and haptics.
    func stepsEditorSheets(_ controller: StepsEditorController, steps: Binding<StepsDraft>, context: StepContext,
                           date: LocalDate) -> some View {
        modifier(StepsEditorSheets(controller: controller, steps: steps, context: context, date: date))
    }
}

@MainActor
private struct StepsEditorSheets: ViewModifier {
    @Bindable var controller: StepsEditorController
    @Binding var steps: StepsDraft
    let context: StepContext
    let date: LocalDate
    @Environment(AppModel.self) private var model

    func body(content: Content) -> some View {
        content
            .environment(\.editMode, .constant(controller.reordering ? .active : .inactive))
            .sheet(item: $controller.editing) { e in sheet(e) }
            .sheet(isPresented: $controller.pasting) {
                PasteWorkoutTextSheet(sport: context.sport, date: date, hasSteps: !steps.isEmpty) { nodes, pool, replace in
                    withAnimation(Theme.Motion.snappy) {
                        if replace { _ = steps.replaceAll(nodes, poolLengthM: pool) } else { _ = steps.append(contentsOf: nodes) }
                    }
                    controller.added += 1
                }
            }
            .sensoryFeedback(.impact(weight: .light), trigger: controller.added)
            .sensoryFeedback(.impact(weight: .medium), trigger: controller.removed)
            .sensoryFeedback(.selection, trigger: controller.moved)
            .onChange(of: steps.isEmpty) { _, empty in if empty { controller.reordering = false } }
    }

    @ViewBuilder
    private func sheet(_ e: StepsEditorController.Editing) -> some View {
        let actions = StepsEditorActions(steps: $steps, model: model, controller: controller)
        if let path = steps.path(of: e.id), let node = steps.node(at: path) {
            if node.kind == .repeat {
                RepeatSheet(node: node, sport: context.sport,
                            onCount: { actions.setCount(at: path, $0) },
                            onLabel: { _ = steps.setLabel(at: path, $0) },
                            onUngroup: { actions.unwrap(at: path) },
                            onUnroll: { _ = withAnimation(Theme.Motion.snappy) { steps.unroll(at: path) } },
                            onDuplicate: { actions.duplicate(at: path) },
                            onDelete: { actions.delete(at: path, sport: context.sport) })
            } else if node.strength != nil {
                ExerciseSheet(node: node, units: context.units, isNew: e.isNew,
                              onDone: { replace(e.id, with: $0, isNew: e.isNew) },
                              onDelete: { actions.delete(at: path, sport: context.sport) })
                    .onDisappear { cancelNew(e) }
            } else {
                StepSheet(node: node, context: context, isNew: e.isNew,
                          onDone: { replace(e.id, with: $0, isNew: e.isNew) },
                          onDelete: { actions.delete(at: path, sport: context.sport) })
            }
        }
    }

    @State private var committed: Set<String> = []

    private func replace(_ id: String, with node: StructureNode, isNew: Bool) {
        guard let path = steps.path(of: id) else { return }
        if isNew { committed.insert(id) }
        withAnimation(Theme.Motion.snappy) { _ = steps.replace(at: path, with: node) }
    }

    /// A new exercise whose sheet was cancelled goes away again (no history entry for it).
    private func cancelNew(_ e: StepsEditorController.Editing) {
        guard e.isNew, !committed.contains(e.id), steps.path(of: e.id) != nil else { return }
        // the add was the last edit (the sheet opened right after it): undo it
        withAnimation(Theme.Motion.snappy) {
            _ = steps.undo()
            if let still = steps.path(of: e.id) { _ = steps.delete(at: still) }
        }
    }
}
