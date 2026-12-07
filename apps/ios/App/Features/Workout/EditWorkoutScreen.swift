import SwiftUI
import CadenceKit

/// Edit a whole planned workout (`Route.editWorkout`): title, sport, intensity, key, day and time,
/// the steps as workout text (formatted by the server on open, parsed live into a preview), the
/// duration when there are no steps, the description and the pre-workout note.
/// Sends only what changed (`WorkoutEditDraft.patch`); the server recomputes the planned totals.
@MainActor
struct EditWorkoutScreen: View {
    let id: String
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dismiss) private var dismiss
    @State private var original: PlannedWorkout? = nil
    @State private var draft: WorkoutEditDraft? = nil
    @State private var busy = false
    @State private var loadError: APIError? = nil
    @State private var formatError: APIError? = nil
    @State private var formatAttempt = 0
    @State private var parseFailed = false
    @State private var showSyntax = false
    @State private var scope: SeriesScope = .this
    @FocusState private var stepsFocused: Bool

    var body: some View {
        let c = Theme.colors(accent)
        Group {
            if let original, let draft {
                form(original, draft, c)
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
                        .disabled(!canSave)
                }
            }
        }
        .task { if original == nil { await load() } }
        .task(id: formatKey) { await formatSteps() }
        .task(id: parseKey) { await parseSteps() }
        .sheet(isPresented: $showSyntax) {
            SyntaxHelpSheet(sport: draft?.sport ?? .run)
        }
    }

    private var canSave: Bool {
        guard let original, let draft else { return false }
        return draft.isValid(original: original) && draft.patch(from: original) != nil
    }

    // MARK: Form

    private func form(_ w: PlannedWorkout, _ d: WorkoutEditDraft, _ c: ThemeColors) -> some View {
        Form {
            Section("Title") {
                TextField("Title", text: bind(\.title, d), axis: .vertical)
                    .lineLimit(1...3)
            }
            .listRowBackground(c.surface1)

            stepsSection(w, d, c)

            if !d.hasSteps(original: w) {
                Section {
                    Stepper(value: Binding(get: { draft?.durationMin ?? 45 }, set: { v in update { $0.durationMin = v } }),
                            in: DurationField.range, step: DurationField.step(below: d.durationMin ?? 45)) {
                        HStack {
                            Text("Planned")
                            Spacer()
                            Text(d.durationMin.map { DurationField.text(minutes: $0) } ?? "None")
                                .monospacedDigit()
                                .foregroundStyle(c.fg2)
                                .contentTransition(.numericText(value: Double(d.durationMin ?? 0)))
                                .animation(Theme.Motion.snappy, value: d.durationMin)
                        }
                    }
                } header: {
                    Text("Duration")
                } footer: {
                    Text("With steps, the duration comes from the steps.")
                }
                .listRowBackground(c.surface1)
            }

            Section {
                Picker("Sport", selection: bind(\.sport, d)) {
                    ForEach(Sport.knownCases, id: \.self) { s in
                        Label(s.label, systemImage: s.symbolName).tag(s)
                    }
                }
                .disabled(!d.stepsReady)
                Picker("Intensity", selection: bind(\.intensity, d)) {
                    ForEach(IntensityClass.knownCases, id: \.self) { i in
                        Text(i.label).tag(i)
                    }
                }
                Toggle("Key session", isOn: bind(\.isKey, d))
            } header: {
                Text("Session")
            } footer: {
                if !d.stepsReady {
                    Text("The sport can change once the steps have loaded.")
                }
            }
            .listRowBackground(c.surface1)

            Section("When") {
                DatePicker("Day", selection: Binding(get: { PickerDate.date(draft?.date ?? d.date) },
                                                     set: { v in update { $0.date = PickerDate.local(v) } }),
                           displayedComponents: .date)
                Toggle("Start time", isOn: Binding(get: { draft?.startTime != nil },
                                                   set: { on in withAnimation(Theme.Motion.snappy) { update { $0.startTime = on ? ($0.startTime ?? "07:00") : nil } } }))
                if let time = d.startTime {
                    DatePicker("Starts", selection: Binding(get: { ClockTime.date(draft?.startTime ?? time, on: d.date) },
                                                            set: { v in update { $0.startTime = ClockTime.string(from: v) } }),
                               displayedComponents: .hourAndMinute)
                }
            }
            .listRowBackground(c.surface1)

            Section {
                MarkdownNoteField(prompt: "Purpose, cues, fuelling\u{2026}", text: bind(\.description, d),
                                  accessibilityLabel: "Description")
            } header: {
                Text("Description")
            } footer: {
                Text("Markdown works: **bold**, lists, links.")
            }
            .listRowBackground(c.surface1)

            Section("Pre-workout note") {
                MarkdownNoteField(prompt: "Intent for the day \u{2014} \u{201C}legs heavy, keep it honest\u{201D}", text: bind(\.preNote, d),
                                  accessibilityLabel: "Pre-workout note")
            }
            .listRowBackground(c.surface1)

            if w.seriesId != nil {
                Section {
                    Picker("Apply to", selection: $scope) {
                        Text("This only").tag(SeriesScope.this)
                        Text("This and following").tag(SeriesScope.following)
                    }
                } footer: {
                    Text("This workout repeats weekly.")
                }
                .listRowBackground(c.surface1)
            }
        }
        .scrollDismissesKeyboard(.interactively)
    }

    // MARK: Steps

    @ViewBuilder
    private func stepsSection(_ w: PlannedWorkout, _ d: WorkoutEditDraft, _ c: ThemeColors) -> some View {
        Section {
            if d.stepsReady {
                ZStack(alignment: .topLeading) {
                    if d.stepsText.isEmpty {
                        Text(WorkoutTextHelp.placeholder(for: d.sport))
                            .font(.system(.subheadline, design: .monospaced))
                            .foregroundStyle(c.fg4)
                            .padding(.top, 8)
                            .padding(.leading, 5)
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                    }
                    TextEditor(text: Binding(get: { draft?.stepsText ?? d.stepsText },
                                             set: { v in update { $0.stepsText = WorkoutEditDraft.plainText(v) } }))
                        .font(.system(.subheadline, design: .monospaced))
                        .foregroundStyle(c.fg1)
                        .scrollContentBackground(.hidden)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.asciiCapable)
                        .frame(minHeight: 150)
                        .focused($stepsFocused)
                        .accessibilityLabel("Steps as workout text")
                        .accessibilityIdentifier("edit-steps-text")
                }
                .toolbar {
                    if stepsFocused {
                        ToolbarItemGroup(placement: .keyboard) {
                            Button { showSyntax = true } label: { Label("Syntax", systemImage: "questionmark.circle") }
                            Spacer()
                            Button("Done") { stepsFocused = false }
                        }
                    }
                }
                status(d, c)
                preview(d, c)
            } else if let formatError {
                VStack(alignment: .leading, spacing: Theme.Space.xs) {
                    Text("Couldn\u{2019}t load the steps")
                        .font(Theme.Typography.body)
                        .foregroundStyle(c.fg1)
                    Text(formatError.message)
                        .font(Theme.Typography.caption)
                        .foregroundStyle(c.fg3)
                    Button("Try again") { formatAttempt += 1 }
                        .font(Theme.Typography.bodySmall.weight(.semibold))
                }
                .padding(.vertical, Theme.Space.xxs)
            } else {
                HStack(spacing: Theme.Space.s) {
                    ProgressView()
                    Text("Loading the steps\u{2026}")
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg3)
                }
            }
        } header: {
            HStack {
                Text(d.sport == .strength ? "Exercises" : "Steps")
                Spacer()
                Button { showSyntax = true } label: {
                    Label("Syntax", systemImage: "questionmark.circle")
                        .labelStyle(.titleAndIcon)
                        .font(Theme.Typography.caption)
                        .textCase(nil)
                }
                .accessibilityIdentifier("edit-steps-syntax")
            }
        } footer: {
            Text("One step per line; indent with two spaces to repeat. Leave empty for a workout without steps.")
        }
        .listRowBackground(c.surface1)
    }

    /// Parse state under the editor: checking, couldn't check, or the parser's issues.
    @ViewBuilder
    private func status(_ d: WorkoutEditDraft, _ c: ThemeColors) -> some View {
        if d.needsParse {
            HStack(spacing: Theme.Space.xs) {
                if parseFailed {
                    Image(systemName: "wifi.exclamationmark").foregroundStyle(c.fg3)
                    Text("Couldn\u{2019}t check the steps \u{2014} edit to retry")
                } else {
                    ProgressView().controlSize(.small)
                    Text("Checking\u{2026}")
                }
            }
            .font(Theme.Typography.caption)
            .foregroundStyle(c.fg3)
        } else if let parse = d.currentParse, !parse.issues.isEmpty {
            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                ForEach(Array(parse.issues.prefix(6).enumerated()), id: \.offset) { _, issue in
                    Label {
                        Text("Line \(issue.line): \(issue.message)")
                            .foregroundStyle(issue.isError ? c.fg1 : c.fg2)
                    } icon: {
                        Image(systemName: issue.isError ? "exclamationmark.triangle.fill" : "info.circle")
                            .foregroundStyle(issue.isError ? c.fg1 : c.fg3)
                    }
                    .font(Theme.Typography.caption)
                }
                if parse.issues.count > 6 {
                    Text("+\(parse.issues.count - 6) more")
                        .font(Theme.Typography.caption)
                        .foregroundStyle(c.fg3)
                }
            }
            .accessibilityElement(children: .combine)
        }
    }

    /// The parsed steps, as the workout page shows them.
    @ViewBuilder
    private func preview(_ d: WorkoutEditDraft, _ c: ThemeColors) -> some View {
        if let parse = d.currentParse, !parse.structure.steps.isEmpty {
            let rows = WorkoutScreenModel.stepRows(parse.structure.steps, sport: d.sport, units: model.units)
            let profile = WorkoutScreenModel.profile(parse.structure.steps, sport: d.sport, units: model.units)
            VStack(alignment: .leading, spacing: Theme.Space.s) {
                HStack {
                    Text("Preview")
                        .font(Theme.Typography.label)
                        .foregroundStyle(c.fg3)
                    Spacer()
                    if profile.totalSec > 0 {
                        Text("About " + Format.duration(profile.totalSec, style: .short))
                            .font(Theme.Typography.caption.monospacedDigit())
                            .foregroundStyle(c.fg3)
                    }
                }
                if d.sport != .strength && !profile.isEmpty {
                    StepProfileChart(profile: profile, height: 64)
                }
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(rows) { step in
                        StepRowView(step: step)
                        if step.id != rows.last?.id {
                            Divider().overlay(c.line1).padding(.leading, CGFloat(step.depth) * 16 + 20)
                        }
                    }
                }
            }
            .padding(.vertical, Theme.Space.xxs)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("edit-steps-preview")
        }
    }

    // MARK: Plumbing

    private func bind<T>(_ key: WritableKeyPath<WorkoutEditDraft, T>, _ d: WorkoutEditDraft) -> Binding<T> {
        Binding(get: { draft?[keyPath: key] ?? d[keyPath: key] }, set: { v in update { $0[keyPath: key] = v } })
    }

    private func update(_ change: (inout WorkoutEditDraft) -> Void) {
        guard var d = draft else { return }
        change(&d)
        draft = d
    }

    private struct FormatKey: Hashable { let structure: WorkoutStructure?; let ready: Bool; let attempt: Int }
    private var formatKey: FormatKey { FormatKey(structure: original?.structure, ready: draft?.stepsReady ?? false, attempt: formatAttempt) }

    private struct ParseKey: Hashable { let text: String; let sport: Sport }
    private var parseKey: ParseKey? { draft.map { ParseKey(text: $0.stepsText, sport: $0.sport) } }

    private func load() async {
        guard let client = model.client else { return }
        if original == nil, let cached = client.cached(Endpoints.workout(id: id)) {
            original = cached.value
            draft = WorkoutEditDraft(cached.value)
        }
        do {
            let w = try await client.workout(id: id)
            if let d = draft, let o = original, d.patch(from: o) != nil || d.stepsChanged(from: o) {
                // already edited: keep the edits
            } else {
                // untouched: start over from the fresh copy, keeping the formatted steps when they still apply
                let same = original?.structure == w.structure && original?.sport == w.sport && draft?.stepsReady == true
                draft = WorkoutEditDraft(w, stepsText: same ? draft?.stepsText : nil)
            }
            original = w
            loadError = nil
        } catch let e as APIError {
            if original == nil { loadError = e }
        } catch {}
    }

    /// Turns the original structure into workout text (once per workout, or on retry).
    private func formatSteps() async {
        guard let client = model.client, let w = original, let d = draft, !d.stepsReady,
              let structure = w.structure, !structure.steps.isEmpty else { return }
        formatError = nil
        do {
            let text = try await client.formatWorkoutText(sport: w.sport, structure: structure, units: model.units)
            guard !Task.isCancelled else { return }
            update { $0.stepsLoaded(text) }
        } catch let e as APIError {
            formatError = e
        } catch {}
    }

    /// Debounced live parse of the steps text.
    private func parseSteps() async {
        guard let client = model.client, let d = draft, d.needsParse else { return }
        parseFailed = false
        try? await Task.sleep(for: .milliseconds(450))
        guard !Task.isCancelled else { return }
        let text = d.stepsText, sport = d.sport
        do {
            let r = try await client.parseWorkoutText(sport: sport, text: text, date: d.date)
            guard !Task.isCancelled else { return }
            update { $0.parsed = StepsTextParse(text: text, sport: sport, structure: r.structure, issues: r.issues) }
        } catch {
            if !Task.isCancelled { parseFailed = true }
        }
    }

    private func save() {
        guard let client = model.client, let original, let draft, draft.isValid(original: original),
              let patch = draft.patch(from: original), !busy else { return }
        busy = true
        stepsFocused = false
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

/// The workout text syntax, with examples for the sport.
@MainActor
private struct SyntaxHelpSheet: View {
    let sport: Sport
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let c = Theme.colors(accent)
        NavigationStack {
            List {
                Section {
                    ForEach(WorkoutTextHelp.rows(for: sport)) { row in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(row.example)
                                .font(.system(.subheadline, design: .monospaced))
                                .foregroundStyle(c.fg1)
                            Text(row.meaning)
                                .font(Theme.Typography.caption)
                                .foregroundStyle(c.fg3)
                        }
                        .padding(.vertical, 2)
                        .accessibilityElement(children: .combine)
                    }
                }
                .listRowBackground(c.surface1)
                Section("Example \u{00B7} \(sport.label.lowercased())") {
                    Text(WorkoutTextHelp.placeholder(for: sport))
                        .font(.system(.subheadline, design: .monospaced))
                        .foregroundStyle(c.fg2)
                        .textSelection(.enabled)
                }
                .listRowBackground(c.surface1)
            }
            .scrollContentBackground(.hidden)
            .screenBackground()
            .navigationTitle("Workout text")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
