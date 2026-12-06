import SwiftUI
import CadenceKit

/// Mark weeks as a training period (Calendar → week card → Set period): type, a label and the length
/// in weeks, starting with the selected week. "Add the recovery week" makes a 3 + 1 cycle in one go.
/// For a week already in a period: edit or remove that period.
@MainActor
struct PeriodSheet: View {
    let weekStart: LocalDate
    let phase: Phase?
    let onChange: () -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dismiss) private var dismiss
    @State private var type: PhaseType = .build
    @State private var label = ""
    @State private var weeks = 3
    @State private var addRecovery = true
    @State private var saving = false
    @State private var confirmDelete = false

    private var start: LocalDate { phase?.startDate ?? weekStart }
    private var endDate: LocalDate { Day(start).map { $0.adding(days: weeks * 7 - 1).string } ?? start }
    private var cycleEnd: LocalDate { Day(endDate).map { $0.adding(days: addRecovery && canAddRecovery ? 7 : 0).string } ?? endDate }
    private var canAddRecovery: Bool { phase == nil && type == .build }

    var body: some View {
        let c = Theme.colors(accent)
        NavigationStack {
            Form {
                Section {
                    Picker(selection: $type) {
                        ForEach(PhaseType.pickerCases, id: \.self) { t in Text(t.label).tag(t) }
                    } label: {
                        HStack(spacing: Theme.Space.xs) {
                            Text("Type")
                            Capsule().fill(PhaseColor.of(type)).frame(width: 10, height: 10)
                        }
                    }
                    .accessibilityIdentifier("period-type")
                    LabeledContent("Label") {
                        TextField("e.g. Block 1 · 5k build", text: $label)
                            .multilineTextAlignment(.trailing)
                            .accessibilityIdentifier("period-label")
                    }
                    Stepper(value: $weeks, in: 1...16) {
                        LabeledContent("Length", value: weeks == 1 ? "1 week" : "\(weeks) weeks")
                    }
                    .accessibilityIdentifier("period-weeks")
                    if canAddRecovery {
                        Toggle("Then a recovery week", isOn: $addRecovery)
                            .accessibilityIdentifier("period-recovery")
                    }
                } footer: {
                    Text(summary)
                }
                .listRowBackground(c.surface1)

                if phase != nil {
                    Section {
                        Button("Remove period", role: .destructive) { confirmDelete = true }
                    }
                    .listRowBackground(c.surface1)
                }
            }
            .scrollContentBackground(.hidden)
            .background(c.canvas.ignoresSafeArea())
            .navigationTitle(phase == nil ? "Set period" : "Edit period")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(saving)
                        .accessibilityIdentifier("period-save")
                }
            }
            .confirmationDialog("Remove this period?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Remove period", role: .destructive) { Task { await remove() } }
            } message: {
                Text("The workouts stay; only the period marking goes.")
            }
        }
        .presentationDetents([.medium, .large])
        .onAppear {
            if let phase {
                type = phase.type
                label = phase.label
                weeks = phase.weekCount
            }
        }
    }

    private var summary: String {
        var s = "\(Format.dateMedium(start)) \u{2013} \(Format.dateMedium(endDate))"
        if canAddRecovery && addRecovery { s += ", then recovery to \(Format.dateMedium(cycleEnd))" }
        return s + ". The calendar shows each week as \u{201C}week n of \(weeks)\u{201D} with the period\u{2019}s colour."
    }

    private func save() async {
        guard let client = model.client else { return }
        saving = true
        defer { saving = false }
        let name = label.trimmingCharacters(in: .whitespacesAndNewlines)
        let title = name.isEmpty ? type.label : name
        do {
            if let phase {
                _ = try await client.patchPhase(id: phase.id, PhaseInput(type: type, label: title, startDate: start, endDate: endDate))
            } else {
                _ = try await client.createPhase(PhaseInput(type: type, label: title, startDate: start, endDate: endDate))
                if canAddRecovery && addRecovery, let rs = Day(endDate)?.adding(days: 1).string {
                    let recoveryLabel = name.isEmpty ? "Recovery" : "\(name) \u{00B7} recovery"
                    _ = try await client.createPhase(PhaseInput(type: .recovery, label: recoveryLabel, startDate: rs, endDate: cycleEnd))
                }
            }
            model.showToast(phase == nil ? "Period set" : "Period saved")
            await model.didWrite()
            onChange()
            dismiss()
        } catch {
            model.showError(error, doing: "save the period")
        }
    }

    private func remove() async {
        guard let client = model.client, let phase else { return }
        do {
            _ = try await client.deletePhase(id: phase.id)
            await model.didWrite()
            onChange()
            dismiss()
        } catch {
            model.showError(error, doing: "remove the period")
        }
    }
}
