import SwiftUI
import CadenceKit

/// Edit profile (the pencil on the Athlete header, Settings → Profile): name, sex and birth year
/// (settings), and weight / resting / max heart rate (dated thresholds: a new value is dated today
/// and the history keeps the old one, as on the web). Each change saves on its own.
@MainActor
struct ProfileEditScreen: View {
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var name = ""
    @State private var thresholds: CurrentThresholds?
    @State private var loadError: APIError?
    @State private var text: [ProfileField: String] = [:]
    @State private var invalid: ProfileField?
    @State private var saving: ProfileField?
    @FocusState private var focus: Focus?

    enum Focus: Hashable { case name, field(ProfileField) }

    var body: some View {
        let c = Theme.colors(accent)
        let units = model.units
        Form {
            if let s = model.settings {
                Section("You") {
                    LabeledContent("Name") {
                        TextField("Your name", text: $name)
                            .multilineTextAlignment(.trailing)
                            .textContentType(.name)
                            .submitLabel(.done)
                            .focused($focus, equals: .name)
                            .onSubmit(saveName)
                            .accessibilityIdentifier("profile-name")
                    }
                    Picker("Sex", selection: Binding(get: { model.settings?.sex ?? s.sex }, set: { v in
                        model.updateSettings(SettingsPatch(sex: v), doing: "save your profile") { $0.sex = v }
                    })) {
                        ForEach([Sex.female, .male, .unspecified], id: \.self) { Text($0.settingsLabel).tag($0) }
                        if !Sex.knownCases.contains(s.sex) { Text(s.sex.settingsLabel).tag(s.sex) }
                    }
                    .accessibilityIdentifier("profile-sex")
                    Picker("Birth year", selection: Binding(get: { model.settings?.birthYear ?? s.birthYear }, set: { v in
                        guard let v else { return }
                        model.updateSettings(SettingsPatch(birthYear: v), doing: "save your profile") { $0.birthYear = v }
                    })) {
                        if s.birthYear == nil { Text("Not set").tag(Int?.none) }
                        ForEach(BirthYear.options(), id: \.self) { y in Text(String(y)).tag(Int?.some(y)) }
                    }
                    .accessibilityIdentifier("profile-birth-year")
                }
                .listRowBackground(c.surface1)
            }

            Section {
                if thresholds == nil, let loadError {
                    FailedBlock(error: loadError) { Task { await load() } }
                } else {
                    ForEach(ProfileField.allCases) { f in fieldRow(f, units: units, c) }
                }
                NavigationLink(value: Route.weight) {
                    Label("Weight trend, log and goal", systemImage: "chart.line.downtrend.xyaxis")
                        .foregroundStyle(c.fg1)
                }
                .accessibilityIdentifier("profile-weight-trend")
            } header: {
                Text("Body")
            } footer: {
                Text(invalid.map { $0.rangeHint(units) + "." }
                     ?? "A new value is dated today; your history keeps the old one, so past zones and W/kg stay as they were.")
                    .foregroundStyle(invalid == nil ? c.fg3 : DataColor.serious)
            }
            .listRowBackground(c.surface1)
        }
        .scrollContentBackground(.hidden)
        .background(c.canvas.ignoresSafeArea())
        .navigationTitle("Edit profile")
        .navigationBarTitleDisplayMode(.inline)
        .scrollDismissesKeyboard(.interactively)
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") { focus = nil }
            }
        }
        .onChange(of: focus) { old, _ in
            switch old {
            case .name: saveName()
            case .field(let f): save(f)
            case nil: break
            }
        }
        .onAppear { if focus != .name { name = model.settings?.name ?? "" } }
        .task { await load() }
    }

    private func fieldRow(_ f: ProfileField, units: UnitSystem, _ c: ThemeColors) -> some View {
        LabeledContent(f.title) {
            HStack(spacing: Theme.Space.xxs) {
                if saving == f {
                    ProgressView().controlSize(.mini)
                }
                TextField("—", text: Binding(get: { text[f] ?? "" }, set: { text[f] = $0; if invalid == f { invalid = nil } }))
                    .keyboardType(f == .weight ? .decimalPad : .numberPad)
                    .multilineTextAlignment(.trailing)
                    .monospacedDigit()
                    .focused($focus, equals: .field(f))
                    .foregroundStyle(invalid == f ? DataColor.serious : c.fg1)
                    .frame(maxWidth: 90)
                    .accessibilityIdentifier("profile-\(f.rawValue)")
                Text(f.unit(units))
                    .foregroundStyle(c.fg3)
                    .frame(minWidth: 30, alignment: .leading)
            }
        }
    }

    // MARK: Saving

    private func saveName() {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != model.settings?.name else { return }
        model.updateSettings(SettingsPatch(name: trimmed), doing: "save your name") { $0.name = trimmed }
    }

    private func save(_ f: ProfileField) {
        let units = model.units
        let raw = (text[f] ?? "").trimmingCharacters(in: .whitespaces)
        let current = f.current(thresholds)
        guard !raw.isEmpty else {
            text[f] = f.display(current, units: units)
            return
        }
        guard let value = f.parse(raw, units: units) else {
            withAnimation(Theme.Motion.snappy) { invalid = f }
            return
        }
        invalid = nil
        guard ProfileField.changed(current, value), let client = model.client else {
            text[f] = f.display(current, units: units)
            return
        }
        let date = thresholds?.date ?? model.today
        saving = f
        Task {
            defer { saving = nil }
            do {
                if f == .weight {
                    // a reading in the weight log (the trend and history); the server moves the dated
                    // threshold only on a ≥ 0.5 kg change, so keep it exact here like the web Profile does
                    let logged = try await client.logWeight(date: date, kg: (value * 100).rounded() / 100)
                    if !logged.thresholdUpdated {
                        _ = try await client.createThreshold(ThresholdInput(kind: f.kind, value: value, effectiveFrom: date))
                    }
                } else {
                    _ = try await client.createThreshold(ThresholdInput(kind: f.kind, value: value, effectiveFrom: date))
                }
                model.showToast("\(f.title) saved from \(Format.dateMedium(date))")
                await load()
                await model.didWrite()
            } catch {
                text[f] = f.display(current, units: units)
                model.showError(error, doing: "save your \(f.title.lowercased())")
            }
        }
    }

    private func load() async {
        guard let client = model.client else { return }
        if model.settings == nil, let s = try? await client.settings() {
            model.apply(s)
            if focus != .name { name = s.name }
        }
        do {
            let th = try await client.currentThresholds()
            thresholds = th
            loadError = nil
            for f in ProfileField.allCases where focus != .field(f) {
                text[f] = f.display(f.current(th), units: model.units)
            }
        } catch let e as APIError {
            if thresholds == nil { loadError = e }
        } catch {}
    }
}
