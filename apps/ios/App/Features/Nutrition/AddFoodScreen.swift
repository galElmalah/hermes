import SwiftUI
import CadenceKit

// Add food (UX spec §3): search with Recent / Frequent / My foods / Meals, one-tap re-log, debounced
// database search, barcode scan, quick add, create food, saved meals. Presented as a sheet over the
// diary (it stays open after adding, with a running tally) or pushed (Route.addFood).

/// Screens pushed inside the add flow.
enum AddRoute: Hashable {
    case food(Food, barcode: Bool)
    case quickAdd
    case newFood(name: String, barcode: String)
    case meal(SavedMeal)
}

/// State shared by the add flow's screens: where entries go, what was added (tally), and the
/// entry being replaced ("Find a match").
@MainActor
@Observable
final class AddFoodSession {
    var date: LocalDate
    var meal: MealSlot
    var replacing: FoodEntry?
    private(set) var addedCount = 0
    private(set) var addedKcal = 0.0
    /// food ids added in this session (the row shows a check for a moment)
    private(set) var justAdded: Set<String> = []

    init(date: LocalDate, meal: MealSlot, replacing: FoodEntry? = nil) {
        self.date = date
        self.meal = meal
        self.replacing = replacing
    }

    private func record(_ created: [FoodEntry], flash id: String?) {
        addedCount += created.count
        addedKcal += created.reduce(0) { $0 + ($1.nutrients.kcal ?? 0) }
        if let id {
            justAdded.insert(id)
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(1.6))
                self.justAdded.remove(id)
            }
        }
    }

    /// Logs a food (or replaces `replacing` with it). true on success.
    func log(food: Food, quantity: Double, unit: String, barcode: Bool, model: AppModel) async -> Bool {
        let input = FoodEntryInput(item: FoodItemInput(foodId: food.id, quantity: quantity, unit: unit),
                                   date: date, meal: meal, barcode: barcode)
        if let old = replacing { return await replace(old, with: input, name: food.name, model: model) }
        let created = await NutritionWriter(model: model).add([input], label: food.name, meal: meal)
        guard let created else { return false }
        record(created, flash: food.id)
        return true
    }

    func logQuick(_ quick: QuickItemInput, model: AppModel) async -> Bool {
        let input = FoodEntryInput(item: FoodItemInput(quick: quick), date: date, meal: meal)
        let label = quick.name ?? "\(Format.number(quick.nutrients.kcal ?? NutritionMath.kcalFromMacros(quick.nutrients))) kcal"
        guard let created = await NutritionWriter(model: model).add([input], label: label, meal: meal) else { return false }
        record(created, flash: nil)
        return true
    }

    /// A saved meal: all items through the server's log (portions), or a subset as single entries.
    func logMeal(_ saved: SavedMeal, portions: Double, items: [FoodItem], model: AppModel) async -> Bool {
        guard let client = model.client, !items.isEmpty else { return false }
        do {
            let created: [FoodEntry]
            if items.count == saved.items.count {
                created = try await client.logSavedMeal(id: saved.id, LogMealInput(date: date, meal: meal, portions: portions))
            } else {
                let factor = portions / max(saved.yields, 0.0001)
                let inputs: [FoodEntryInput] = items.map { item in
                    let it: FoodItemInput
                    if let id = item.foodId, item.kind == .food {
                        it = FoodItemInput(foodId: id, quantity: item.quantity * factor, unit: item.unit)
                    } else {
                        it = FoodItemInput(quick: QuickItemInput(name: item.name, nutrients: item.nutrients), quantity: factor)
                    }
                    return FoodEntryInput(item: it, date: date, meal: meal)
                }
                created = try await client.addEntries(inputs)
            }
            let ids = created.map(\.id)
            model.showToast("Added \(saved.name) to \(meal.title)") {
                _ = try? await client.deleteEntries(.ids(ids))
                await model.didWrite()
            }
            record(created, flash: saved.id)
            await model.didWrite()
            return true
        } catch {
            model.showError(error, doing: "add \(saved.name)")
            return false
        }
    }

    private func replace(_ old: FoodEntry, with input: FoodEntryInput, name: String, model: AppModel) async -> Bool {
        guard let client = model.client else { return false }
        do {
            let created = try await client.addEntries([input])
            let removed = try await client.deleteEntry(id: old.id)
            replacing = nil
            let ids = created.map(\.id)
            model.showToast("Replaced \(old.name) with \(name)") {
                _ = try? await client.deleteEntries(.ids(ids))
                _ = try? await client.restoreEntries(removed)
                await model.didWrite()
            }
            record(created, flash: nil)
            await model.didWrite()
            return true
        } catch {
            model.showError(error, doing: "replace \(old.name)")
            return false
        }
    }
}

/// The sheet: its own navigation stack, the toast, and Done.
@MainActor
struct AddFoodSheet: View {
    let context: AddFoodContext
    @State private var session: AddFoodSession

    init(context: AddFoodContext) {
        self.context = context
        _session = State(initialValue: AddFoodSession(date: context.date, meal: context.meal, replacing: context.replacing))
    }

    var body: some View {
        NavigationStack {
            AddFoodScreen(session: session, inSheet: true, initialQuery: context.query,
                          startScanning: context.scan, startOnQuickAdd: context.startOnQuickAdd)
                .hermesDestinations()
        }
        // the search screen hosts the toast itself, under its footer (see `toastHost(enabled:)`)
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }
}

/// Search screen. Empty query → Recent · Frequent · My foods · Meals; typing → your foods first,
/// then saved meals, then the databases (USDA, Open Food Facts), 20 at a time.
@MainActor
struct AddFoodScreen: View {
    enum Tab: String, CaseIterable, Identifiable {
        case recent, frequent, mine, meals
        var id: String { rawValue }
        var title: String {
            switch self {
            case .recent: return "Recent"
            case .frequent: return "Frequent"
            case .mine: return "My foods"
            case .meals: return "Meals"
            }
        }
    }

    @State private var session: AddFoodSession
    let inSheet: Bool
    private let startScanning: Bool
    private let startOnQuickAdd: Bool

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.hermesAccent) private var accent
    @AppStorage("nutrition.addTab") private var tab: Tab = .recent
    @State private var query: String
    @State private var recent = Remote<RecentFoods>()
    @State private var custom = Remote<CustomFoods>()
    @State private var meals = Remote<SavedMeals>()
    @State private var results: [Food] = []
    @State private var searchedQuery = ""
    @State private var page = 1
    @State private var hasMore = false
    @State private var searching = false
    @State private var searchError: APIError? = nil
    @State private var failedSources: [String] = []
    @State private var scanning = false
    @State private var typingBarcode = false
    @State private var lookingUp = false
    @State private var pushed: AddRoute? = nil
    @State private var didStart = false

    /// Pushed from a route: its own session.
    init(date: LocalDate, meal: MealSlot) {
        _session = State(initialValue: AddFoodSession(date: date, meal: meal))
        inSheet = false
        startScanning = false
        startOnQuickAdd = false
        _query = State(initialValue: "")
    }

    init(session: AddFoodSession, inSheet: Bool, initialQuery: String = "", startScanning: Bool = false, startOnQuickAdd: Bool = false) {
        _session = State(initialValue: session)
        self.inSheet = inSheet
        self.startScanning = startScanning
        self.startOnQuickAdd = startOnQuickAdd
        _query = State(initialValue: initialQuery)
    }

    private var trimmed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        let c = Theme.colors(accent)
        List {
            if session.replacing != nil { replacingBanner(c) }
            if trimmed.isEmpty {
                browse(c)
            } else {
                searchResults(c)
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(.compact)
        .contentMargins(.top, Theme.Space.xs, for: .scrollContent)
        // no empty header band above the first section (the tabs sat ~40 pt under the search field)
        .environment(\.defaultMinListHeaderHeight, 0)
        .screenBackground()
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search foods")
        // keep Close / Done in the bar while the search is active (the search's own ✕ only ends
        // the search, so closing the sheet took two taps)
        .modifier(KeepToolbarWhileSearching())
        .autocorrectionDisabled()
        .modifier(SearchFocusOnAppear())
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbar(c) }
        .safeAreaInset(edge: .bottom, spacing: 0) { footer(c) }
        .toastHost(enabled: inSheet)
        .navigationDestination(item: $pushed) { route in destination(route).toastHost(enabled: inSheet) }
        .task { await loadLibrary() }
        .task(id: trimmed) { await search(reset: true) }
        .onAppear(perform: start)
        .fullScreenCover(isPresented: $scanning) {
            BarcodeScannerView(onFound: { food in pushed = .food(food, barcode: true) },
                               onCreate: { code in pushed = .newFood(name: "", barcode: code) })
        }
        .sheet(isPresented: $typingBarcode) {
            BarcodeEntrySheet(onFound: { food in pushed = .food(food, barcode: true) },
                              onCreate: { code in pushed = .newFood(name: "", barcode: code) })
                .presentationDetents([.medium])
        }
    }

    // MARK: Browse (empty query)

    @ViewBuilder
    private func browse(_ c: ThemeColors) -> some View {
        Section {
            Picker("Show", selection: $tab) {
                ForEach(Tab.allCases) { t in Text(t.title).tag(t) }
            }
            .pickerStyle(.segmented)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
            .accessibilityIdentifier("add-food-tabs")
        }
        switch tab {
        case .recent: foodSection(recent.value?.recent, loading: recent.isFirstLoad, empty: "Foods you log show up here.", c)
        case .frequent: foodSection(recent.value?.frequent, loading: recent.isFirstLoad, empty: "Your most-logged foods of the last 90 days show up here.", c)
        case .mine: foodSection(custom.value?.foods.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending },
                                loading: custom.isFirstLoad, empty: "Foods you create or scan without a match show up here.", c)
        case .meals: mealSection(meals.value?.meals.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending },
                                 loading: meals.isFirstLoad, c)
        }
    }

    @ViewBuilder
    private func foodSection(_ foods: [Food]?, loading: Bool, empty: String, _ c: ThemeColors) -> some View {
        if let foods, !foods.isEmpty {
            Section {
                ForEach(foods) { f in foodRow(f) }
            }
            .listRowBackground(c.surface1)
        } else if loading && foods == nil {
            Section { SkeletonRows() }.listRowBackground(c.surface1)
        } else {
            Section {
                Text(empty).font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, Theme.Space.l)
            }
            .listRowBackground(Color.clear)
        }
    }

    @ViewBuilder
    private func mealSection(_ list: [SavedMeal]?, loading: Bool, _ c: ThemeColors) -> some View {
        if let list, !list.isEmpty {
            Section {
                ForEach(list) { m in mealRow(m) }
            }
            .listRowBackground(c.surface1)
        } else if loading && list == nil {
            Section { SkeletonRows() }.listRowBackground(c.surface1)
        } else {
            Section {
                EmptyState(symbol: "takeoutbag.and.cup.and.straw", title: "No saved meals yet",
                           message: "Save a meal from the diary\u{2019}s \u{22EF} menu to log it again in one tap.")
            }
            .listRowBackground(Color.clear)
        }
    }

    // MARK: Search

    @ViewBuilder
    private func searchResults(_ c: ThemeColors) -> some View {
        let local = localMatches
        let localIds = Set(local.map(\.id))
        let mealHits = (meals.value?.meals ?? []).filter { $0.name.localizedCaseInsensitiveContains(trimmed) }
        let db = results.filter { !localIds.contains($0.id) }
        if !local.isEmpty {
            Section { ForEach(local) { f in foodRow(f) } } header: { groupHeader("Your foods") }
                .listRowBackground(c.surface1)
        }
        if !mealHits.isEmpty {
            Section { ForEach(mealHits) { m in mealRow(m) } } header: { groupHeader("Saved meals") }
                .listRowBackground(c.surface1)
        }
        if lookingUp {
            Section { HStack { ProgressView(); Text("Looking up barcode\u{2026}").foregroundStyle(c.fg3) } }
                .listRowBackground(c.surface1)
        }
        if !db.isEmpty || (searching && results.isEmpty) {
            Section {
                ForEach(db) { f in foodRow(f) }
                if searching && results.isEmpty { SkeletonRows(count: 3) }
                if hasMore && !searching {
                    Button("Show more") { Task { await search(reset: false) } }
                        .font(Theme.Typography.bodySmall.weight(.semibold))
                        .foregroundStyle(c.fg2)
                        .frame(maxWidth: .infinity)
                }
                if searching && !results.isEmpty { ProgressView().frame(maxWidth: .infinity) }
            } header: {
                groupHeader("Database")
            } footer: {
                if !failedSources.isEmpty {
                    Text("\(failedSources.joined(separator: " and ")) didn\u{2019}t answer. Results may be missing.")
                        .font(Theme.Typography.caption).foregroundStyle(c.fg3)
                }
            }
            .listRowBackground(c.surface1)
        }
        if let e = searchError, results.isEmpty, !searching {
            Section {
                VStack(spacing: Theme.Space.s) {
                    Text(e.isOffline ? "You\u{2019}re offline. Your own foods still work." : "Couldn\u{2019}t reach the food database. Your own foods still work.")
                        .font(Theme.Typography.bodySmall).foregroundStyle(c.fg2).multilineTextAlignment(.center)
                    Button("Retry") { Task { await search(reset: true) } }.buttonStyle(.bordered).tint(c.fg1)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, Theme.Space.s)
            }
            .listRowBackground(Color.clear)
        } else if !searching, searchedQuery == trimmed, local.isEmpty, mealHits.isEmpty, db.isEmpty, !lookingUp {
            Section { noResults(c) }.listRowBackground(Color.clear)
        }
    }

    private func noResults(_ c: ThemeColors) -> some View {
        VStack(spacing: Theme.Space.s) {
            Image(systemName: "magnifyingglass").font(.title2).foregroundStyle(c.fg3)
            Text("No foods match \u{201C}\(trimmed)\u{201D}").font(Theme.Typography.title3).foregroundStyle(c.fg1)
                .multilineTextAlignment(.center)
            Text("Check the spelling, scan the barcode, or create it.")
                .font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
            HStack {
                Button("Create \u{201C}\(trimmed)\u{201D}") { pushed = .newFood(name: trimmed, barcode: "") }
                    .buttonStyle(.bordered).tint(c.fg1)
                Button("Quick add") { pushed = .quickAdd }.buttonStyle(.bordered).tint(c.fg1)
            }
            .padding(.top, Theme.Space.xs)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, Theme.Space.l)
    }

    private func groupHeader(_ title: String) -> some View {
        Text(title).font(Theme.Typography.label).foregroundStyle(Theme.colors(accent).fg3).textCase(nil)
    }

    /// Recent, frequent and custom foods matching the query (instant, no network).
    private var localMatches: [Food] {
        let pool = (recent.value?.recent ?? []) + (recent.value?.frequent ?? []) + (custom.value?.foods ?? [])
        var seen = Set<String>()
        return pool.filter { f in
            guard !seen.contains(f.id) else { return false }
            let hit = f.name.localizedCaseInsensitiveContains(trimmed) || (f.brand?.localizedCaseInsensitiveContains(trimmed) ?? false)
            if hit { seen.insert(f.id) }
            return hit
        }
        .prefix(8)
        .map { $0 }
    }

    // MARK: Rows

    private func foodRow(_ f: Food) -> some View {
        FoodResultRow(food: f, added: session.justAdded.contains(f.id), showsAdd: session.replacing == nil) {
            let p = NutritionMath.quickPortion(f)
            Task { _ = await session.log(food: f, quantity: p.quantity, unit: p.unit, barcode: false, model: model) }
        } open: {
            pushed = .food(f, barcode: false)
        }
    }

    private func mealRow(_ m: SavedMeal) -> some View {
        SavedMealRow(meal: m, added: session.justAdded.contains(m.id), showsAdd: session.replacing == nil) {
            Task { _ = await session.logMeal(m, portions: 1, items: m.items, model: model) }
        } open: {
            pushed = .meal(m)
        }
    }

    /// Where the next item goes: "Add to Breakfast ⌄" over "Today", as the bar's title. The bar stays
    /// while searching (`KeepToolbarWhileSearching`, for Close), so its row carries this instead of a
    /// list row of its own between the search field and the tabs.
    private func destinationTitle(_ c: ThemeColors) -> some View {
        VStack(spacing: 0) {
            MealMenu(meal: $session.meal, prefix: session.replacing == nil ? "Add to" : "In")
            Text(NutritionFormat.dayTitle(session.date, today: model.today))
                .font(Theme.Typography.caption)
                .foregroundStyle(c.fg3)
        }
        .lineLimit(1)
        // a bar title: it stops growing where the system's own titles do
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("add-food-destination")
    }

    private func replacingBanner(_ c: ThemeColors) -> some View {
        Section {
            HStack(spacing: Theme.Space.s) {
                Image(systemName: "arrow.triangle.2.circlepath").foregroundStyle(c.fg2)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Replacing \(session.replacing?.name ?? "")").font(Theme.Typography.body.weight(.semibold)).foregroundStyle(c.fg1)
                    Text("Pick the right food; the amount carries over where the units allow.")
                        .font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
                }
            }
        }
        .listRowBackground(c.surface1)
    }

    // MARK: Chrome

    @ToolbarContentBuilder
    private func toolbar(_ c: ThemeColors) -> some ToolbarContent {
        ToolbarItem(placement: .principal) { destinationTitle(c) }
        if inSheet {
            ToolbarItem(placement: .cancellationAction) {
                Button(session.addedCount > 0 ? "Done" : "Close") { dismiss() }
            }
        }
    }

    @ViewBuilder
    private func footer(_ c: ThemeColors) -> some View {
        VStack(spacing: Theme.Space.s) {
            if session.addedCount > 0 && inSheet {
                HStack {
                    Text("\(session.addedCount) added\(Format.dot)\(NutritionFormat.kcal(session.addedKcal)) kcal")
                        .font(Theme.Typography.body.monospacedDigit())
                        .foregroundStyle(c.fg1)
                        .contentTransition(.numericText())
                    Spacer()
                    Button("Done") { dismiss() }
                        .buttonStyle(PrimaryButtonStyle())
                        .frame(width: 120)
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            if session.replacing == nil {
                HStack(spacing: Theme.Space.s) {
                    footerButton("Scan", "barcode.viewfinder") { openScanner() }
                        .accessibilityLabel(Text("Scan barcode"))
                        .accessibilityIdentifier("add-food-scan")
                    footerButton("Quick add", "bolt") { pushed = .quickAdd }
                    footerButton("Create", "plus.square") { pushed = .newFood(name: trimmed, barcode: "") }
                        .accessibilityLabel(Text("Create food"))
                }
            }
        }
        .padding(.horizontal, Theme.Space.gutter)
        .padding(.vertical, Theme.Space.s)
        .background(.bar)
        .animation(Theme.Motion.snappy, value: session.addedCount)
    }

    private func footerButton(_ title: String, _ symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: symbol)
                .font(Theme.Typography.body.weight(.medium))
                .foregroundStyle(Theme.colors(accent).fg1)
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(Theme.colors(accent).surface2, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func destination(_ route: AddRoute) -> some View {
        switch route {
        case .food(let f, let barcode): FoodServingScreen(food: f, session: session, barcode: barcode)
        case .quickAdd: QuickAddScreen(session: session)
        case .newFood(let name, let barcode): CustomFoodScreen(session: session, name: name, barcode: barcode)
        case .meal(let m): SavedMealLogScreen(meal: m, session: session)
        }
    }

    // MARK: Data

    private func start() {
        guard !didStart else { return }
        didStart = true
        if startScanning { openScanner() }
        if startOnQuickAdd { pushed = .quickAdd }
    }

    private func openScanner() {
        if BarcodeScannerView.isAvailable { scanning = true } else { typingBarcode = true }
    }

    private func loadLibrary() async {
        guard let client = model.client else { return }
        async let a: Void = recent.load(cached: { client.cached(Endpoints.recentFoods(limit: 50)) },
                                        fetch: { try await client.recentFoods(limit: 50) })
        async let b: Void = custom.load(cached: { client.cached(Endpoints.customFoods()) },
                                        fetch: { CustomFoods(foods: try await client.customFoods()) })
        async let m: Void = meals.load(cached: { client.cached(Endpoints.savedMeals()) },
                                       fetch: { SavedMeals(meals: try await client.savedMeals()) })
        _ = await (a, b, m)
    }

    /// Debounced (250 ms). A pasted 8–14 digit code is looked up as a barcode instead.
    private func search(reset: Bool) async {
        let q = trimmed
        guard let client = model.client else { return }
        if reset {
            results = []; page = 1; hasMore = false; searchError = nil; failedSources = []; searchedQuery = ""
        }
        guard !q.isEmpty else { searching = false; return }
        if reset {
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
        }
        if reset, q.count >= 8, q.count <= 14, q.allSatisfy(\.isNumber) {
            lookingUp = true
            defer { lookingUp = false }
            if let food = try? await client.barcode(q) { results = [food] }
            searchedQuery = q
            return
        }
        searching = true
        defer { searching = false }
        do {
            let next = reset ? 1 : page + 1
            let r = try await client.searchFoods(q, page: next)
            guard q == trimmed else { return }
            results = reset ? r.results : results + r.results.filter { n in !results.contains { $0.id == n.id } }
            page = r.page
            hasMore = r.hasMore
            failedSources = r.sources.filter { !$0.ok && $0.source != "local" }.map { $0.source == "usda" ? "USDA" : "Open Food Facts" }
            searchError = nil
        } catch is CancellationError {
            return
        } catch let e as APIError {
            if case .transport = e, Task.isCancelled { return }
            searchError = e
        } catch {
            return
        }
        searchedQuery = q
    }
}

/// iOS 18: put the cursor in the search field when the sheet opens.
private struct KeepToolbarWhileSearching: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 17.1, *) {
            content.searchPresentationToolbarBehavior(.avoidHidingContent)
        } else {
            content
        }
    }
}

private struct SearchFocusOnAppear: ViewModifier {
    @FocusState private var focused: Bool
    func body(content: Content) -> some View {
        #if compiler(>=6.0)
        if #available(iOS 18.0, *) {
            content
                .searchFocused($focused)
                .task {
                    try? await Task.sleep(for: .milliseconds(350))
                    focused = true
                }
        } else {
            content
        }
        #else
        content
        #endif
    }
}

// MARK: - Rows

/// Name / "1 medium · 105 kcal · Brand" / ＋ (one tap with the last-used or default portion).
@MainActor
struct FoodResultRow: View {
    let food: Food
    let added: Bool
    let showsAdd: Bool
    let add: () -> Void
    let open: () -> Void
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        let p = NutritionMath.quickPortion(food)
        let kcal = NutritionMath.portion(food, quantity: p.quantity, unit: p.unit)?.nutrients.kcal
        HStack(spacing: Theme.Space.s) {
            Button(action: open) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(food.name).font(Theme.Typography.body).foregroundStyle(c.fg1).lineLimit(2)
                    Text(detail(p, kcal)).font(Theme.Typography.bodySmall).foregroundStyle(c.fg3).lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(Text("Choose the amount"))
            if showsAdd {
                Button(action: add) {
                    Image(systemName: added ? "checkmark" : "plus")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(added ? c.fg2 : c.fg1)
                        .frame(width: 36, height: 36)
                        .background(c.surface2, in: Circle())
                        .contentTransition(.symbolEffect(.replace))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .sensoryFeedback(.success, trigger: added) { _, new in new }
                .accessibilityLabel(Text("Add \(food.name), \(NutritionFormat.amount(quantity: p.quantity, unit: p.unit))"))
            }
        }
        .padding(.vertical, 2)
    }

    private func detail(_ p: (quantity: Double, unit: String), _ kcal: Double?) -> String {
        var parts = [NutritionFormat.amount(quantity: p.quantity, unit: p.unit) + Format.dot + NutritionFormat.kcal(kcal) + Format.unitSpace + "kcal"]
        if let b = food.brand, !b.isEmpty { parts.append(b) }
        if food.verified { parts.append("Verified") }
        return parts.joined(separator: Format.dot)
    }
}

@MainActor
struct SavedMealRow: View {
    let meal: SavedMeal
    let added: Bool
    let showsAdd: Bool
    let add: () -> Void
    let open: () -> Void
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        HStack(spacing: Theme.Space.s) {
            Button(action: open) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(meal.name).font(Theme.Typography.body).foregroundStyle(c.fg1).lineLimit(1)
                    Text("\(NutritionWriter.items(meal.items.count))\(Format.dot)\(NutritionFormat.kcal(meal.perPortion.kcal)) kcal")
                        .font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if showsAdd {
                Button(action: add) {
                    Image(systemName: added ? "checkmark" : "plus")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(added ? c.fg2 : c.fg1)
                        .frame(width: 36, height: 36)
                        .background(c.surface2, in: Circle())
                        .contentTransition(.symbolEffect(.replace))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("Add \(meal.name)"))
            }
        }
        .padding(.vertical, 2)
    }
}

struct SkeletonRows: View {
    var count = 4
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        ForEach(0..<count, id: \.self) { _ in
            VStack(alignment: .leading, spacing: 6) {
                Text("Greek yogurt, plain").font(Theme.Typography.body)
                Text("1 container · 146 kcal").font(Theme.Typography.bodySmall)
            }
            .redacted(reason: .placeholder)
            .foregroundStyle(Theme.colors(accent).fg3)
            .accessibilityHidden(true)
        }
    }
}
