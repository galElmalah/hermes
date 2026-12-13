import SwiftUI
import CadenceKit

/// New workout (`Route.newWorkout`): title and sport, the steps in the structured step editor
/// (templates such as "6 × 400 m" one tap away; no steps = a simple session of the planned
/// duration), intensity, key, day, optional time and notes. "Quick add" (the server's one-line
/// grammar, "run 45m easy") stays available from the toolbar menu. A page, not a sheet.
@MainActor
struct NewWorkoutScreen: View {
    let date: LocalDate
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dismiss) private var dismiss
    @State private var draft: NewWorkoutDraft
    @State private var editor = StepsEditorController()
    @State private var thresholds: CurrentThresholds? = nil
    @State private var busy = false
    @State private var quickAdding = false
    @State private var quickText = ""
    @State private var quickIssues: [String] = []

    init(date: LocalDate) {
        self.date = date
        _draft = State(initialValue: NewWorkoutDraft(date: date))
    }

    private var context: StepContext {
        StepContext(sport: draft.sport, units: model.units, thresholds: thresholds?.sports[draft.sport.rawValue])
    }

    var body: some View {
        let c = Theme.colors(accent)
        Form {
            WorkoutTitleSection(title: $draft.title, placeholder: draft.suggestedTitle, sport: $draft.sport)
            if !quickIssues.isEmpty {
                Section {
                    ForEach(quickIssues, id: \.self) { issue in
                        Label(issue, systemImage: "info.circle")
                            .font(Theme.Typography.caption)
                            .foregroundStyle(c.fg2)
                    }
                }
                .listRowBackground(c.surface1)
            }
            StepsEditorSection(steps: $draft.steps, context: context, controller: editor) { t in
                if draft.title.trimmingCharacters(in: .whitespaces).isEmpty { draft.title = t.name }
                if t.intensity != .unknown { draft.intensity = t.intensity }
            }
            if draft.steps.isEmpty {
                WorkoutDurationSection(minutes: $draft.durationMin)
            }
            WorkoutDetailsSection(intensity: $draft.intensity, isKey: $draft.isKey)
            WorkoutWhenSection(date: $draft.date, startTime: $draft.startTime)
            WorkoutNotesSections(description: $draft.description, preNote: $draft.preNote)

            Section {
                Button(action: create) {
                    if busy { ProgressView().tint(c.onAccent) } else { Text("Add workout") }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(!draft.isValid || busy)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .accessibilityIdentifier("new-workout-add")
            }
        }
        .screenBackground()
        .scrollDismissesKeyboard(.interactively)
        .stepsEditorSheets(editor, steps: $draft.steps, context: context, date: draft.date)
        .navigationTitle("New workout")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button { quickAdding = true } label: { Label("Quick add\u{2026}", systemImage: "text.cursor") }
                    Button { editor.pasting = true } label: { Label("Paste workout text\u{2026}", systemImage: "doc.on.clipboard") }
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .accessibilityLabel("More")
                .accessibilityIdentifier("new-workout-more")
            }
        }
        .alert("Quick add", isPresented: $quickAdding) {
            TextField("run 45m easy", text: $quickText)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Add", action: quickAdd)
            Button("Cancel", role: .cancel) { quickText = "" }
        } message: {
            Text("Say it in a line: \u{201C}bike 1h30 z2\u{201D}, \u{201C}swim 2500m css\u{201D}, \u{201C}run 10k tempo key\u{201D}.")
        }
        .task { thresholds = await StepThresholds.load(model) }
    }

    private func quickAdd() {
        let text = quickText
        guard !text.trimmingCharacters(in: .whitespaces).isEmpty, !busy else { return }
        busy = true
        Task {
            if let res = await model.quickAdd(date: draft.date, text: text) {
                let warnings = res.issues.filter { $0.severity != "info" }.map(\.message)
                if warnings.isEmpty {
                    dismiss()
                } else {
                    quickIssues = warnings
                    quickText = ""
                }
            }
            busy = false
        }
    }

    private func create() {
        guard let client = model.client, draft.isValid, !busy else { return }
        busy = true
        let input = draft.input()
        Task {
            do {
                let w = try await client.createWorkout(input)
                let id = w.id
                let app = model
                app.showToast("Added \(w.title) on \(Format.dateMedium(w.date))") {
                    guard let client = app.client else { return }
                    _ = try? await client.deleteWorkout(id: id)
                    await app.didWrite()
                }
                await model.didWrite()
                dismiss()
            } catch {
                model.showError(error, doing: "add the workout")
            }
            busy = false
        }
    }
}
