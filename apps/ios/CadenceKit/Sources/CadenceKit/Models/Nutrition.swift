import Foundation

// Nutrition diary (docs/NUTRITION.md, packages/core/src/domain.ts "nutrition", routes/nutrition.ts):
// foods (USDA / Open Food Facts / custom), diary entries per day and meal, saved meals, water,
// dated targets and the day summary. Units are in the key: kcal, …G grams, …Mg milligrams,
// …Ug micrograms, …Ml millilitres. Optional fields are omitted by the server (never null) unless
// noted. Trend and snapshot models live in NutritionTrend.swift.

// MARK: - Enums

/// The four fixed meals, in diary order.
public enum MealSlot: String, TolerantEnum {
    case breakfast, lunch, dinner, snacks
    case unknown
}

/// usda = USDA FoodData Central, off = Open Food Facts, custom = entered by hand.
public enum FoodSource: String, TolerantEnum {
    case usda, off, custom
    case unknown
}

public enum FoodSourceDetail: String, TolerantEnum {
    case usdaFoundation = "usda_foundation"
    case usdaSr = "usda_sr"
    case usdaSurvey = "usda_survey"
    case usdaBranded = "usda_branded"
    case off, custom
    case unknown
}

/// food = scaled from a Food; quick = nutrients typed in.
public enum FoodItemKind: String, TolerantEnum {
    case food, quick
    case unknown
}

/// How an entry got into the diary. `agent` entries start unreviewed.
public enum EntrySource: String, TolerantEnum {
    case manual, agent, barcode
    case quickAdd = "quick_add"
    case copy, meal
    case unknown
}

/// Share of the day's activity kcal added to the kcal budget.
public enum ExerciseAdjust: String, TolerantEnum {
    case full, half, none
    case unknown
}

public enum TargetsMode: String, TolerantEnum {
    case manual, tdee
    case unknown
}

public enum TdeeSource: String, TolerantEnum {
    case formula, observed, manual
    case unknown
}

public enum MaintenanceMethod: String, TolerantEnum {
    case tdeeOverride = "tdee_override"
    case mifflinStJeor = "mifflin_st_jeor"
    case observed
    case unknown
}

// MARK: - Nutrients

/// Every tracked nutrient; nil = unknown (different from 0).
public struct Nutrients: Codable, Hashable, Sendable {
    public var kcal: Double?
    public var proteinG: Double?
    public var carbsG: Double?
    public var fatG: Double?
    public var fiberG: Double?
    public var sugarG: Double?
    public var saturatedFatG: Double?
    public var transFatG: Double?
    public var monoFatG: Double?
    public var polyFatG: Double?
    public var cholesterolMg: Double?
    public var sodiumMg: Double?
    public var potassiumMg: Double?
    public var calciumMg: Double?
    public var ironMg: Double?
    public var magnesiumMg: Double?
    public var zincMg: Double?
    public var vitaminAUg: Double?
    public var vitaminCMg: Double?
    public var vitaminDUg: Double?
    public var vitaminEMg: Double?
    public var vitaminKUg: Double?
    public var vitaminB6Mg: Double?
    public var vitaminB12Ug: Double?
    public var folateUg: Double?
    public var caffeineMg: Double?
    public var alcoholG: Double?

    public init(kcal: Double? = nil, proteinG: Double? = nil, carbsG: Double? = nil, fatG: Double? = nil) {
        self.kcal = kcal; self.proteinG = proteinG; self.carbsG = carbsG; self.fatG = fatG
    }
}

// MARK: - Foods

/// A named portion, e.g. { label: "1 large", grams: 50 }.
public struct FoodServing: Codable, Hashable, Sendable {
    public var label: String
    public var grams: Double

    public init(label: String, grams: Double) { self.label = label; self.grams = grams }
}

/// The portion a food was last logged with.
public struct FoodLastUsed: Codable, Hashable, Sendable {
    public var quantity: Double
    public var unit: String
    public var meal: String
    public var date: LocalDate
}

/// A food. Nutrients per 100 g (≈ 100 ml); `servings[0]` is the default portion. `servingOnly`:
/// a custom food without a known weight (`per100g` = one serving, servings = [{label, 100}]).
public struct Food: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var source: FoodSource
    public var sourceDetail: FoodSourceDetail
    public var verified: Bool
    public var sourceId: String?
    public var name: String
    public var brand: String?
    public var barcode: String?
    public var dataType: String?
    public var per100g: Nutrients
    public var servings: [FoodServing]
    public var servingOnly: Bool?
    public var densityGPerMl: Double?
    public var lastUsed: FoodLastUsed?
    public var createdAt: IsoInstant?
    public var updatedAt: IsoInstant?

    public init(id: String, source: FoodSource, sourceDetail: FoodSourceDetail, verified: Bool, name: String,
                brand: String? = nil, per100g: Nutrients, servings: [FoodServing], servingOnly: Bool? = nil,
                densityGPerMl: Double? = nil, lastUsed: FoodLastUsed? = nil) {
        self.id = id; self.source = source; self.sourceDetail = sourceDetail; self.verified = verified
        self.name = name; self.brand = brand; self.per100g = per100g; self.servings = servings
        self.servingOnly = servingOnly; self.densityGPerMl = densityGPerMl; self.lastUsed = lastUsed
    }
}

/// What an entry keeps of its food, so editing/deleting the food never changes history.
public struct FoodSnapshot: Codable, Hashable, Sendable {
    public var source: FoodSource
    public var sourceDetail: FoodSourceDetail
    public var sourceId: String?
    public var barcode: String?
    public var dataType: String?
    public var per100g: Nutrients
    public var servings: [FoodServing]
    public var servingOnly: Bool?
    public var densityGPerMl: Double?
}

/// An item as eaten (saved-meal items; the base of `FoodEntry`). `nutrients` = totals for this quantity.
public struct FoodItem: Codable, Hashable, Sendable {
    public var kind: FoodItemKind
    public var foodId: String?
    public var name: String
    public var brand: String?
    public var quantity: Double
    public var unit: String
    public var grams: Double?
    public var nutrients: Nutrients
    public var food: FoodSnapshot?
}

/// One diary entry. `reviewedAt` is always present: null = not reviewed (agent entries).
public struct FoodEntry: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var kind: FoodItemKind
    public var foodId: String?
    public var name: String
    public var brand: String?
    public var quantity: Double
    public var unit: String
    public var grams: Double?
    public var nutrients: Nutrients
    public var food: FoodSnapshot?
    public var date: LocalDate
    public var meal: MealSlot
    public var time: String?
    public var note: String?
    public var source: EntrySource
    public var sourceName: String?
    public var estimated: Bool
    public var description: String?
    public var reviewedAt: IsoInstant?
    public var savedMealId: String?
    public var createdAt: IsoInstant
    public var updatedAt: IsoInstant
}

/// A saved meal / recipe. `yields` = portions the list makes.
public struct SavedMeal: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var note: String?
    public var defaultMeal: MealSlot?
    public var yields: Double
    public var items: [FoodItem]
    public var totals: Nutrients
    public var perPortion: Nutrients
    public var createdAt: IsoInstant
    public var updatedAt: IsoInstant
}

// MARK: - Water

public struct WaterLog: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var date: LocalDate
    public var time: String?
    public var ml: Double
    public var createdAt: IsoInstant
}

/// `NutritionDay.water`.
public struct NutritionWater: Codable, Hashable, Sendable {
    public var totalMl: Double
    public var targetMl: Double?
    public var glassMl: Double
    public var logs: [WaterLog]
}

/// `GET/PUT nutrition/water/:date`.
public struct WaterDay: Codable, Hashable, Sendable {
    public var date: LocalDate
    public var totalMl: Double
    public var targetMl: Double?
    public var glassMl: Double
    public var logs: [WaterLog]
}

public struct WaterLogResult: Codable, Hashable, Sendable {
    public var log: WaterLog
    public var day: WaterDay
}

public struct DeletedWaterLog: Codable, Hashable, Sendable {
    public var deleted: WaterLog
    public var day: WaterDay
}

// MARK: - Targets

/// Per-nutrient override. Encodes `null` (`.null`) to drop a default.
public struct NutrientGoal: Codable, Hashable, Sendable {
    public var target: Nullable<Double>?
    public var max: Nullable<Double>?

    public init(target: Nullable<Double>? = nil, max: Nullable<Double>? = nil) { self.target = target; self.max = max }
}

public struct MacroPct: Codable, Hashable, Sendable {
    public var proteinPct: Double
    public var carbsPct: Double
    public var fatPct: Double

    public init(proteinPct: Double, carbsPct: Double, fatPct: Double) {
        self.proteinPct = proteinPct; self.carbsPct = carbsPct; self.fatPct = fatPct
    }
}

/// What the athlete set (all optional except `mode`). Also the body of `PUT nutrition/targets`
/// (plus `effectiveFrom`).
public struct NutritionTargetsInput: Codable, Hashable, Sendable {
    public var mode: TargetsMode
    public var kcal: Double?
    public var tdeeSource: TdeeSource?
    public var tdeeKcal: Double?
    public var deficitKcal: Double?
    public var ratePerWeekKg: Double?
    public var heightCm: Double?
    public var activityFactor: Double?
    public var proteinG: Double?
    public var proteinPerKg: Double?
    public var carbsG: Double?
    public var fatG: Double?
    public var macroPct: MacroPct?
    public var fiberG: Double?
    public var sugarG: Double?
    public var saturatedFatG: Double?
    public var sodiumMg: Double?
    public var waterMl: Double?
    public var glassMl: Double?
    public var exerciseAdjust: ExerciseAdjust?
    public var micros: [String: NutrientGoal]?
    public var effectiveFrom: LocalDate?

    public init(mode: TargetsMode) { self.mode = mode }
}

/// Aim-for / stay-under for one nutrient (defaults merged with overrides).
public struct ResolvedMicro: Codable, Hashable, Sendable {
    public var target: Double?
    public var max: Double?
    public var custom: Bool
}

public struct NutritionMaintenance: Codable, Hashable, Sendable {
    public var method: MaintenanceMethod
    public var tdeeKcal: Double
    public var bmrKcal: Double?
    public var weightKg: Double?
    public var heightCm: Double?
    public var ageYears: Double?
    public var activityFactor: Double?
}

/// Targets turned into numbers for a day.
public struct ResolvedNutritionTargets: Codable, Hashable, Sendable {
    public var kcal: Double?
    public var proteinG: Double?
    public var carbsG: Double?
    public var fatG: Double?
    public var fiberG: Double?
    public var sugarG: Double?
    public var saturatedFatG: Double?
    public var sodiumMg: Double?
    public var waterMl: Double?
    public var exerciseAdjust: ExerciseAdjust
    public var glassMl: Double
    public var micros: [String: ResolvedMicro]
    public var maintenance: NutritionMaintenance?
    public var deficitKcal: Double?
    public var expectedRatePerWeekKg: Double?
    public var warnings: [String]
}

public struct NutritionTargetsHistoryItem: Codable, Hashable, Sendable {
    public var effectiveFrom: LocalDate
    public var input: NutritionTargetsInput
}

/// `GET/PUT/PATCH/DELETE nutrition/targets`.
public struct NutritionTargets: Codable, Hashable, Sendable {
    public var date: LocalDate
    public var effectiveFrom: LocalDate?
    public var input: NutritionTargetsInput?
    public var resolved: ResolvedNutritionTargets?
    public var history: [NutritionTargetsHistoryItem]
}

/// Target − eaten (budget for kcal); negative = over. Only targeted keys.
public struct TargetValues: Codable, Hashable, Sendable {
    public var kcal: Double?
    public var proteinG: Double?
    public var carbsG: Double?
    public var fatG: Double?
    public var fiberG: Double?
    public var sugarG: Double?
    public var saturatedFatG: Double?
    public var sodiumMg: Double?
    public var waterMl: Double?
}

// MARK: - Day

public struct MacroSplit: Codable, Hashable, Sendable {
    public var proteinPct: Double
    public var carbsPct: Double
    public var fatPct: Double
    public var alcoholPct: Double
}

public struct MealDay: Codable, Hashable, Sendable {
    public var meal: MealSlot
    public var entries: [FoodEntry]
    public var totals: Nutrients
}

public struct ExerciseActivity: Codable, Hashable, Sendable {
    public var id: String
    public var title: String
    public var sport: Sport
    public var kcal: Double
}

public struct DayExercise: Codable, Hashable, Sendable {
    public var kcal: Double
    public var countedKcal: Double
    public var activities: [ExerciseActivity]
}

/// `GET nutrition/day/:date`: one diary day with everything the day view needs.
public struct NutritionDay: Codable, Hashable, Sendable {
    public var date: LocalDate
    public var meals: [MealDay]
    public var totals: Nutrients
    public var entryCount: Int
    public var unreviewedCount: Int
    public var microsCoveragePct: Double
    public var macroSplit: MacroSplit?
    public var targets: ResolvedNutritionTargets?
    public var exercise: DayExercise
    public var budgetKcal: Double?
    public var remaining: TargetValues
    public var netKcal: Double
    public var water: NutritionWater
    public var complete: Bool?
}

/// `GET nutrition/diary?from&to` (≤ 31 days).
public struct NutritionDiary: Codable, Hashable, Sendable {
    public var from: LocalDate
    public var to: LocalDate
    public var days: [NutritionDay]
}

// MARK: - Responses

/// `POST entries` / `entries/restore` / `entries/copy` / `meals/:id/log`.
public struct FoodEntriesResponse: Codable, Hashable, Sendable {
    public var entries: [FoodEntry]
}

/// `DELETE entries/:id`, `POST entries/delete`: what was removed (send back to restore for Undo).
public struct DeletedFoodEntries: Codable, Hashable, Sendable {
    public var deleted: [FoodEntry]
}

public struct EntryPosition: Codable, Hashable, Sendable {
    public var id: String
    public var date: LocalDate
    public var meal: MealSlot
}

/// `POST entries/move`: the moved entries and where they were (Undo moves them back).
public struct MovedFoodEntries: Codable, Hashable, Sendable {
    public var entries: [FoodEntry]
    public var previous: [EntryPosition]
}

public struct ReviewResult: Codable, Hashable, Sendable {
    public var changed: Int
    public var reviewed: Bool
}

public struct FoodSearchSourceStatus: Codable, Hashable, Sendable {
    public var source: String
    public var ok: Bool
    public var count: Int
    public var error: String?
}

/// `GET nutrition/foods/search`.
public struct FoodSearchResponse: Codable, Hashable, Sendable {
    public var query: String
    public var page: Int
    public var hasMore: Bool
    public var results: [Food]
    public var sources: [FoodSearchSourceStatus]
}

/// `GET nutrition/foods/recent`.
public struct RecentFoods: Codable, Hashable, Sendable {
    public var recent: [Food]
    public var frequent: [Food]
}

/// `GET nutrition/foods` (custom foods).
public struct CustomFoods: Codable, Hashable, Sendable {
    public var foods: [Food]

    public init(foods: [Food]) { self.foods = foods }
}

public struct DeletedFood: Codable, Hashable, Sendable {
    public var deleted: Food
}

/// `GET nutrition/meals`.
public struct SavedMeals: Codable, Hashable, Sendable {
    public var meals: [SavedMeal]

    public init(meals: [SavedMeal]) { self.meals = meals }
}

public struct DeletedSavedMeal: Codable, Hashable, Sendable {
    public var deleted: SavedMeal
}
