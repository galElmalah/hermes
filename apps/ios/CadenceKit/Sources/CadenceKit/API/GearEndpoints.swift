import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// Gear routes (apps/web/worker/routes/gear.ts) — the list and an activity's gear links.

extension Endpoints {
    /// `GET /api/gear` → every item (active first, then retired).
    public static func gear() -> Endpoint<[GearSummary]> { .get("/api/gear") }

    /// `GET /api/activities/:id/gear` → the gear the activity used.
    public static func activityGear(activityId: String) -> Endpoint<[GearSummary]> {
        .get("/api/activities/\(Path.segment(activityId))/gear")
    }

    /// `POST /api/activities/:id/gear/:gearId` → the activity's gear afterwards.
    public static func linkGear(activityId: String, gearId: String) -> Endpoint<[GearSummary]> {
        Endpoint(.post, "/api/activities/\(Path.segment(activityId))/gear/\(Path.segment(gearId))")
    }

    /// `DELETE /api/activities/:id/gear/:gearId` → the activity's gear afterwards.
    public static func unlinkGear(activityId: String, gearId: String) -> Endpoint<[GearSummary]> {
        Endpoint(.delete, "/api/activities/\(Path.segment(activityId))/gear/\(Path.segment(gearId))")
    }
}

extension APIClient {
    public func gear() async throws -> [GearSummary] { try await send(Endpoints.gear()) }

    public func activityGear(activityId: String) async throws -> [GearSummary] {
        try await send(Endpoints.activityGear(activityId: activityId))
    }

    /// Ticks an item on (`on: true`) or off for an activity; returns the activity's gear afterwards.
    public func setActivityGear(activityId: String, gearId: String, on: Bool) async throws -> [GearSummary] {
        try await send(on ? Endpoints.linkGear(activityId: activityId, gearId: gearId)
                          : Endpoints.unlinkGear(activityId: activityId, gearId: gearId))
    }
}
