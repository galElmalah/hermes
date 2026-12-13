import SwiftUI
import CadenceKit

/// Targets (UX spec §8): what to eat to lose weight at a sensible rate. Calories from a goal
/// (maintenance estimated from the profile, from your logs, or typed in, minus the deficit the rate
/// implies) or a fixed number; how much exercise counts; macros; water. Autosaves; a change applies
/// from today and past days keep the targets they had.
@MainActor
struct NutritionTargetsScreen: View {
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var remote = Remote<NutritionTargets>()
    @State private var draft = TargetsDraft()
    @State private var seeded = false
    @State private var saveTask: Task<Void, Never>? = nil
    @State private var saveState: EntryEditorSheet.SaveState = .idle

    private static let factors: [(Double, String)] = [(1.2, "Mostly sitting"), (1.375, "Lightly active"), (1.55, "Active"), (1.725, "Very active")]

    var body: some View {
        let c = Theme.colors(accent)
        Form {
            if remote.isOffline {
                Section { OfflineNotice(storedAt: remote.storedAt) }.listRowBackground(Color.clear)
            }
            if seeded {
                caloriesSection(c)
                resultSection(c)
                exerciseSection(c)
                macrosSection(c)
                waterSection(c)
            } else if remote.failedEmpty {
                Section { FailedBlock(error: remote.error) { Task { await load() } } }.listRowBackground(Color.clear)
            } else {
                Section { LoadingBlock() }.listRowBackground(Color.clear)
            }
        }
        .scrollContentBackground(.hidden)
        .background(c.canvas)
        .tint(c.fg2)
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Targets")
        .navigationBarTitleDisplayMode(.inline)
        .keyboardDoneButton()
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Group {
                    switch saveState {
                    case .idle: EmptyView()
                    case .saving: Text("Saving\u{2026}")
                    case .saved: Label("Saved", systemImage: "checkmark")
                    }
                }
                .font(Theme.Typography.bodySmall)
                .foregroundStyle(c.fg3)
            }
        }
        .task { await load() }
        .onChange(of: draft) { _, _ in if seeded { scheduleSave() } }
    }

    // MARK: Calories

    private func caloriesSection(_ c: ThemeColors) -> some View {
        Section {
            Picker("Calories", selection: $draft.calorieMode) {
                Text("From a goal").tag(TargetsDraft.CalorieMode.fromGoal)
                Text("Fixed number").tag(TargetsDraft.CalorieMode.fixed)
            }
            .pickerStyle(.segmented)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets())
            if draft.calorieMode == .fixed {
                NumberRow(label: "Daily calories", value: $draft.fixedKcal, unit: "kcal", placeholder: "2,100")
            } else {
                Picker("Goal", selection: $draft.goal) {
                    ForEach(TargetsDraft.Goal.allCases, id: \.self) { g in Text(g.title).tag(g) }
                }
                if draft.goal != .maintain {
                    Picker("Rate", selection: $draft.rateKg) {
                        ForEach(rates, id: \.self) { r in Text(rateLabel(r)).tag(r) }
                    }
                    .pickerStyle(.segmented)
                }
                Picker("Maintenance", selection: $draft.tdeeSource) {
                    Text("Estimate").tag(TdeeSource.formula)
                    Text("From my logs").tag(TdeeSource.observed)
                    Text("I know it").tag(TdeeSource.manual)
                }
                if draft.tdeeSource == .manual {
                    NumberRow(label: "Maintenance", value: $draft.tdeeKcal, unit: "kcal", placeholder: "2,600")
                } else {
                    NumberRow(label: "Height", value: $draft.heightCm, unit: "cm", placeholder: "180")
                    Picker("Activity", selection: $draft.activityFactor) {
                        ForEach(Self.factors, id: \.0) { f in Text(f.1).tag(f.0) }
                    }
                }
            }
        } header: {
            Text("Calories").textCase(nil)
        } footer: {
            if let p = draft.problem {
                Label(p, systemImage: "exclamationmark.circle").foregroundStyle(c.fg1)
            } else {
                Text(caloriesFooter).foregroundStyle(c.fg3)
            }
        }
        .listRowBackground(c.surface1)
    }

    private var rates: [Double] {
        let base = [0.25, 0.5, 0.75]
        return base.contains(draft.rateKg) ? base : (base + [draft.rateKg]).sorted()
    }

    private func rateLabel(_ kg: Double) -> String {
        if model.units == .imperial { return Format.number(kg / Format.kgPerPound, decimals: 1, trim: true) + " lb/wk" }
        return Format.number(kg, decimals: 2, trim: true) + " kg/wk"
    }

    private var caloriesFooter: String {
        guard draft.calorieMode == .fromGoal else { return "The same target every day." }
        switch draft.tdeeSource {
        case .observed: return "Uses what your logs and the weight trend say you burn, once there are 2 weeks of logs and weigh-ins. Until then, the estimate from your profile."
        case .manual: return "Your maintenance calories, e.g. from a metabolic test."
        default: return "Estimated from your profile (Mifflin\u{2013}St Jeor \u{00D7} activity) and your trend weight."
        }
    }

    private func resultSection(_ c: ThemeColors) -> some View {
        let r = remote.value?.resolved
        return Section {
            VStack(alignment: .leading, spacing: Theme.Space.xs) {
                Text("Daily target").font(Theme.Typography.label).foregroundStyle(c.fg3)
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(r?.kcal.map { NutritionFormat.kcal($0) } ?? Format.placeholder)
                        .font(Theme.Typography.statLarge)
                        .foregroundStyle(c.fg1)
                        .contentTransition(.numericText())
                    Text("kcal").font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
                }
                if let m = r?.maintenance, let d = r?.deficitKcal {
                    Text("\(NutritionFormat.kcal(m.tdeeKcal)) maintenance \(d >= 0 ? Format.minus : "+") \(NutritionFormat.kcal(abs(d))) \(d >= 0 ? "deficit" : "surplus")")
                        .font(Theme.Typography.bodySmall.monospacedDigit())
                        .foregroundStyle(c.fg2)
                    Text(methodLine(m)).font(Theme.Typography.caption).foregroundStyle(c.fg3)
                }
                ForEach(warnings(r), id: \.self) { w in
                    Label(w, systemImage: "exclamationmark.triangle")
                        .font(Theme.Typography.caption)
                        .foregroundStyle(c.fg2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.vertical, Theme.Space.xs)
            .animation(Theme.Motion.snappy, value: r)
        }
        .listRowBackground(c.surface1)
    }

    private func methodLine(_ m: NutritionMaintenance) -> String {
        switch m.method {
        case .observed: return "From your logged intake and weight trend."
        case .tdeeOverride: return "The maintenance you entered."
        default:
            var parts: [String] = []
            if let w = m.weightKg { parts.append(WeightUnits(model.units).text(w)) }
            if let h = m.heightCm { parts.append(Format.number(h) + " cm") }
            if let a = m.ageYears { parts.append(Format.number(a) + " y") }
            return "Mifflin\u{2013}St Jeor from " + parts.joined(separator: ", ") + (m.activityFactor.map { " \u{00D7} " + Format.number($0, decimals: 3, trim: true) } ?? "")
        }
    }

    private func warnings(_ r: ResolvedNutritionTargets?) -> [String] {
        var out = r?.warnings ?? []
        let weight = r?.maintenance?.weightKg
        if draft.calorieMode == .fromGoal, draft.isAggressive(weightKg: weight) {
            out.append("That is faster than ~1% of body weight a week, which is hard to sustain alongside building run volume.")
        }
        return out
    }

    private func exerciseSection(_ c: ThemeColors) -> some View {
        Section {
            Picker("Count exercise calories", selection: $draft.exerciseAdjust) {
                Text("All").tag(ExerciseAdjust.full)
                Text("Half").tag(ExerciseAdjust.half)
                Text("None").tag(ExerciseAdjust.none)
            }
            .pickerStyle(.segmented)
        } header: {
            Text("Count exercise calories").textCase(nil)
        } footer: {
            Text("Garmin\u{2019}s calorie estimates often run high. Half is a safer default while cutting.").foregroundStyle(c.fg3)
        }
        .listRowBackground(c.surface1)
    }

    // MARK: Macros

    private func macrosSection(_ c: ThemeColors) -> some View {
        let r = remote.value?.resolved
        return Section {
            Picker("Macros", selection: $draft.macroMode) {
                ForEach(TargetsDraft.MacroMode.allCases, id: \.self) { m in Text(m.title).tag(m) }
            }
            .pickerStyle(.segmented)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets())
            switch draft.macroMode {
            case .perKg:
                Stepper(value: $draft.proteinPerKg, in: 0.8...3.5, step: 0.1) {
                    macroLabel("Protein", "\(Format.number(draft.proteinPerKg, decimals: 1)) g/kg", result: r?.proteinG, kcalPerG: 4, c)
                }
                NumberRow(label: "Fat", value: $draft.fatG, unit: "g", placeholder: "optional")
                NumberRow(label: "Carbs", value: $draft.carbsG, unit: "g", placeholder: "optional")
            case .grams:
                NumberRow(label: "Protein", value: $draft.proteinG, unit: "g", placeholder: "166")
                NumberRow(label: "Carbs", value: $draft.carbsG, unit: "g", placeholder: "210")
                NumberRow(label: "Fat", value: $draft.fatG, unit: "g", placeholder: "66")
            case .percent:
                Stepper(value: $draft.proteinPct, in: 5...70, step: 5) { macroLabel("Protein", "\(Format.number(draft.proteinPct))%", result: r?.proteinG, kcalPerG: 4, c) }
                Stepper(value: $draft.carbsPct, in: 5...80, step: 5) { macroLabel("Carbs", "\(Format.number(draft.carbsPct))%", result: r?.carbsG, kcalPerG: 4, c) }
                Stepper(value: $draft.fatPct, in: 5...70, step: 5) { macroLabel("Fat", "\(Format.number(draft.fatPct))%", result: r?.fatG, kcalPerG: 9, c) }
            }
            NumberRow(label: "Fiber", value: $draft.fiberG, unit: "g", placeholder: "30")
        } header: {
            Text("Macros").textCase(nil)
        } footer: {
            Text(macroFooter(r)).foregroundStyle(c.fg3)
        }
        .listRowBackground(c.surface1)
    }

    private func macroLabel(_ name: String, _ value: String, result: Double?, kcalPerG: Double, _ c: ThemeColors) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text(name).foregroundStyle(c.fg1)
                Text(value).foregroundStyle(c.fg2).monospacedDigit()
            }
            if let g = result {
                Text("\(Format.number(g)) g\(Format.dot)\(NutritionFormat.kcal(g * kcalPerG)) kcal")
                    .font(Theme.Typography.caption.monospacedDigit())
                    .foregroundStyle(c.fg3)
            }
        }
    }

    private func macroFooter(_ r: ResolvedNutritionTargets?) -> String {
        switch draft.macroMode {
        case .perKg:
            let w = r?.maintenance?.weightKg.map { " Based on your trend weight " + WeightUnits(model.units).text($0) + "." } ?? ""
            return "2.0 g/kg of protein protects muscle during a cut.\(w)"
        case .percent:
            let total = draft.percentTotal
            return total == 100 ? "Shares of your daily calories." : "These add up to \(Format.number(total))%, not 100%."
        case .grams:
            return "Fixed grams every day."
        }
    }

    // MARK: Water

    private func waterSection(_ c: ThemeColors) -> some View {
        Section {
            NumberRow(label: "Daily water", value: Binding(get: { draft.waterMl.map { $0 / 1000 } }, set: { draft.waterMl = $0.map { $0 * 1000 } }),
                      unit: "L", placeholder: "2.5", decimals: 2)
            NumberRow(label: "Glass size", value: Binding(get: { draft.glassMl }, set: { draft.glassMl = $0 ?? 250 }), unit: "ml", placeholder: "250")
        } header: {
            Text("Water").textCase(nil)
        } footer: {
            Text("Targets apply from today. Past days keep the targets they had.").foregroundStyle(c.fg3)
        }
        .listRowBackground(c.surface1)
    }

    // MARK: Data

    private func load() async {
        guard let client = model.client else { return }
        await remote.load(cached: { client.cached(Endpoints.nutritionTargets()) }, fetch: { try await client.nutritionTargets() })
        if !seeded, let t = remote.value {
            if let input = t.input { draft = TargetsDraft(input: input) }
            seeded = true
        }
    }

    private func scheduleSave() {
        saveTask?.cancel()
        saveTask = Task {
            try? await Task.sleep(for: .milliseconds(800))
            guard !Task.isCancelled, let client = model.client, draft.problem == nil else { return }
            saveState = .saving
            var input = draft.input
            input.effectiveFrom = model.today
            do {
                let saved = try await client.putNutritionTargets(input)
                withAnimation(Theme.Motion.snappy) { remote.set(saved) }
                saveState = .saved
                await model.didWriteQuietly()
                try? await Task.sleep(for: .seconds(1.5))
                if saveState == .saved { saveState = .idle }
            } catch {
                saveState = .idle
                model.showError(error, doing: "save targets")
            }
        }
    }
}

/// A numeric row bound to `Double?`: label, right-aligned field, unit. Empty = nil.
@MainActor
struct NumberRow: View {
    let label: String
    @Binding var value: Double?
    let unit: String
    var placeholder = ""
    var decimals = 0
    @Environment(\.hermesAccent) private var accent
    @State private var text = ""
    @FocusState private var focused: Bool

    var body: some View {
        let c = Theme.colors(accent)
        HStack {
            Text(label).foregroundStyle(c.fg1)
            Spacer()
            TextField(placeholder, text: $text)
                .keyboardType(.decimalPad)
                .multilineTextAlignment(.trailing)
                .monospacedDigit()
                .focused($focused)
                .frame(maxWidth: 120)
                .onChange(of: text) { _, t in
                    let v = Double(t.replacingOccurrences(of: ",", with: ".").filter { $0.isNumber || $0 == "." })
                    if v != value { value = t.isEmpty ? nil : v }
                }
            Text(unit).foregroundStyle(c.fg3).frame(width: 34, alignment: .leading)
        }
        .onAppear { text = format(value) }
        .onChange(of: value) { _, v in if !focused { text = format(v) } }
    }

    private func format(_ v: Double?) -> String {
        guard let v else { return "" }
        return Format.number(v, decimals: decimals, trim: true).replacingOccurrences(of: ",", with: "")
    }
}
