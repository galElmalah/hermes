import SwiftUI
import CadenceKit

// Form sections shared by "Edit workout" and "New workout" (each screen binds its own draft).

/// Title and sport: the first thing on both screens.
struct WorkoutTitleSection: View {
    @Binding var title: String
    var placeholder: String = "Title"
    @Binding var sport: Sport
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        Section {
            TextField("Title", text: $title, prompt: Text(placeholder), axis: .vertical)
                .font(Theme.Typography.title3)
                .lineLimit(1...3)
                .accessibilityIdentifier("workout-title")
            Picker("Sport", selection: $sport) {
                ForEach(Sport.knownCases, id: \.self) { s in
                    Label(s.label, systemImage: s.symbolName).tag(s)
                }
            }
            .accessibilityIdentifier("workout-sport")
        }
        .listRowBackground(c.surface1)
    }
}

/// The planned duration of a workout without steps.
struct WorkoutDurationSection: View {
    @Binding var minutes: Int
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        Section {
            Stepper(value: $minutes, in: DurationField.range, step: DurationField.step(below: minutes)) {
                HStack {
                    Text("Planned")
                    Spacer()
                    Text(DurationField.text(minutes: minutes))
                        .monospacedDigit()
                        .foregroundStyle(c.fg2)
                        .contentTransition(.numericText(value: Double(minutes)))
                        .animation(Theme.Motion.snappy, value: minutes)
                }
            }
            .accessibilityIdentifier("workout-duration")
        } header: {
            Text("Duration")
        } footer: {
            Text("With steps, the duration comes from the steps.")
        }
        .listRowBackground(c.surface1)
    }
}

/// Intensity and key session.
struct WorkoutDetailsSection: View {
    @Binding var intensity: IntensityClass
    @Binding var isKey: Bool
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        Section("Session") {
            Picker("Intensity", selection: $intensity) {
                ForEach(IntensityClass.knownCases, id: \.self) { i in
                    Text(i.label).tag(i)
                }
            }
            Toggle("Key session", isOn: $isKey)
        }
        .listRowBackground(c.surface1)
    }
}

/// Day and optional start time.
struct WorkoutWhenSection: View {
    @Binding var date: LocalDate
    @Binding var startTime: String?
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        Section("When") {
            DatePicker("Day", selection: Binding(get: { PickerDate.date(date) }, set: { date = PickerDate.local($0) }),
                       displayedComponents: .date)
            Toggle("Start time", isOn: Binding(get: { startTime != nil },
                                               set: { on in withAnimation(Theme.Motion.snappy) { startTime = on ? (startTime ?? "07:00") : nil } }))
            if let time = startTime {
                DatePicker("Starts", selection: Binding(get: { ClockTime.date(time, on: date) },
                                                        set: { startTime = ClockTime.string(from: $0) }),
                           displayedComponents: .hourAndMinute)
            }
        }
        .listRowBackground(c.surface1)
    }
}

/// Description (Markdown) and pre-workout note.
struct WorkoutNotesSections: View {
    @Binding var description: String
    @Binding var preNote: String
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        Section {
            MarkdownNoteField(prompt: "Purpose, cues, fuelling\u{2026}", text: $description, accessibilityLabel: "Description")
        } header: {
            Text("Description")
        } footer: {
            Text("Markdown works: **bold**, lists, links.")
        }
        .listRowBackground(c.surface1)

        Section("Pre-workout note") {
            MarkdownNoteField(prompt: "Intent for the day \u{2014} \u{201C}legs heavy, keep it honest\u{201D}", text: $preNote,
                              accessibilityLabel: "Pre-workout note")
        }
        .listRowBackground(c.surface1)
    }
}

/// Thresholds for the step editor's defaults (threshold pace → clock times), cached then fresh.
@MainActor
enum StepThresholds {
    static func load(_ model: AppModel) async -> CurrentThresholds? {
        guard let client = model.client else { return nil }
        if let fresh = try? await client.currentThresholds() { return fresh }
        return client.cached(Endpoints.currentThresholds())?.value
    }
}

// MARK: - Unsaved changes

/// Pushed edit screens (workout, race): while there are unsaved changes the back button becomes
/// "Cancel", which asks before throwing the edits away (back used to drop them silently).
private struct DiscardChangesGuard: ViewModifier {
    let isDirty: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var asking = false

    func body(content: Content) -> some View {
        content
            .navigationBarBackButtonHidden(isDirty)
            .toolbar {
                if isDirty {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { asking = true }
                            .accessibilityIdentifier("edit-cancel")
                    }
                }
            }
            .confirmationDialog("Discard your changes?", isPresented: $asking, titleVisibility: .visible) {
                Button("Discard changes", role: .destructive) { dismiss() }
                Button("Keep editing", role: .cancel) {}
            }
    }
}

extension View {
    func discardChangesGuard(isDirty: Bool) -> some View {
        modifier(DiscardChangesGuard(isDirty: isDirty))
    }
}
