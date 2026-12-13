import SwiftUI
import CadenceKit

/// Edit every field of a race / goal (`Route.editEvent`): name, priority, status, day and start
/// time, sport and distance (with presets), goal time (live target pace) and free-text goal,
/// location, website, description and notes (Markdown), and the official result time once raced.
/// Sends only what changed (`EventEditDraft.patch`).
@MainActor
struct EditEventScreen: View {
    let id: String
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dismiss) private var dismiss
    @State private var original: Event? = nil
    @State private var draft: EventEditDraft? = nil
    @State private var distanceText = ""
    @State private var busy = false
    @State private var loadError: APIError? = nil
    @State private var editingGoalTime = false
    @State private var editingResultTime = false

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
        .navigationTitle("Edit race")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if busy {
                    ProgressView()
                } else {
                    Button("Save", action: save).disabled(!canSave)
                }
            }
        }
        .discardChangesGuard(isDirty: isDirty && !busy)
        .task { if original == nil { await load() } }
    }

    private var isDirty: Bool {
        guard let original, let draft else { return false }
        return draft.patch(from: original) != nil
    }

    private var canSave: Bool {
        guard let original, let draft else { return false }
        return draft.isValid && draft.patch(from: original) != nil
    }

    private var distanceUnit: (label: String, metres: Double) {
        model.units == .imperial ? ("mi", 1609.344) : ("km", 1000)
    }

    // MARK: Form

    private func form(_ e: Event, _ d: EventEditDraft, _ c: ThemeColors) -> some View {
        Form {
            Section("Name") {
                TextField("Race name", text: bind(\.name, d), axis: .vertical)
                    .lineLimit(1...3)
                    .accessibilityIdentifier("event-edit-name")
            }
            .listRowBackground(c.surface1)

            Section {
                Picker("Priority", selection: bind(\.priority, d)) {
                    ForEach(EventPriority.knownCases, id: \.self) { p in
                        Text("\(p.rawValue) \u{00B7} \(p.meaning)").tag(p)
                    }
                }
                Picker("Status", selection: bind(\.status, d)) {
                    ForEach(EventStatus.knownCases, id: \.self) { s in Text(s.label).tag(s) }
                }
            } header: {
                Text("Race")
            } footer: {
                Text("A = the season\u{2019}s main goal, B = important, C = a training race.")
            }
            .listRowBackground(c.surface1)

            Section("When") {
                DatePicker("Day", selection: Binding(get: { PickerDate.date(draft?.date ?? d.date) },
                                                     set: { v in update { $0.date = PickerDate.local(v) } }),
                           displayedComponents: .date)
                Toggle("Start time", isOn: Binding(get: { draft?.startTime != nil },
                                                   set: { on in withAnimation(Theme.Motion.snappy) { update { $0.startTime = on ? ($0.startTime ?? "09:00") : nil } } }))
                if let time = d.startTime {
                    DatePicker("Starts", selection: Binding(get: { ClockTime.date(draft?.startTime ?? time, on: d.date) },
                                                            set: { v in update { $0.startTime = ClockTime.string(from: v) } }),
                               displayedComponents: .hourAndMinute)
                }
            }
            .listRowBackground(c.surface1)

            Section("Course") {
                Picker("Sport", selection: bind(\.sport, d)) {
                    Text("Multisport / not set").tag(Sport?.none)
                    ForEach(Sport.knownCases, id: \.self) { s in
                        Label(s.label, systemImage: s.symbolName).tag(Sport?.some(s))
                    }
                }
                HStack {
                    Text("Distance")
                    Spacer()
                    TextField("None", text: $distanceText)
                        .keyboardType(.decimalPad)
                        .multilineTextAlignment(.trailing)
                        .monospacedDigit()
                        .frame(maxWidth: 110)
                        .onChange(of: distanceText) { _, v in applyDistance(v) }
                        .accessibilityLabel("Distance in \(distanceUnit.label == "km" ? "kilometres" : "miles")")
                    Text(distanceUnit.label).foregroundStyle(c.fg3)
                    Menu {
                        ForEach(EventEditDraft.presets, id: \.metres) { p in
                            Button(p.label) { setDistance(p.metres) }
                        }
                        Button("Clear", role: .destructive) { setDistance(nil) }
                    } label: {
                        Image(systemName: "list.bullet").foregroundStyle(c.fg2)
                    }
                    .accessibilityLabel("Common distances")
                }
                TextField("Location", text: bind(\.location, d))
                    .textContentType(.addressCity)
                TextField("Website", text: bind(\.url, d))
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
            }
            .listRowBackground(c.surface1)

            Section {
                Toggle("Goal time", isOn: Binding(get: { draft?.goalTimeSec != nil },
                                                  set: { on in withAnimation(Theme.Motion.snappy) {
                                                      update { $0.goalTimeSec = on ? ($0.goalTimeSec ?? defaultGoal($0)) : nil }
                                                      editingGoalTime = on
                                                  } }))
                if let g = d.goalTimeSec {
                    timeRow("Finish in", seconds: g, editing: $editingGoalTime, c) { v in update { $0.goalTimeSec = v } }
                    if let t = d.targetText(units: model.units) {
                        HStack {
                            Text(Format.usesPace(d.sport ?? .run) ? "Target pace" : "Target speed")
                            Spacer()
                            Text(t).monospacedDigit().foregroundStyle(c.fg2)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                TextField("Goal in words \u{2014} \u{201C}even splits, strong last 5 km\u{201D}", text: bind(\.goal, d), axis: .vertical)
                    .lineLimit(1...4)
            } header: {
                Text("Goal")
            } footer: {
                if d.goalTimeSec != nil && d.distanceM == nil { Text("Add the distance to see the target pace.") }
            }
            .listRowBackground(c.surface1)

            Section {
                MarkdownNoteField(prompt: "Course, start waves, logistics, cut-offs\u{2026}", text: bind(\.description, d),
                                  accessibilityLabel: "About the race")
            } header: {
                Text("About the race")
            } footer: {
                Text("Markdown works: **bold**, lists, links.")
            }
            .listRowBackground(c.surface1)

            Section(e.date < model.today ? "Race report" : "Plan & notes") {
                MarkdownNoteField(prompt: "Pacing plan, fuelling, kit list\u{2026}", text: bind(\.note, d), accessibilityLabel: "Notes")
            }
            .listRowBackground(c.surface1)

            if d.date <= model.today || d.resultTimeSec != nil {
                Section {
                    Toggle("Official time", isOn: Binding(get: { draft?.resultTimeSec != nil },
                                                          set: { on in withAnimation(Theme.Motion.snappy) {
                                                              update { $0.resultTimeSec = on ? ($0.resultTimeSec ?? $0.goalTimeSec ?? 3600) : nil }
                                                              editingResultTime = on
                                                          } }))
                    if let r = d.resultTimeSec {
                        timeRow("Finished in", seconds: r, editing: $editingResultTime, c) { v in update { $0.resultTimeSec = v } }
                    }
                } header: {
                    Text("Result")
                } footer: {
                    Text("Without it the linked activity\u{2019}s elapsed time counts.")
                }
                .listRowBackground(c.surface1)
            }
        }
        .scrollDismissesKeyboard(.interactively)
    }

    /// "Finish in 1:30:00" that opens hour / minute / second wheels in place.
    @ViewBuilder
    private func timeRow(_ title: String, seconds: Int, editing: Binding<Bool>, _ c: ThemeColors, set: @escaping (Int) -> Void) -> some View {
        Button { withAnimation(Theme.Motion.snappy) { editing.wrappedValue.toggle() } } label: {
            HStack {
                Text(title).foregroundStyle(c.fg1)
                Spacer()
                Text(Format.duration(Double(seconds), style: .hms))
                    .monospacedDigit()
                    .foregroundStyle(editing.wrappedValue ? c.accentInk : c.fg2)
            }
        }
        .accessibilityHint("Shows the time wheels")
        if editing.wrappedValue {
            HMSWheels(seconds: Binding(get: { seconds }, set: { set($0) }))
        }
    }

    // MARK: State

    private func bind<T>(_ key: WritableKeyPath<EventEditDraft, T>, _ fallback: EventEditDraft) -> Binding<T> {
        Binding(get: { (draft ?? fallback)[keyPath: key] }, set: { v in update { $0[keyPath: key] = v } })
    }

    private func update(_ change: (inout EventEditDraft) -> Void) {
        guard var d = draft else { return }
        change(&d)
        draft = d
    }

    /// A sensible starting goal: from the distance at an easy-ish pace, else an hour.
    private func defaultGoal(_ d: EventEditDraft) -> Int {
        guard let m = d.distanceM, m > 0 else { return 3600 }
        let secPerKm: Double = (d.sport ?? .run) == .bike ? 120 : ((d.sport ?? .run) == .swim ? 1200 : 300)
        return Int((m / 1000 * secPerKm / 60).rounded()) * 60
    }

    private func setDistance(_ metres: Double?) {
        update { $0.distanceM = metres }
        distanceText = metres.map { Format.number($0 / distanceUnit.metres, decimals: 2, trim: true) } ?? ""
    }

    private func applyDistance(_ text: String) {
        let t = text.replacingOccurrences(of: ",", with: ".").trimmingCharacters(in: .whitespaces)
        if t.isEmpty { update { $0.distanceM = nil }; return }
        guard let v = Double(t), v > 0 else { return }
        let metres = (v * distanceUnit.metres * 10).rounded() / 10
        // keep exact presets (21097.5 m) when the shown text still matches them
        if let cur = draft?.distanceM, abs(cur - metres) < distanceUnit.metres * 0.005 { return }
        update { $0.distanceM = metres }
    }

    private func load() async {
        guard let client = model.client else { return }
        do {
            let e = try await client.eventDetail(id: id).event
            original = e
            draft = EventEditDraft(e)
            distanceText = e.distanceM.map { Format.number($0 / distanceUnit.metres, decimals: 2, trim: true) } ?? ""
            loadError = nil
        } catch let e as APIError {
            loadError = e
        } catch {
            loadError = .transport(message: error.localizedDescription, offline: false)
        }
    }

    private func save() {
        guard let client = model.client, let original, let draft, let patch = draft.patch(from: original), !busy else { return }
        busy = true
        Task {
            do {
                _ = try await client.patchEvent(id: original.id, patch)
                await model.didWrite()
                busy = false
                dismiss()
            } catch {
                busy = false
                model.showError(error, doing: "save the race")
            }
        }
    }
}

/// Hours / minutes / seconds wheels for a finish time.
@MainActor
private struct HMSWheels: View {
    @Binding var seconds: Int

    var body: some View {
        let h = seconds / 3600, m = (seconds % 3600) / 60, s = seconds % 60
        HStack(spacing: 0) {
            wheel(value: h, range: 0...47, unit: "h") { seconds = max(1, $0 * 3600 + m * 60 + s) }
            wheel(value: m, range: 0...59, unit: "min") { seconds = max(1, h * 3600 + $0 * 60 + s) }
            wheel(value: s, range: 0...59, unit: "s") { seconds = max(1, h * 3600 + m * 60 + $0) }
        }
        .frame(height: 140)
    }

    private func wheel(value: Int, range: ClosedRange<Int>, unit: String, set: @escaping (Int) -> Void) -> some View {
        Picker(unit, selection: Binding(get: { value }, set: { set($0) })) {
            ForEach(Array(range), id: \.self) { v in Text("\(v) \(unit)").monospacedDigit().tag(v) }
        }
        .pickerStyle(.wheel)
        .frame(maxWidth: .infinity)
        .clipped()
    }
}
