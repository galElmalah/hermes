import SwiftUI
import CadenceKit

/// Foods & meals (UX spec §9): My foods · Meals, filtered by the search field. Tap to edit; swipe to
/// delete with Undo (past entries keep their nutrition, so deleting never changes history).
@MainActor
struct FoodsLibraryScreen: View {
    enum Tab: String, CaseIterable { case foods, meals }

    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var tab: Tab = .foods
    @State private var query = ""
    @State private var foods = Remote<CustomFoods>()
    @State private var meals = Remote<SavedMeals>()

    var body: some View {
        let c = Theme.colors(accent)
        List {
            Section {
                Picker("Show", selection: $tab) {
                    Text("My foods").tag(Tab.foods)
                    Text("Meals").tag(Tab.meals)
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            }
            if tab == .foods { foodList(c) } else { mealList(c) }
        }
        .listStyle(.insetGrouped)
        .screenBackground()
        .searchable(text: $query, prompt: tab == .foods ? "Search my foods" : "Search meals")
        .navigationTitle("Foods & meals")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                if tab == .foods {
                    NavigationLink(value: Route.customFood(id: nil)) { Image(systemName: "plus") }
                        .accessibilityLabel(Text("Create food"))
                }
            }
        }
        .refreshable { await load() }
        .task(id: model.dataVersion) { await load() }
    }

    @ViewBuilder
    private func foodList(_ c: ThemeColors) -> some View {
        let list = (foods.value?.foods ?? [])
            .filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) || ($0.brand ?? "").localizedCaseInsensitiveContains(query) }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        if !list.isEmpty {
            Section {
                ForEach(list) { f in
                    NavigationLink(value: Route.customFood(id: f.id)) { foodRow(f, c) }
                        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                            Button(role: .destructive) { delete(f) } label: { Label("Delete", systemImage: "trash") }
                        }
                }
            }
            .listRowBackground(c.surface1)
        } else if foods.value != nil {
            Section {
                EmptyState(symbol: "carrot", title: query.isEmpty ? "No custom foods yet" : "No match",
                           message: query.isEmpty ? "Foods you create or scan without a match show up here." : nil,
                           actionTitle: query.isEmpty ? "Create food" : nil,
                           action: query.isEmpty ? { model.push(.customFood(id: nil)) } : nil)
            }
            .listRowBackground(Color.clear)
        } else if foods.failedEmpty {
            Section { FailedBlock(error: foods.error) { Task { await load() } } }.listRowBackground(Color.clear)
        } else {
            Section { SkeletonRows() }.listRowBackground(c.surface1)
        }
    }

    private func foodRow(_ f: Food, _ c: ThemeColors) -> some View {
        let p = NutritionMath.defaultPortion(f)
        let kcal = NutritionMath.portion(f, quantity: p.quantity, unit: p.unit)?.nutrients.kcal
        return HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(f.name).foregroundStyle(c.fg1).lineLimit(1)
                Text(([f.brand].compactMap { $0 } + [NutritionFormat.amount(quantity: p.quantity, unit: p.unit)]).joined(separator: Format.dot))
                    .font(Theme.Typography.bodySmall).foregroundStyle(c.fg3).lineLimit(1)
            }
            Spacer()
            Text("\(NutritionFormat.kcal(kcal)) kcal").font(Theme.Typography.numeric).foregroundStyle(c.fg2)
        }
    }

    @ViewBuilder
    private func mealList(_ c: ThemeColors) -> some View {
        let list = (meals.value?.meals ?? [])
            .filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        if !list.isEmpty {
            Section {
                ForEach(list) { m in
                    NavigationLink(value: Route.savedMeal(id: m.id)) {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(m.name).foregroundStyle(c.fg1).lineLimit(1)
                                Text(NutritionWriter.items(m.items.count) + (m.defaultMeal.map { Format.dot + $0.title } ?? ""))
                                    .font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
                            }
                            Spacer()
                            Text("\(NutritionFormat.kcal(m.perPortion.kcal)) kcal").font(Theme.Typography.numeric).foregroundStyle(c.fg2)
                        }
                    }
                    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                        Button(role: .destructive) { delete(m) } label: { Label("Delete", systemImage: "trash") }
                    }
                }
            }
            .listRowBackground(c.surface1)
        } else if meals.value != nil {
            Section {
                EmptyState(symbol: "takeoutbag.and.cup.and.straw", title: query.isEmpty ? "No saved meals yet" : "No match",
                           message: query.isEmpty ? "Save a meal from the diary\u{2019}s \u{22EF} menu to log it again in one tap." : nil)
            }
            .listRowBackground(Color.clear)
        } else {
            Section { SkeletonRows() }.listRowBackground(c.surface1)
        }
    }

    private func load() async {
        guard let client = model.client else { return }
        async let a: Void = foods.load(cached: { client.cached(Endpoints.customFoods()) }, fetch: { CustomFoods(foods: try await client.customFoods()) })
        async let b: Void = meals.load(cached: { client.cached(Endpoints.savedMeals()) }, fetch: { SavedMeals(meals: try await client.savedMeals()) })
        _ = await (a, b)
    }

    private func delete(_ f: Food) {
        guard let client = model.client else { return }
        let restore = CustomFoodDraft(food: f).input
        withAnimation { foods.update { CustomFoods(foods: $0.foods.filter { $0.id != f.id }) } }
        Task {
            do {
                _ = try await client.deleteFood(id: f.id)
                model.showToast("Deleted \(f.name). Past entries are kept.") {
                    _ = try? await client.createFood(restore)
                    await model.didWrite()
                }
            } catch {
                model.showError(error, doing: "delete \(f.name)")
                await load()
            }
        }
    }

    private func delete(_ m: SavedMeal) {
        guard let client = model.client else { return }
        withAnimation { meals.update { SavedMeals(meals: $0.meals.filter { $0.id != m.id }) } }
        Task {
            do {
                _ = try await client.deleteSavedMeal(id: m.id)
                model.showToast("Deleted \(m.name)") {
                    _ = try? await client.createSavedMeal(m.asInput)
                    await model.didWrite()
                }
            } catch {
                model.showError(error, doing: "delete \(m.name)")
                await load()
            }
        }
    }
}

extension SavedMeal {
    /// The body to create this meal again (Undo of a delete).
    var asInput: SavedMealInput {
        let items: [FoodItemInput] = items.map { i in
            if let id = i.foodId, i.kind == .food { return FoodItemInput(foodId: id, quantity: i.quantity, unit: i.unit) }
            return FoodItemInput(quick: QuickItemInput(name: i.name, nutrients: i.nutrients))
        }
        return SavedMealInput(name: name, note: note, defaultMeal: defaultMeal, yields: yields, items: items)
    }
}

/// One saved meal: rename, default meal, its items and totals, log it, delete it.
@MainActor
struct SavedMealScreen: View {
    let id: String
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.hermesAccent) private var accent
    @State private var remote = Remote<SavedMeal>()
    @State private var name = ""
    @State private var logging: AddFoodContext? = nil
    @State private var portions = 1.0
    @State private var meal: MealSlot = .breakfast

    var body: some View {
        let c = Theme.colors(accent)
        List {
            if let m = remote.value {
                Section {
                    TextField("Name", text: $name)
                        .font(Theme.Typography.title3)
                        .onSubmit { rename(m) }
                    Picker("Usually for", selection: Binding(get: { m.defaultMeal ?? .unknown }, set: { setDefault(m, $0) })) {
                        Text("Any meal").tag(MealSlot.unknown)
                        ForEach(MealSlot.ordered, id: \.self) { s in Text(s.title).tag(s) }
                    }
                }
                .listRowBackground(c.surface1)
                Section {
                    NutrientSummary(nutrients: m.perPortion).padding(.vertical, Theme.Space.xs)
                } footer: {
                    if m.yields != 1 { Text("Per portion. The recipe makes \(Format.number(m.yields, decimals: 1, trim: true)).") }
                }
                .listRowBackground(c.surface1)
                Section {
                    ForEach(Array(m.items.enumerated()), id: \.offset) { _, item in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.name).foregroundStyle(c.fg1).lineLimit(1)
                                Text(item.kind == .quick ? "Quick add" : NutritionFormat.amount(quantity: item.quantity, unit: item.unit))
                                    .font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
                            }
                            Spacer()
                            Text(NutritionFormat.kcal(item.nutrients.kcal)).monospacedDigit().foregroundStyle(c.fg2)
                        }
                    }
                } header: {
                    Text("Items").textCase(nil)
                }
                .listRowBackground(c.surface1)
                Section {
                    Button("Delete meal", role: .destructive) { delete(m) }
                }
                .listRowBackground(c.surface1)
            } else if remote.failedEmpty {
                Section { FailedBlock(error: remote.error) { Task { await load() } } }.listRowBackground(Color.clear)
            } else {
                Section { LoadingBlock() }.listRowBackground(Color.clear)
            }
        }
        .listStyle(.insetGrouped)
        .screenBackground()
        .navigationTitle("Saved meal")
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let m = remote.value {
                Button("Add to today\u{2019}s \(meal.title.lowercased())") { log(m) }
                    .buttonStyle(PrimaryButtonStyle())
                    .padding(.horizontal, Theme.Space.gutter)
                    .padding(.vertical, Theme.Space.s)
                    .background(.bar)
            }
        }
        .task { await load() }
    }

    private func load() async {
        guard let client = model.client else { return }
        await remote.load(cached: { client.cached(Endpoints.savedMeal(id: id)) }, fetch: { try await client.savedMeal(id: id) })
        if let m = remote.value {
            if name.isEmpty { name = m.name }
            meal = m.defaultMeal ?? NutritionMath.mealForNow()
        }
    }

    private func rename(_ m: SavedMeal) {
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !n.isEmpty, n != m.name, let client = model.client else { return }
        Task {
            if let saved = try? await client.patchSavedMeal(id: m.id, SavedMealPatch(name: n)) { remote.set(saved); model.showToast("Renamed to \(n)") }
        }
    }

    private func setDefault(_ m: SavedMeal, _ slot: MealSlot) {
        guard let client = model.client else { return }
        Task {
            if let saved = try? await client.patchSavedMeal(id: m.id, SavedMealPatch(defaultMeal: slot == .unknown ? .null : .value(slot))) {
                remote.set(saved)
                meal = saved.defaultMeal ?? meal
            }
        }
    }

    private func log(_ m: SavedMeal) {
        guard let client = model.client else { return }
        let slot = meal
        Task {
            do {
                let created = try await client.logSavedMeal(id: m.id, LogMealInput(date: model.today, meal: slot))
                let ids = created.map(\.id)
                model.showToast("Added \(m.name) to \(slot.title)") {
                    _ = try? await client.deleteEntries(.ids(ids))
                    await model.didWrite()
                }
                await model.didWrite()
            } catch {
                model.showError(error, doing: "add \(m.name)")
            }
        }
    }

    private func delete(_ m: SavedMeal) {
        guard let client = model.client else { return }
        dismiss()
        Task {
            do {
                _ = try await client.deleteSavedMeal(id: m.id)
                await model.didWrite()
                model.showToast("Deleted \(m.name)") {
                    _ = try? await client.createSavedMeal(m.asInput)
                    await model.didWrite()
                }
            } catch {
                model.showError(error, doing: "delete \(m.name)")
            }
        }
    }
}
