import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// Nutrition (routes/nutrition.ts, docs/NUTRITION.md §3): diary, entries, foods, saved meals,
// targets, water. Trend/snapshot endpoints live with their models (NutritionTrend).

// MARK: - Request bodies

/// Typed-in nutrients for a quick add (kcal is derived 4/4/9/7 server-side when missing).
public struct QuickItemInput: Codable, Hashable, Sendable {
    public var name: String?
    public var nutrients: Nutrients
    public init(name: String? = nil, nutrients: Nutrients) { self.name = name; self.nutrients = nutrients }
}

/// A food by id (+ quantity/unit) or a quick item — exactly one of `foodId` / `quick`.
public struct FoodItemInput: Codable, Hashable, Sendable {
    public var foodId: String?
    public var quantity: Double?
    public var unit: String?
    public var quick: QuickItemInput?

    public init(foodId: String, quantity: Double? = nil, unit: String? = nil) {
        self.foodId = foodId; self.quantity = quantity; self.unit = unit
    }
    public init(quick: QuickItemInput, quantity: Double? = nil) { self.quick = quick; self.quantity = quantity }
}

/// `POST nutrition/entries` item. `source` is only a hint ("manual" | "barcode").
public struct FoodEntryInput: Codable, Hashable, Sendable {
    public var foodId: String?
    public var quantity: Double?
    public var unit: String?
    public var quick: QuickItemInput?
    public var date: LocalDate
    public var meal: MealSlot
    public var time: String?
    public var note: String?
    public var source: String?

    public init(item: FoodItemInput, date: LocalDate, meal: MealSlot, time: String? = nil, note: String? = nil, barcode: Bool = false) {
        self.foodId = item.foodId; self.quantity = item.quantity; self.unit = item.unit; self.quick = item.quick
        self.date = date; self.meal = meal; self.time = time; self.note = note
        self.source = barcode ? "barcode" : nil
    }
}

/// `PATCH nutrition/entries/:id`. Leave a property nil to keep it. Any app edit marks the entry reviewed.
public struct FoodEntryPatch: Codable, Hashable, Sendable {
    public var date: LocalDate?
    public var meal: MealSlot?
    public var time: Nullable<String>?
    public var note: Nullable<String>?
    public var quantity: Double?
    public var unit: String?
    public var name: String?
    public var nutrients: Nutrients?
    public var estimated: Bool?
    public var description: Nullable<String>?
    public var reviewed: Bool?

    public init(date: LocalDate? = nil, meal: MealSlot? = nil, quantity: Double? = nil, unit: String? = nil,
                name: String? = nil, nutrients: Nutrients? = nil, note: Nullable<String>? = nil, reviewed: Bool? = nil) {
        self.date = date; self.meal = meal; self.quantity = quantity; self.unit = unit
        self.name = name; self.nutrients = nutrients; self.note = note; self.reviewed = reviewed
    }

    public var isEmpty: Bool { self == FoodEntryPatch() }
}

/// Where a bulk action applies: listed entries, or a whole day / meal.
public enum EntrySelection: Hashable, Sendable {
    case ids([String])
    case day(LocalDate, meal: MealSlot? = nil)
}

/// Destination of a move / copy (move may keep the date or the meal).
public struct EntryDestination: Codable, Hashable, Sendable {
    public var date: LocalDate?
    public var meal: MealSlot?
    public init(date: LocalDate? = nil, meal: MealSlot? = nil) { self.date = date; self.meal = meal }
}

struct SelectionFrom: Codable, Hashable, Sendable {
    var date: LocalDate
    var meal: MealSlot?
}

/// Body for the Selection-based routes (`entries/delete|move|copy`, `meals/from-entries`).
struct SelectionBody: Encodable {
    var ids: [String]?
    var from: SelectionFrom?
    var to: EntryDestination?
    var name: String?
    var note: String?
    var defaultMeal: MealSlot?
    var yields: Double?

    init(_ s: EntrySelection, to: EntryDestination? = nil) {
        switch s {
        case .ids(let ids): self.ids = ids
        case .day(let d, let meal): self.from = SelectionFrom(date: d, meal: meal)
        }
        self.to = to
    }
}

public struct ReviewInput: Codable, Hashable, Sendable {
    public var ids: [String]?
    public var date: LocalDate?
    public var reviewed: Bool
    public init(ids: [String]? = nil, date: LocalDate? = nil, reviewed: Bool = true) {
        self.ids = ids; self.date = date; self.reviewed = reviewed
    }
}

public enum CustomFoodBasis: String, Codable, Hashable, Sendable {
    case perServing, per100g
}

public struct CustomServingInput: Codable, Hashable, Sendable {
    public var label: String?
    public var grams: Double?
    public init(label: String? = nil, grams: Double? = nil) { self.label = label; self.grams = grams }
}

/// `POST nutrition/foods` / `PATCH nutrition/foods/:id`.
public struct CustomFoodInput: Codable, Hashable, Sendable {
    public var name: String
    public var brand: String?
    public var barcode: String?
    public var basis: CustomFoodBasis?
    public var nutrients: Nutrients
    public var serving: CustomServingInput?
    public var servings: [FoodServing]?
    public var densityGPerMl: Double?

    public init(name: String, brand: String? = nil, barcode: String? = nil, basis: CustomFoodBasis? = nil,
                nutrients: Nutrients, serving: CustomServingInput? = nil, servings: [FoodServing]? = nil) {
        self.name = name; self.brand = brand; self.barcode = barcode; self.basis = basis
        self.nutrients = nutrients; self.serving = serving; self.servings = servings
    }
}

public struct SavedMealInput: Codable, Hashable, Sendable {
    public var name: String
    public var note: String?
    public var defaultMeal: MealSlot?
    public var yields: Double?
    public var items: [FoodItemInput]
    public init(name: String, note: String? = nil, defaultMeal: MealSlot? = nil, yields: Double? = nil, items: [FoodItemInput]) {
        self.name = name; self.note = note; self.defaultMeal = defaultMeal; self.yields = yields; self.items = items
    }
}

public struct SavedMealPatch: Codable, Hashable, Sendable {
    public var name: String?
    public var note: Nullable<String>?
    public var defaultMeal: Nullable<MealSlot>?
    public var yields: Double?
    public var items: [FoodItemInput]?
    public init(name: String? = nil, note: Nullable<String>? = nil, defaultMeal: Nullable<MealSlot>? = nil,
                yields: Double? = nil, items: [FoodItemInput]? = nil) {
        self.name = name; self.note = note; self.defaultMeal = defaultMeal; self.yields = yields; self.items = items
    }
}

public struct LogMealInput: Codable, Hashable, Sendable {
    public var date: LocalDate
    public var meal: MealSlot?
    public var time: String?
    public var portions: Double?
    public var asSingleEntry: Bool?
    public var note: String?
    public init(date: LocalDate, meal: MealSlot? = nil, portions: Double? = nil, asSingleEntry: Bool? = nil) {
        self.date = date; self.meal = meal; self.portions = portions; self.asSingleEntry = asSingleEntry
    }
}

struct WaterInput: Encodable { var date: LocalDate; var ml: Double?; var glasses: Double?; var time: String? }
struct WaterTotalInput: Encodable { var totalMl: Double }
struct CompleteInput: Encodable { var complete: Nullable<Bool> }
struct EntriesBody<T: Encodable>: Encodable { var entries: [T] }

/// Which databases a search covers.
public enum FoodSearchScope: String, Sendable {
    case all, local, usda, off
}

// MARK: - Endpoints

extension Endpoints {
    // Diary
    public static func nutritionDay(_ date: LocalDate) -> Endpoint<NutritionDay> {
        .get("/api/nutrition/day/\(Path.segment(date))")
    }

    public static func nutritionDiary(from: LocalDate, to: LocalDate) -> Endpoint<NutritionDiary> {
        .get("/api/nutrition/diary", query: [.item("from", from), .item("to", to)])
    }

    /// true / false, or nil to unset.
    public static func setDayComplete(_ date: LocalDate, _ complete: Bool?) -> Endpoint<NutritionDay> {
        .send(.put, "/api/nutrition/day/\(Path.segment(date))/complete", json: CompleteInput(complete: Nullable(complete)))
    }

    // Entries
    public static func addEntries(_ entries: [FoodEntryInput]) -> Endpoint<FoodEntriesResponse> {
        .send(.post, "/api/nutrition/entries", json: EntriesBody(entries: entries))
    }

    public static func patchEntry(id: String, _ patch: FoodEntryPatch) -> Endpoint<FoodEntry> {
        .send(.patch, "/api/nutrition/entries/\(Path.segment(id))", json: patch)
    }

    public static func deleteEntry(id: String) -> Endpoint<DeletedFoodEntries> {
        Endpoint(.delete, "/api/nutrition/entries/\(Path.segment(id))")
    }

    public static func deleteEntries(_ selection: EntrySelection) -> Endpoint<DeletedFoodEntries> {
        .send(.post, "/api/nutrition/entries/delete", json: SelectionBody(selection))
    }

    /// Undo of a delete: re-inserts the entries verbatim.
    public static func restoreEntries(_ entries: [FoodEntry]) -> Endpoint<FoodEntriesResponse> {
        .send(.post, "/api/nutrition/entries/restore", json: EntriesBody(entries: entries))
    }

    public static func moveEntries(_ selection: EntrySelection, to: EntryDestination) -> Endpoint<MovedFoodEntries> {
        .send(.post, "/api/nutrition/entries/move", json: SelectionBody(selection, to: to))
    }

    /// Copies get new ids (Undo = delete them); `to.date` is required by the server.
    public static func copyEntries(_ selection: EntrySelection, to: EntryDestination) -> Endpoint<FoodEntriesResponse> {
        .send(.post, "/api/nutrition/entries/copy", json: SelectionBody(selection, to: to))
    }

    public static func reviewEntries(_ input: ReviewInput) -> Endpoint<ReviewResult> {
        .send(.post, "/api/nutrition/entries/review", json: input)
    }

    // Foods
    public static func searchFoods(_ q: String, scope: FoodSearchScope = .all, page: Int = 1, limit: Int = 20) -> Endpoint<FoodSearchResponse> {
        .get("/api/nutrition/foods/search", query: [.item("q", q), .item("source", scope == .all ? nil : scope.rawValue),
                                                     .item("page", page == 1 ? nil : page), .item("limit", limit)], cache: false)
    }

    public static func recentFoods(limit: Int? = nil) -> Endpoint<RecentFoods> {
        .get("/api/nutrition/foods/recent", query: [.item("limit", limit)])
    }

    public static func barcode(_ code: String) -> Endpoint<Food> {
        .get("/api/nutrition/foods/barcode/\(Path.segment(code))", cache: false)
    }

    public static func customFoods(query: String? = nil) -> Endpoint<CustomFoods> {
        .get("/api/nutrition/foods", query: [.item("q", query)])
    }

    public static func food(id: String, refresh: Bool = false) -> Endpoint<Food> {
        .get("/api/nutrition/foods/\(Path.segment(id))", query: refresh ? [.item("refresh", "1")] : [])
    }

    public static func createFood(_ input: CustomFoodInput) -> Endpoint<Food> {
        .send(.post, "/api/nutrition/foods", json: input)
    }

    public static func patchFood(id: String, _ input: CustomFoodInput) -> Endpoint<Food> {
        .send(.patch, "/api/nutrition/foods/\(Path.segment(id))", json: input)
    }

    public static func deleteFood(id: String) -> Endpoint<DeletedFood> {
        Endpoint(.delete, "/api/nutrition/foods/\(Path.segment(id))")
    }

    // Saved meals
    public static func savedMeals() -> Endpoint<SavedMeals> { .get("/api/nutrition/meals") }

    public static func savedMeal(id: String) -> Endpoint<SavedMeal> { .get("/api/nutrition/meals/\(Path.segment(id))") }

    public static func createSavedMeal(_ input: SavedMealInput) -> Endpoint<SavedMeal> {
        .send(.post, "/api/nutrition/meals", json: input)
    }

    public static func savedMealFromEntries(_ selection: EntrySelection, name: String, defaultMeal: MealSlot? = nil,
                                            yields: Double? = nil) -> Endpoint<SavedMeal> {
        var body = SelectionBody(selection)
        body.name = name
        body.defaultMeal = defaultMeal
        body.yields = yields
        return .send(.post, "/api/nutrition/meals/from-entries", json: body)
    }

    public static func patchSavedMeal(id: String, _ patch: SavedMealPatch) -> Endpoint<SavedMeal> {
        .send(.patch, "/api/nutrition/meals/\(Path.segment(id))", json: patch)
    }

    public static func deleteSavedMeal(id: String) -> Endpoint<DeletedSavedMeal> {
        Endpoint(.delete, "/api/nutrition/meals/\(Path.segment(id))")
    }

    public static func logSavedMeal(id: String, _ input: LogMealInput) -> Endpoint<FoodEntriesResponse> {
        .send(.post, "/api/nutrition/meals/\(Path.segment(id))/log", json: input)
    }

    // Targets
    public static func nutritionTargets(date: LocalDate? = nil) -> Endpoint<NutritionTargets> {
        .get("/api/nutrition/targets", query: [.item("date", date)])
    }

    /// Replaces the set effective at `input.effectiveFrom` (default today).
    public static func putNutritionTargets(_ input: NutritionTargetsInput) -> Endpoint<NutritionTargets> {
        .send(.put, "/api/nutrition/targets", json: input)
    }

    public static func deleteNutritionTargets(effectiveFrom: LocalDate? = nil) -> Endpoint<NutritionTargets> {
        Endpoint(.delete, "/api/nutrition/targets", query: effectiveFrom.map { [.item("effectiveFrom", $0)] } ?? [])
    }

    // Water
    public static func water(_ date: LocalDate) -> Endpoint<WaterDay> { .get("/api/nutrition/water/\(Path.segment(date))") }

    public static func logWater(date: LocalDate, ml: Double) -> Endpoint<WaterLogResult> {
        .send(.post, "/api/nutrition/water", json: WaterInput(date: date, ml: ml, glasses: nil, time: nil))
    }

    public static func logWater(date: LocalDate, glasses: Double) -> Endpoint<WaterLogResult> {
        .send(.post, "/api/nutrition/water", json: WaterInput(date: date, ml: nil, glasses: glasses, time: nil))
    }

    /// Replaces the day's logs with one total (0 clears).
    public static func setWater(_ date: LocalDate, totalMl: Double) -> Endpoint<WaterDay> {
        .send(.put, "/api/nutrition/water/\(Path.segment(date))", json: WaterTotalInput(totalMl: totalMl))
    }

    public static func deleteWaterLog(id: String) -> Endpoint<DeletedWaterLog> {
        Endpoint(.delete, "/api/nutrition/water/\(Path.segment(id))")
    }
}

// MARK: - Client

extension APIClient {
    public func nutritionDay(_ date: LocalDate) async throws -> NutritionDay { try await send(Endpoints.nutritionDay(date)) }
    public func nutritionDiary(from: LocalDate, to: LocalDate) async throws -> NutritionDiary {
        try await send(Endpoints.nutritionDiary(from: from, to: to))
    }
    public func setDayComplete(_ date: LocalDate, _ complete: Bool?) async throws -> NutritionDay {
        try await send(Endpoints.setDayComplete(date, complete))
    }

    public func addEntries(_ entries: [FoodEntryInput]) async throws -> [FoodEntry] { try await send(Endpoints.addEntries(entries)).entries }
    public func patchEntry(id: String, _ patch: FoodEntryPatch) async throws -> FoodEntry { try await send(Endpoints.patchEntry(id: id, patch)) }
    public func deleteEntry(id: String) async throws -> [FoodEntry] { try await send(Endpoints.deleteEntry(id: id)).deleted }
    public func deleteEntries(_ selection: EntrySelection) async throws -> [FoodEntry] { try await send(Endpoints.deleteEntries(selection)).deleted }
    @discardableResult
    public func restoreEntries(_ entries: [FoodEntry]) async throws -> [FoodEntry] { try await send(Endpoints.restoreEntries(entries)).entries }
    public func moveEntries(_ selection: EntrySelection, to: EntryDestination) async throws -> MovedFoodEntries {
        try await send(Endpoints.moveEntries(selection, to: to))
    }
    public func copyEntries(_ selection: EntrySelection, to: EntryDestination) async throws -> [FoodEntry] {
        try await send(Endpoints.copyEntries(selection, to: to)).entries
    }
    @discardableResult
    public func reviewEntries(_ input: ReviewInput) async throws -> ReviewResult { try await send(Endpoints.reviewEntries(input)) }

    public func searchFoods(_ q: String, scope: FoodSearchScope = .all, page: Int = 1, limit: Int = 20) async throws -> FoodSearchResponse {
        try await send(Endpoints.searchFoods(q, scope: scope, page: page, limit: limit))
    }
    public func recentFoods(limit: Int? = nil) async throws -> RecentFoods { try await send(Endpoints.recentFoods(limit: limit)) }
    public func barcode(_ code: String) async throws -> Food { try await send(Endpoints.barcode(code)) }
    public func customFoods(query: String? = nil) async throws -> [Food] { try await send(Endpoints.customFoods(query: query)).foods }
    public func food(id: String, refresh: Bool = false) async throws -> Food { try await send(Endpoints.food(id: id, refresh: refresh)) }
    public func createFood(_ input: CustomFoodInput) async throws -> Food { try await send(Endpoints.createFood(input)) }
    public func patchFood(id: String, _ input: CustomFoodInput) async throws -> Food { try await send(Endpoints.patchFood(id: id, input)) }
    public func deleteFood(id: String) async throws -> Food { try await send(Endpoints.deleteFood(id: id)).deleted }

    public func savedMeals() async throws -> [SavedMeal] { try await send(Endpoints.savedMeals()).meals }
    public func savedMeal(id: String) async throws -> SavedMeal { try await send(Endpoints.savedMeal(id: id)) }
    public func createSavedMeal(_ input: SavedMealInput) async throws -> SavedMeal { try await send(Endpoints.createSavedMeal(input)) }
    public func savedMealFromEntries(_ selection: EntrySelection, name: String, defaultMeal: MealSlot? = nil, yields: Double? = nil) async throws -> SavedMeal {
        try await send(Endpoints.savedMealFromEntries(selection, name: name, defaultMeal: defaultMeal, yields: yields))
    }
    public func patchSavedMeal(id: String, _ patch: SavedMealPatch) async throws -> SavedMeal { try await send(Endpoints.patchSavedMeal(id: id, patch)) }
    public func deleteSavedMeal(id: String) async throws -> SavedMeal { try await send(Endpoints.deleteSavedMeal(id: id)).deleted }
    public func logSavedMeal(id: String, _ input: LogMealInput) async throws -> [FoodEntry] {
        try await send(Endpoints.logSavedMeal(id: id, input)).entries
    }

    public func nutritionTargets(date: LocalDate? = nil) async throws -> NutritionTargets { try await send(Endpoints.nutritionTargets(date: date)) }
    public func putNutritionTargets(_ input: NutritionTargetsInput) async throws -> NutritionTargets {
        try await send(Endpoints.putNutritionTargets(input))
    }
    public func deleteNutritionTargets(effectiveFrom: LocalDate? = nil) async throws -> NutritionTargets {
        try await send(Endpoints.deleteNutritionTargets(effectiveFrom: effectiveFrom))
    }

    public func water(_ date: LocalDate) async throws -> WaterDay { try await send(Endpoints.water(date)) }
    public func logWater(date: LocalDate, ml: Double) async throws -> WaterLogResult { try await send(Endpoints.logWater(date: date, ml: ml)) }
    public func setWater(_ date: LocalDate, totalMl: Double) async throws -> WaterDay { try await send(Endpoints.setWater(date, totalMl: totalMl)) }
    public func deleteWaterLog(id: String) async throws -> DeletedWaterLog { try await send(Endpoints.deleteWaterLog(id: id)) }
}
