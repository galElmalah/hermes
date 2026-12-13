import SwiftUI
import CadenceKit

/// Pick the day to move (or copy) a workout to (`Route.moveWorkout`): the system calendar picker,
/// a few one-tap choices, then one primary button. A page rather than a sheet.
@MainActor
struct MoveWorkoutScreen: View {
    let workoutId: String
    let from: LocalDate
    let copy: Bool
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dismiss) private var dismiss
    @State private var target: LocalDate
    @State private var title = ""
    @State private var busy = false

    init(workoutId: String, from: LocalDate, copy: Bool) {
        self.workoutId = workoutId
        self.from = from
        self.copy = copy
        _target = State(initialValue: Day(from)?.adding(days: 1).string ?? from)
    }

    var body: some View {
        let c = Theme.colors(accent)
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Space.l) {
                VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                    Text(title.isEmpty ? "Workout" : title)
                        .font(Theme.Typography.title3)
                        .foregroundStyle(c.fg1)
                        .lineLimit(2)
                    Text("Now on \(Format.dateMedium(from))")
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg3)
                }

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: Theme.Space.xs) {
                        ForEach(CalendarModels.quickMoveTargets(from: from)) { t in
                            Button(t.label) {
                                withAnimation(Theme.Motion.snappy) { target = t.date }
                            }
                            .buttonStyle(.bordered)
                            .tint(target == t.date ? c.fg1 : c.fg3)
                        }
                    }
                }

                DatePicker("Day", selection: Binding(get: { PickerDate.date(target) }, set: { target = PickerDate.local($0) }),
                           displayedComponents: .date)
                    .datePickerStyle(.graphical)
                    .padding(Theme.Space.s)
                    .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))

                Button(action: commit) {
                    if busy {
                        ProgressView().tint(c.onAccent)
                    } else {
                        Text("\(copy ? "Copy" : "Move") to \(Format.dateMedium(target))")
                            .contentTransition(.numericText())
                    }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(busy || (!copy && target == from))
                .animation(Theme.Motion.snappy, value: target)
            }
            .padding(.horizontal, Theme.Space.gutter)
            .padding(.bottom, Theme.Space.xxl)
            .frame(maxWidth: 600)
            .frame(maxWidth: .infinity)
        }
        .screenBackground()
        .navigationTitle(copy ? "Duplicate to" : "Move to")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            guard title.isEmpty, let client = model.client else { return }
            if let cached = client.cached(Endpoints.workout(id: workoutId)) { title = cached.value.title }
            if let w = try? await client.workout(id: workoutId) { title = w.title }
        }
    }

    private func commit() {
        guard !busy else { return }
        busy = true
        let name = title.isEmpty ? "workout" : title
        Task {
            let ok: Bool
            if copy {
                ok = await model.duplicateWorkout(id: workoutId, title: name, to: target) != nil
            } else {
                ok = await model.moveWorkout(id: workoutId, title: name, from: from, to: target)
            }
            busy = false
            if ok { dismiss() }
        }
    }
}
