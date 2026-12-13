import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// Nutrition summaries (docs/NUTRITION.md §3 "Summaries"): the trend behind Nutrition Trends and the
// snapshot Today shows. The diary itself lives in NutritionEndpoints.

extension Endpoints {
    /// Default: the last 28 days; at most 366.
    public static func nutritionTrend(from: LocalDate? = nil, to: LocalDate? = nil) -> Endpoint<NutritionTrend> {
        .get("/api/nutrition/trend", query: [.item("from", from), .item("to", to)])
    }

    public static func nutritionSnapshot() -> Endpoint<NutritionSnapshot> { .get("/api/nutrition/snapshot") }
}

extension APIClient {
    public func nutritionTrend(from: LocalDate? = nil, to: LocalDate? = nil) async throws -> NutritionTrend {
        try await send(Endpoints.nutritionTrend(from: from, to: to))
    }

    public func nutritionSnapshot() async throws -> NutritionSnapshot { try await send(Endpoints.nutritionSnapshot()) }
}
