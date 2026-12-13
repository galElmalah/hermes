import SwiftUI
import CadenceKit

/// Custom food form (UX spec §3.6): name, brand, barcode; a serving and what it weighs; nutrition
/// per serving or per 100 g (calories required, blank = unknown); more nutrients on demand.
/// From the add flow it reads "Save and add" and logs one serving straight away.
@MainActor
struct CustomFoodScreen: View {
    private let foodId: String?
    private let session: AddFoodSession?

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.hermesAccent) private var accent
    @State private var draft: CustomFoodDraft
    @State private var loaded: Food? = nil
    @State private var loading = false
    @State private var saving = false
    @State private var triedSave = false
    @State private var showsMore = false
    @State private var showsAll = false

    /// Route.customFood: edit (id) or create (nil, nothing logged).
    init(foodId: String?) {
        self.foodId = foodId
        self.session = nil
        _draft = State(initialValue: CustomFoodDraft())
    }

    /// Inside the add flow: create, then log one serving.
    init(session: AddFoodSession, name: String, barcode: String) {
        self.foodId = nil
        self.session = session
        _draft = State(initialValue: CustomFoodDraft(name: name, barcode: barcode))
    }

    private var isEdit: Bool { foodId != nil }

    var body: some View {
        let c = Theme.colors(accent)
        let errors = triedSave ? draft.errors : [:]
        Form {
            Section {
                TextField("Name", text: $draft.name)
                    .accessibilityIdentifier("food-name")
                error(errors[.name])
                TextField("Brand (optional)", text: $draft.brand)
                TextField("Barcode (optional)", text: $draft.barcode).keyboardType(.numberPad)
                error(errors[.barcode])
            }
            .listRowBackground(c.surface1)

            Section {
                HStack {
                    Text("Serving").foregroundStyle(c.fg1)
                    Spacer()
                    TextField("1 slice", text: $draft.servingLabel)
                        .multilineTextAlignment(.trailing)
                        .frame(maxWidth: 180)
                }
                HStack {
                    Text("Weighs").foregroundStyle(c.fg1)
                    Spacer()
                    TextField("optional", text: $draft.servingGramsText)
                        .keyboardType(.decimalPad)
                        .multilineTextAlignment(.trailing)
                        .monospacedDigit()
                        .frame(maxWidth: 120)
                    Text("g").foregroundStyle(c.fg3)
                }
                error(errors[.serving])
            } header: {
                Text("Serving").textCase(nil)
            } footer: {
                Text("With a weight you can log it by serving or in grams.").foregroundStyle(c.fg3)
            }
            .listRowBackground(c.surface1)

            Section {
                Picker("Nutrition", selection: $draft.basis) {
                    Text("Per serving").tag(CustomFoodBasis.perServing)
                    Text("Per 100 g").tag(CustomFoodBasis.per100g)
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
                nutrientRow(.kcal, required: true)
                error(errors[.kcal])
                nutrientRow(.proteinG)
                nutrientRow(.carbsG)
                nutrientRow(.fatG)
            } header: {
                Text("Nutrition").textCase(nil)
            }
            .listRowBackground(c.surface1)

            Section {
                DisclosureGroup("More nutrients", isExpanded: $showsMore) {
                    ForEach(NutrientKey.commonMicros) { k in nutrientRow(k) }
                    if showsAll {
                        ForEach(NutrientKey.micros.filter { !NutrientKey.commonMicros.contains($0) }) { k in nutrientRow(k) }
                    } else {
                        Button("Show all") { withAnimation { showsAll = true } }
                    }
                }
                .tint(c.fg2)
            } footer: {
                Text("Leave blank if the label doesn\u{2019}t list it. Blank is treated as unknown, not zero.").foregroundStyle(c.fg3)
            }
            .listRowBackground(c.surface1)

            if isEdit, let food = loaded {
                Section {
                    Button("Delete food", role: .destructive) { delete(food) }
                } footer: {
                    Text("Past entries keep their nutrition.").foregroundStyle(c.fg3)
                }
                .listRowBackground(c.surface1)
            }
        }
        .scrollContentBackground(.hidden)
        .background(c.canvas)
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle(isEdit ? "Edit food" : "Create food")
        .navigationBarTitleDisplayMode(.inline)
        .keyboardDoneButton()
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Button(action: save) {
                if saving { ProgressView() } else { Text(saveTitle) }
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(saving || loading)
            .padding(.horizontal, Theme.Space.gutter)
            .padding(.vertical, Theme.Space.s)
            .background(.bar)
            .accessibilityIdentifier("food-save")
        }
        .task { await load() }
        .overlay { if loading { ProgressView() } }
    }

    private var saveTitle: String {
        if isEdit { return "Save" }
        return session != nil ? "Save and add" : "Save food"
    }

    @ViewBuilder
    private func error(_ message: String?) -> some View {
        if let message {
            Label(message, systemImage: "exclamationmark.circle")
                .font(Theme.Typography.caption)
                .foregroundStyle(Theme.colors(accent).fg1)
        }
    }

    private func nutrientRow(_ key: NutrientKey, required: Bool = false) -> some View {
        let c = Theme.colors(accent)
        return HStack {
            Text(key.label).foregroundStyle(c.fg1)
            Spacer()
            TextField(required ? "required" : "", text: Binding(get: { draft.values[key] ?? "" }, set: { draft.values[key] = $0 }))
                .keyboardType(.decimalPad)
                .multilineTextAlignment(.trailing)
                .monospacedDigit()
                .frame(maxWidth: 110)
            Text(key == .kcal ? "kcal" : key.unit.rawValue).foregroundStyle(c.fg3).frame(width: 34, alignment: .leading)
        }
    }

    private func load() async {
        guard let id = foodId, loaded == nil, let client = model.client else { return }
        loading = true
        defer { loading = false }
        do {
            let f = try await client.food(id: id)
            loaded = f
            draft = CustomFoodDraft(food: f)
        } catch {
            model.showError(error, doing: "load the food")
        }
    }

    private func save() {
        triedSave = true
        guard draft.isValid, let client = model.client else { return }
        saving = true
        let input = draft.input
        Task {
            defer { saving = false }
            do {
                if let id = foodId {
                    _ = try await client.patchFood(id: id, input)
                    model.showToast("Saved \(input.name)")
                    await model.didWrite()
                    dismiss()
                    return
                }
                let food = try await client.createFood(input)
                if let session {
                    let p = NutritionMath.defaultPortion(food)
                    _ = await session.log(food: food, quantity: p.quantity, unit: p.unit, barcode: !(input.barcode ?? "").isEmpty, model: model)
                } else {
                    model.showToast("Created \(food.name)") {
                        _ = try? await client.deleteFood(id: food.id)
                        await model.didWrite()
                    }
                    await model.didWrite()
                }
                dismiss()
            } catch {
                model.showError(error, doing: "save the food")
            }
        }
    }

    private func delete(_ food: Food) {
        guard let client = model.client else { return }
        let restore = CustomFoodDraft(food: food).input
        dismiss()
        Task {
            do {
                _ = try await client.deleteFood(id: food.id)
                await model.didWrite()
                model.showToast("Deleted \(food.name). Past entries are kept.") {
                    _ = try? await client.createFood(restore)
                    await model.didWrite()
                }
            } catch {
                model.showError(error, doing: "delete the food")
            }
        }
    }
}
