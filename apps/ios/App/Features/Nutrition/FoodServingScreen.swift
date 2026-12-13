import SwiftUI
import CadenceKit

/// Serving picker (UX spec §3.3): amount + unit with serving chips, meal and date, a live preview
/// (kcal rolls as you type), the full nutrient list, and "Add to Breakfast" (or "Replace").
@MainActor
struct FoodServingScreen: View {
    let food: Food
    let session: AddFoodSession
    var barcode = false

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.hermesAccent) private var accent
    @State private var draft: ServingDraft
    @State private var saving = false
    @State private var showsNutrients = false
    @State private var copying = false
    @FocusState private var amountFocused: Bool

    init(food: Food, session: AddFoodSession, barcode: Bool = false) {
        self.food = food
        self.session = session
        self.barcode = barcode
        let seed: (Double, String)?
        if let old = session.replacing {
            if NutritionMath.isValid(food, unit: old.unit) {
                seed = (old.quantity, old.unit)
            } else if let g = old.grams, food.servingOnly != true {
                seed = (g.rounded(), "g")
            } else {
                seed = nil
            }
        } else {
            seed = NutritionMath.quickPortion(food)
        }
        _draft = State(initialValue: ServingDraft(food: food, quantity: seed?.0, unit: seed?.1))
    }

    var body: some View {
        let c = Theme.colors(accent)
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Space.l) {
                header(c)
                amountCard(c)
                placeCard(c)
                VStack(alignment: .leading, spacing: Theme.Space.m) {
                    NutrientSummary(nutrients: draft.nutrients)
                    DisclosureGroup(isExpanded: $showsNutrients) {
                        NutrientList(nutrients: draft.nutrients ?? Nutrients())
                            .padding(.top, Theme.Space.xs)
                    } label: {
                        Text("Nutrients (\((draft.nutrients ?? Nutrients()).knownKeys.count))")
                            .font(Theme.Typography.body)
                            .foregroundStyle(c.fg1)
                    }
                    .tint(c.fg2)
                }
                .hermesCard()
                secondaryActions(c)
            }
            .padding(.horizontal, Theme.Space.gutter)
            .padding(.top, Theme.Space.s)
            .padding(.bottom, Theme.Space.xl)
        }
        .screenBackground()
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle(session.replacing == nil ? "Add food" : "Replace")
        .navigationBarTitleDisplayMode(.inline)
        .keyboardDoneButton()
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Button(action: add) {
                if saving { ProgressView().tint(c.onAccent) } else { Text(primaryTitle) }
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(!draft.isValid || saving)
            .padding(.horizontal, Theme.Space.gutter)
            .padding(.vertical, Theme.Space.s)
            .background(.bar)
            .accessibilityIdentifier("serving-add")
        }
        .sensoryFeedback(.selection, trigger: session.meal)
    }

    private var primaryTitle: String {
        session.replacing == nil ? "Add to \(session.meal.title)" : "Replace with this"
    }

    private func header(_ c: ThemeColors) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(food.name)
                .font(Theme.Typography.title2)
                .foregroundStyle(c.fg1)
                .fixedSize(horizontal: false, vertical: true)
            Text(sourceLine)
                .font(Theme.Typography.bodySmall)
                .foregroundStyle(c.fg3)
        }
    }

    private var sourceLine: String {
        var parts: [String] = []
        if let b = food.brand, !b.isEmpty { parts.append(b) }
        switch food.source {
        case .custom: parts.append("My food")
        case .usda: parts.append(food.verified ? "Verified\(Format.dot)USDA" : "USDA branded")
        case .off: parts.append("Open Food Facts")
        case .unknown: break
        }
        if barcode { parts.append("Scanned") }
        return parts.joined(separator: Format.dot)
    }

    private func amountCard(_ c: ThemeColors) -> some View {
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            HStack(spacing: Theme.Space.s) {
                TextField("Amount", text: $draft.quantityText)
                    .keyboardType(.decimalPad)
                    .font(Theme.Typography.statMedium)
                    .foregroundStyle(c.fg1)
                    .focused($amountFocused)
                    .padding(.horizontal, Theme.Space.s)
                    .frame(width: 110, height: 48)
                    .background(c.surface2, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
                    .accessibilityLabel(Text("Amount"))
                    .accessibilityIdentifier("serving-amount")
                    .onChange(of: amountFocused) { _, f in
                        if f { selectAll() }
                    }
                Menu {
                    Picker("Unit", selection: Binding(get: { draft.unit }, set: { draft.setUnit($0) })) {
                        ForEach(draft.unitOptions, id: \.self) { u in
                            Text(NutritionFormat.unitOption(u, food: food)).tag(u)
                        }
                    }
                } label: {
                    HStack {
                        Text(NutritionFormat.unitOption(draft.unit, food: food))
                            .foregroundStyle(c.fg1)
                            .lineLimit(1)
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(c.fg3)
                    }
                    .font(Theme.Typography.body)
                    .padding(.horizontal, Theme.Space.s)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .background(c.surface2, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
                }
                .accessibilityLabel(Text("Unit, \(draft.unit)"))
            }
            if !draft.servingChips.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: Theme.Space.xs) {
                        ForEach(draft.servingChips, id: \.label) { s in
                            let on = draft.unit == s.label && draft.quantity == 1
                            Button { draft.pick(serving: s.label) } label: {
                                Text(s.label)
                                    .font(Theme.Typography.bodySmall)
                                    .foregroundStyle(on ? c.fg1 : c.fg2)
                                    .padding(.horizontal, Theme.Space.s)
                                    .frame(minHeight: 32)
                                    .background(on ? c.surfaceActive : c.surface2, in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(on ? .isSelected : [])
                        }
                    }
                }
                // scrolls edge to edge inside the card and clips at its edges (not the screen's)
                .contentMargins(.horizontal, Theme.Space.card, for: .scrollContent)
                .padding(.horizontal, -Theme.Space.card)
            }
            if draft.quantity == nil && !draft.quantityText.isEmpty {
                Label("Enter an amount like 150, 1.5 or 1/2", systemImage: "exclamationmark.circle")
                    .font(Theme.Typography.caption).foregroundStyle(c.fg1)
            }
        }
        .hermesCard()
    }

    private func placeCard(_ c: ThemeColors) -> some View {
        @Bindable var s = session
        return VStack(spacing: 0) {
            FormRow("Meal") { MealMenu(meal: $s.meal) }
            Divider().overlay(c.line1)
            FormRow("Date") {
                DatePicker("Date", selection: Binding(get: { PickerDate.date(s.date) }, set: { s.date = PickerDate.local($0) }),
                           displayedComponents: .date)
                    .labelsHidden()
            }
        }
        .padding(.horizontal, Theme.Space.card)
        .padding(.vertical, Theme.Space.xxs)
        .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
    }

    @ViewBuilder
    private func secondaryActions(_ c: ThemeColors) -> some View {
        if food.source == .custom {
            NavigationLink(value: Route.customFood(id: food.id)) {
                Text("Edit food").font(Theme.Typography.bodySmall.weight(.semibold)).foregroundStyle(c.fg2)
            }
            .frame(maxWidth: .infinity)
        } else {
            Button {
                Task { await copyToMyFoods() }
            } label: {
                Text(copying ? "Copying\u{2026}" : "Copy to my foods")
                    .font(Theme.Typography.bodySmall.weight(.semibold))
                    .foregroundStyle(c.fg2)
            }
            .buttonStyle(.plain)
            .frame(maxWidth: .infinity)
            .disabled(copying)
        }
    }

    private func selectAll() {
        DispatchQueue.main.async {
            UIApplication.shared.sendAction(#selector(UIResponder.selectAll(_:)), to: nil, from: nil, for: nil)
        }
    }

    private func add() {
        guard let q = draft.quantity, draft.isValid else { return }
        saving = true
        Task {
            let ok = await session.log(food: food, quantity: q, unit: draft.unit, barcode: barcode, model: model)
            saving = false
            if ok { dismiss() }
        }
    }

    /// An editable custom copy (per 100 g, same servings).
    private func copyToMyFoods() async {
        guard let client = model.client else { return }
        copying = true
        defer { copying = false }
        var input = CustomFoodInput(name: food.name, brand: food.brand, barcode: nil, basis: .per100g,
                                    nutrients: food.per100g, servings: food.servings.isEmpty ? nil : food.servings)
        input.densityGPerMl = food.densityGPerMl
        do {
            let created = try await client.createFood(input)
            model.showToast("Copied to my foods") {
                _ = try? await client.deleteFood(id: created.id)
            }
        } catch {
            model.showError(error, doing: "copy the food")
        }
    }
}

/// Route.foodDetail: loads the food, then the serving picker (outside the add sheet).
@MainActor
struct FoodDetailScreen: View {
    let foodId: String
    @State private var session: AddFoodSession
    @State private var remote = Remote<Food>()
    @Environment(AppModel.self) private var model

    init(foodId: String, date: LocalDate, meal: MealSlot) {
        self.foodId = foodId
        _session = State(initialValue: AddFoodSession(date: date, meal: meal))
    }

    var body: some View {
        Group {
            if let f = remote.value {
                FoodServingScreen(food: f, session: session)
            } else if remote.failedEmpty {
                FailedBlock(error: remote.error) { Task { await load() } }
            } else {
                LoadingBlock()
            }
        }
        .screenBackground()
        .task { await load() }
    }

    private func load() async {
        guard let client = model.client else { return }
        await remote.load(cached: { client.cached(Endpoints.food(id: foodId)) }, fetch: { try await client.food(id: foodId) })
    }
}

// MARK: - Quick add

/// Quick add (UX §3.5): calories (required) and optional macros and label.
@MainActor
struct QuickAddScreen: View {
    let session: AddFoodSession
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.hermesAccent) private var accent
    @State private var draft = QuickAddDraft()
    @State private var saving = false
    @FocusState private var focus: Field?

    enum Field: Hashable { case kcal, protein, carbs, fat, name }

    var body: some View {
        let c = Theme.colors(accent)
        @Bindable var s = session
        Form {
            Section {
                numberRow("Calories", "kcal", text: $draft.kcalText, field: .kcal)
            }
            .listRowBackground(c.surface1)
            Section {
                numberRow("Protein", "g", text: $draft.proteinText, field: .protein)
                numberRow("Carbs", "g", text: $draft.carbsText, field: .carbs)
                numberRow("Fat", "g", text: $draft.fatText, field: .fat)
            } header: {
                Text("Macros (optional)").textCase(nil)
            } footer: {
                if let hint = draft.macroHint { Text(hint).foregroundStyle(c.fg3) }
            }
            .listRowBackground(c.surface1)
            Section {
                TextField("e.g. Office cake", text: $draft.name)
                    .focused($focus, equals: .name)
                    .submitLabel(.done)
            } header: {
                Text("Label (optional)").textCase(nil)
            }
            .listRowBackground(c.surface1)
            Section {
                FormRow("Meal") { MealMenu(meal: $s.meal) }
                DatePicker("Date", selection: Binding(get: { PickerDate.date(s.date) }, set: { s.date = PickerDate.local($0) }),
                           displayedComponents: .date)
                    .foregroundStyle(c.fg2)
            }
            .listRowBackground(c.surface1)
        }
        .scrollContentBackground(.hidden)
        .background(c.canvas)
        .navigationTitle("Quick add")
        .navigationBarTitleDisplayMode(.inline)
        .keyboardDoneButton()
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Button(draft.addTitle, action: add)
                .buttonStyle(PrimaryButtonStyle())
                .disabled(!draft.isValid || saving)
                .padding(.horizontal, Theme.Space.gutter)
                .padding(.vertical, Theme.Space.s)
                .background(.bar)
        }
        .onAppear { focus = .kcal }
    }

    private func numberRow(_ label: String, _ unit: String, text: Binding<String>, field: Field) -> some View {
        let c = Theme.colors(accent)
        return HStack {
            Text(label).foregroundStyle(c.fg1)
            Spacer()
            TextField("0", text: text)
                .keyboardType(.decimalPad)
                .multilineTextAlignment(.trailing)
                .monospacedDigit()
                .focused($focus, equals: field)
                .frame(maxWidth: 120)
            Text(unit).foregroundStyle(c.fg3).frame(width: 34, alignment: .leading)
        }
    }

    private func add() {
        saving = true
        Task {
            let ok = await session.logQuick(draft.input, model: model)
            saving = false
            if ok { dismiss() }
        }
    }
}

// MARK: - Saved meal (log)

/// Log a saved meal: tick the items, pick a portion (½ · 1 · 1½ · 2 ×), "Add 4 items to Lunch".
@MainActor
struct SavedMealLogScreen: View {
    let meal: SavedMeal
    let session: AddFoodSession
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.hermesAccent) private var accent
    @State private var off: Set<Int> = []
    @State private var portions = 1.0
    @State private var saving = false

    var body: some View {
        let c = Theme.colors(accent)
        let picked = meal.items.enumerated().filter { !off.contains($0.offset) }.map(\.element)
        let factor = portions / max(meal.yields, 0.0001)
        let total = NutritionMath.scale(NutritionMath.sum(picked.map(\.nutrients)), by: factor)
        List {
            Section {
                NutrientSummary(nutrients: NutritionMath.round(total))
                    .padding(.vertical, Theme.Space.xs)
                Picker("Portion", selection: $portions) {
                    Text("\u{00BD}\u{00D7}").tag(0.5)
                    Text("1\u{00D7}").tag(1.0)
                    Text("1\u{00BD}\u{00D7}").tag(1.5)
                    Text("2\u{00D7}").tag(2.0)
                }
                .pickerStyle(.segmented)
            } footer: {
                if meal.yields != 1 { Text("The recipe makes \(Format.number(meal.yields, decimals: 1, trim: true)) portions.") }
            }
            .listRowBackground(c.surface1)
            Section {
                ForEach(Array(meal.items.enumerated()), id: \.offset) { i, item in
                    Button {
                        if off.contains(i) { off.remove(i) } else { off.insert(i) }
                    } label: {
                        HStack(spacing: Theme.Space.s) {
                            Image(systemName: off.contains(i) ? "circle" : "checkmark.circle.fill")
                                .foregroundStyle(off.contains(i) ? c.fg4 : c.fg1)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.name).foregroundStyle(c.fg1).lineLimit(1)
                                Text(item.kind == .quick ? "Quick add" : NutritionFormat.amount(quantity: item.quantity * factor, unit: item.unit))
                                    .font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
                            }
                            Spacer()
                            Text(NutritionFormat.kcal((item.nutrients.kcal ?? 0) * factor)).monospacedDigit().foregroundStyle(c.fg2)
                        }
                    }
                    .buttonStyle(.plain)
                }
            } header: {
                Text("Items").textCase(nil)
            }
            .listRowBackground(c.surface1)
        }
        .listStyle(.insetGrouped)
        .screenBackground()
        .navigationTitle(meal.name)
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Button("Add \(NutritionWriter.items(picked.count)) to \(session.meal.title)") {
                saving = true
                Task {
                    let ok = await session.logMeal(meal, portions: portions, items: picked, model: model)
                    saving = false
                    if ok { dismiss() }
                }
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(picked.isEmpty || saving)
            .padding(.horizontal, Theme.Space.gutter)
            .padding(.vertical, Theme.Space.s)
            .background(.bar)
        }
    }
}
