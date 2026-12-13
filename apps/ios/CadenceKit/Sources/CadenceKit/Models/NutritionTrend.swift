import Foundation

// Nutrition summaries (docs/NUTRITION.md §2 "NutritionTrend" / "NutritionSnapshot", routes/nutrition.ts):
// the per-day series behind the Nutrition Trends screen, averages, adherence, the energy balance
// checked against the weight trend, and the small snapshot `GET /api/today` carries as `nutrition`.
// Optional keys are omitted by the server (never null) unless noted.

/// One day of `GET /api/nutrition/trend`.
public struct NutritionTrendDay: Codable, Hashable, Sendable {
    public var date: LocalDate
    /// has at least one entry
    public var logged: Bool
    /// the athlete's "day complete" mark (null = not set)
    public var complete: Bool?
    /// logged, not marked incomplete and before today (or marked complete): used by averages
    public var counted: Bool
    public var entryCount: Int
    public var kcal: Double
    public var proteinG: Double
    public var carbsG: Double
    public var fatG: Double
    public var fiberG: Double
    public var sugarG: Double
    public var sodiumMg: Double
    public var waterMl: Double
    public var exerciseKcal: Double
    public var netKcal: Double
    public var targetKcal: Double?
    /// target + counted exercise
    public var budgetKcal: Double?
    /// eaten − (maintenance + counted exercise), counted days only (negative = deficit)
    public var balanceKcal: Double?
    /// 7-day average of counted days ending here
    public var avg7Kcal: Double?
    public var weightKg: Double?
    public var trendKg: Double?
    /// the first trend value walked forward by each day's balance ÷ 7700
    public var predictedTrendKg: Double?
}

/// Averages over counted days.
public struct NutritionAverages: Codable, Hashable, Sendable {
    /// counted days averaged
    public var loggedDays: Int
    public var kcal: Double
    public var proteinG: Double
    public var carbsG: Double
    public var fatG: Double
    public var fiberG: Double
    public var sodiumMg: Double
    public var waterMl: Double
    public var exerciseKcal: Double
    public var netKcal: Double
    public var balanceKcal: Double?
}

public struct NutritionAdherence: Codable, Hashable, Sendable {
    public var totalDays: Int
    public var loggedDays: Int
    public var countedDays: Int
    public var loggedPct: Double
    /// within ±10 % of the budget
    public var onTargetDays: Int
    public var underBudgetDays: Int
    /// > 110 % of the budget
    public var overBudgetDays: Int
    /// ≥ 90 % of the protein target
    public var proteinHitDays: Int?
    public var onTargetPct: Double?
}

public struct EnergyBalanceSufficiency: Codable, Hashable, Sendable {
    public var countedDays: Int
    public var spanDays: Int
    public var weighIns: Int
    public var minDays: Int
    public var minCountedPct: Double
    public var ok: Bool
}

/// Intake vs the weight trend over the range.
public struct EnergyBalance: Codable, Hashable, Sendable {
    public var kcalPerKg: Double
    public var days: Int
    public var maintenanceKcal: Double?
    public var avgIntakeKcal: Double?
    public var avgBalanceKcal: Double?
    /// avgBalance × days ÷ 7700
    public var expectedChangeKg: Double?
    /// weight-trend change over the range
    public var actualChangeKg: Double?
    public var startTrendKg: Double?
    public var endTrendKg: Double?
    public var weightRatePerWeekKg: Double?
    /// only when `sufficiency.ok`
    public var observedTdeeKcal: Double?
    public var sufficiency: EnergyBalanceSufficiency
    public var notes: [String]
}

/// `GET /api/nutrition/trend?from&to` (default last 28 days, ≤ 366).
public struct NutritionTrend: Codable, Hashable, Sendable {
    public var from: LocalDate
    public var to: LocalDate
    public var today: LocalDate
    public var days: [NutritionTrendDay]
    /// effective on min(to, today)
    public var targets: ResolvedNutritionTargets?
    public var average: NutritionAverages?
    public var last7: NutritionAverages?
    public var adherence: NutritionAdherence
    public var energyBalance: EnergyBalance
}

/// `GET /api/nutrition/snapshot`, and `nutrition` on `GET /api/today`.
public struct NutritionSnapshot: Codable, Hashable, Sendable {
    public var date: LocalDate
    public var entryCount: Int
    public var unreviewedCount: Int
    public var kcal: Double
    public var targetKcal: Double?
    public var budgetKcal: Double?
    /// budget − eaten (negative = over)
    public var remainingKcal: Double?
    public var proteinG: Double
    public var targetProteinG: Double?
    public var carbsG: Double
    public var fatG: Double
    public var exerciseKcal: Double
    public var waterMl: Double
    public var targetWaterMl: Double?
    public var last7: NutritionAverages?
    public var weightTrendKg: Double?
    public var weightRatePerWeekKg: Double?
    public var observedTdeeKcal: Double?
}
