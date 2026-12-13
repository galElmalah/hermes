import SwiftUI
import CadenceKit

/// Edit a whole planned workout (`Route.editWorkout`): title, sport, the steps in the structured
/// step editor (`StepsEditorSection`), the duration when there are no steps, intensity, key, day and
/// time, the description and the pre-workout note. Sends only what changed (`WorkoutEditDraft.patch`;
/// steps go as `structure`, exactly the shape the server returned); the server recomputes the totals.
@MainActor
struct EditWorkoutScreen: View {
    let id: String
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.hermesAccent) private var accent
    @State private var original: PlannedWorkout? = nil
    @State private var draft: WorkoutEditDraft? = nil
    @State private var busy = false
    @State private var loadError: APIError? = nil
    @State private var scope: SeriesScope = .this
    @State private var editor = StepsEditorController()
    @State private var thresholds: CurrentThresholds? = nil

    var body: some View {
        Group {
            if let original, draft != nil {
                form(original)
            } else if let loadError {
                ScrollView { FailedBlock(error: loadError) { Task { await load() } } }
            } else {
                ScrollView { LoadingBlock() }
            }
        }
        .screenBackground()
        .navigationTitle("Edit workout")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if busy {
                    ProgressView()
                } else {
                    Button("Save", action: save)
                        .fontWeight(.semibold)
                        .disabled(!canSave)
                }
            }
        }
        .discardChangesGuard(isDirty: isDirty && !busy)
        .task { if original == nil { await load() } }
        .task { thresholds = await StepThresholds.load(model) }
    }

    private var isDirty: Bool {
        guard let original, let draft else { return false }
        return draft.patch(from: original) != nil
    }

    private var canSave: Bool {
        guard let original, let draft else { return false }
        return draft.isValid(original: original) && draft.patch(from: original) != nil
    }

    private var context: StepContext {
        let sport = draft?.sport ?? .run
        return StepContext(sport: sport, units: model.units, thresholds: thresholds?.sports[sport.rawValue])
    }

    // MARK: Form

    private func form(_ w: PlannedWorkout) -> some View {
        Form {
            WorkoutTitleSection(title: bind(\.title, ""), sport: bind(\.sport, w.sport))
            StepsEditorSection(steps: bind(\.steps, StepsDraft()), context: context, controller: editor)
            if draft?.hasSteps == false {
                WorkoutDurationSection(minutes: Binding(get: { draft?.durationMin ?? 45 }, set: { v in update { $0.durationMin = v } }))
            }
            WorkoutDetailsSection(intensity: bind(\.intensity, w.intensity), isKey: bind(\.isKey, w.isKey))
            WorkoutWhenSection(date: bind(\.date, w.date), startTime: bind(\.startTime, w.startTime))
            WorkoutNotesSections(description: bind(\.description, ""), preNote: bind(\.preNote, ""))
            if w.seriesId != nil {
                seriesSection
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .stepsEditorSheets(editor, steps: bind(\.steps, StepsDraft()), context: context, date: draft?.date ?? w.date)
    }

    private var seriesSection: some View {
        Section {
            Picker("Apply to", selection: $scope) {
                Text("This only").tag(SeriesScope.this)
                Text("This and following").tag(SeriesScope.following)
            }
        } footer: {
            Text("This workout repeats weekly.")
        }
        .listRowBackground(Theme.colors(accent).surface1)
    }

    // MARK: Plumbing

    private func bind<T>(_ key: WritableKeyPath<WorkoutEditDraft, T>, _ fallback: T) -> Binding<T> {
        Binding(get: { draft?[keyPath: key] ?? fallback }, set: { v in update { $0[keyPath: key] = v } })
    }

    private func update(_ change: (inout WorkoutEditDraft) -> Void) {
        guard var d = draft else { return }
        change(&d)
        draft = d
    }

    private func load() async {
        guard let client = model.client else { return }
        if original == nil, let cached = client.cached(Endpoints.workout(id: id)) {
            original = cached.value
            draft = WorkoutEditDraft(cached.value)
        }
        do {
            let w = try await client.workout(id: id)
            if let d = draft, let o = original, d.patch(from: o) != nil {
                // already edited: keep the edits
            } else {
                draft = WorkoutEditDraft(w)
            }
            original = w
            loadError = nil
        } catch let e as APIError {
            if original == nil { loadError = e }
        } catch {}
    }

    private func save() {
        guard let client = model.client, let original, let draft, draft.isValid(original: original),
              let patch = draft.patch(from: original), !busy else { return }
        busy = true
        Task {
            do {
                let saved = try await client.patchWorkout(id: id, patch, scope: original.seriesId == nil ? nil : scope)
                self.original = saved
                model.showToast("Saved \(saved.title)")
                await model.didWrite()
                dismiss()
            } catch {
                model.showError(error, doing: "save the workout")
            }
            busy = false
        }
    }
}
