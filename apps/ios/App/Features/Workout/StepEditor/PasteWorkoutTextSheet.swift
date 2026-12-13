import SwiftUI
import CadenceKit

/// "Paste workout text": an import, not an editor. Paste a workout written in the app's text syntax
/// (from a coach, the web app or an AI assistant); the server parses it (`POST /api/workouts/parse`)
/// and the steps land in the structured editor, replacing or following the current ones.
@MainActor
struct PasteWorkoutTextSheet: View {
    let sport: Sport
    let date: LocalDate
    let hasSteps: Bool
    /// steps (fresh ids), pool length, replace (true) or append
    let onImport: ([StructureNode], Double?, Bool) -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var parse: WorkoutTextParse? = nil
    @State private var parsedText = ""
    @State private var busy = false
    @State private var failed = false
    @State private var showSyntax = false

    var body: some View {
        let c = Theme.colors(accent)
        NavigationStack {
            Form {
                Section {
                    ZStack(alignment: .topLeading) {
                        if text.isEmpty {
                            Text(WorkoutTextHelp.placeholder(for: sport))
                                .font(.system(.subheadline, design: .monospaced))
                                .foregroundStyle(c.fg4)
                                .padding(.top, 8)
                                .padding(.leading, 5)
                                .allowsHitTesting(false)
                                .accessibilityHidden(true)
                        }
                        TextEditor(text: Binding(get: { text }, set: { text = WorkoutTextHelp.plainText($0) }))
                            .font(.system(.subheadline, design: .monospaced))
                            .scrollContentBackground(.hidden)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .frame(minHeight: 140)
                            .accessibilityLabel("Workout text")
                            .accessibilityIdentifier("paste-text")
                    }
                    if text.isEmpty {
                        PasteButton(payloadType: String.self) { strings in
                            text = WorkoutTextHelp.plainText(strings.first ?? "")
                        }
                        .buttonBorderShape(.capsule)
                        .labelStyle(.titleAndIcon)
                    }
                } footer: {
                    Button(showSyntax ? "Hide the syntax" : "How is it written?") { withAnimation { showSyntax.toggle() } }
                        .font(Theme.Typography.caption)
                }
                .listRowBackground(c.surface1)

                if showSyntax {
                    Section {
                        ForEach(WorkoutTextHelp.rows(for: sport)) { row in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(row.example).font(.system(.footnote, design: .monospaced)).foregroundStyle(c.fg1)
                                Text(row.meaning).font(Theme.Typography.caption).foregroundStyle(c.fg3)
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                    .listRowBackground(c.surface1)
                }

                if let parse, parsedText == text {
                    preview(parse, c)
                } else if busy {
                    Section { HStack(spacing: Theme.Space.s) { ProgressView(); Text("Reading the steps\u{2026}").foregroundStyle(c.fg3) } }
                        .listRowBackground(c.surface1)
                } else if failed {
                    Section { Label("Couldn\u{2019}t reach the server to read the text.", systemImage: "wifi.exclamationmark").foregroundStyle(c.fg2) }
                        .listRowBackground(c.surface1)
                }
            }
            .scrollContentBackground(.hidden)
            .screenBackground()
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("Paste workout text")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if hasSteps {
                        Menu("Add") {
                            Button("Replace the steps") { finish(replace: true) }
                            Button("Add after the steps") { finish(replace: false) }
                        }
                        .disabled(!canImport)
                    } else {
                        Button("Add") { finish(replace: true) }.fontWeight(.semibold).disabled(!canImport)
                    }
                }
            }
            .task(id: text) { await read() }
        }
    }

    private var canImport: Bool {
        guard let parse, parsedText == text else { return false }
        return !parse.structure.steps.isEmpty && !parse.issues.contains(where: \.isError)
    }

    @ViewBuilder
    private func preview(_ p: WorkoutTextParse, _ c: ThemeColors) -> some View {
        if !p.issues.isEmpty {
            Section {
                ForEach(Array(p.issues.prefix(6).enumerated()), id: \.offset) { _, issue in
                    Label {
                        Text("Line \(issue.line): \(issue.message)").foregroundStyle(issue.isError ? c.fg1 : c.fg2)
                    } icon: {
                        Image(systemName: issue.isError ? "exclamationmark.triangle.fill" : "info.circle").foregroundStyle(c.fg3)
                    }
                    .font(Theme.Typography.caption)
                }
            }
            .listRowBackground(c.surface1)
        }
        if !p.structure.steps.isEmpty {
            Section("What you\u{2019}ll get") {
                ForEach(WorkoutScreenModel.stepRows(p.structure.steps, sport: sport, units: model.units)) { row in
                    StepRowView(step: row)
                }
            }
            .listRowBackground(c.surface1)
        }
    }

    private func read() async {
        let t = text
        guard !t.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, let client = model.client else { parse = nil; return }
        try? await Task.sleep(for: .milliseconds(400))
        guard !Task.isCancelled else { return }
        busy = true; failed = false
        defer { busy = false }
        do {
            let r = try await client.parseWorkoutText(sport: sport, text: t, date: date)
            guard !Task.isCancelled else { return }
            parse = r
            parsedText = t
        } catch {
            if !Task.isCancelled { failed = true }
        }
    }

    private func finish(replace: Bool) {
        guard let parse, canImport else { return }
        onImport(StepTree.reassignIds(parse.structure.steps), parse.structure.poolLengthM, replace)
        dismiss()
    }
}
