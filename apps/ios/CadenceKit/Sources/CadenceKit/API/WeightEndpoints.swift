import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// Body weight (routes/weight.ts): summary, daily log, goal.

extension Endpoints {
    public static func weight(from: LocalDate? = nil, to: LocalDate? = nil) -> Endpoint<WeightSummary> {
        .get("/api/weight", query: [URLQueryItem(name: "from", value: from), URLQueryItem(name: "to", value: to)])
    }

    /// Logs (or, with nil, removes) the reading for `date`. Never in the future.
    public static func logWeight(date: LocalDate, kg: Double?) -> Endpoint<WeightLogResult> {
        .send(.put, "/api/weight/\(Path.segment(date))", json: WeightLogInput(weightKg: kg))
    }

    public static func setWeightGoal(_ input: WeightGoalInput) -> Endpoint<WeightSummary> { .send(.put, "/api/weight/goal", json: input) }

    public static func clearWeightGoal() -> Endpoint<WeightSummary> { Endpoint(.delete, "/api/weight/goal") }
}

extension APIClient {
    public func weight(from: LocalDate? = nil, to: LocalDate? = nil) async throws -> WeightSummary {
        try await send(Endpoints.weight(from: from, to: to))
    }
    public func logWeight(date: LocalDate, kg: Double?) async throws -> WeightLogResult { try await send(Endpoints.logWeight(date: date, kg: kg)) }
    public func setWeightGoal(_ input: WeightGoalInput) async throws -> WeightSummary { try await send(Endpoints.setWeightGoal(input)) }
    public func clearWeightGoal() async throws -> WeightSummary { try await send(Endpoints.clearWeightGoal()) }
}
