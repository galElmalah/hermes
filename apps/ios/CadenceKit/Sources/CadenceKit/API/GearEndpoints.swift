import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// Gear (routes/gear.ts), an activity's gear links, and the current thresholds (routes/settings.ts), used by Settings → Gear and
// the Athlete screen.

extension Endpoints {
    // MARK: Gear

    /// Active items first, then retired.
    public static func gear() -> Endpoint<[GearSummary]> { .get("/api/gear") }

    public static func gearItem(id: String) -> Endpoint<GearSummary> { .get("/api/gear/\(Path.segment(id))") }

    public static func createGear(_ input: GearInput) -> Endpoint<GearSummary> { .send(.post, "/api/gear", json: input) }

    /// Giving shoes/a bike a default sport takes it off the previous default of that kind (server-side).
    public static func patchGear(id: String, _ patch: GearPatch) -> Endpoint<GearSummary> {
        .send(.patch, "/api/gear/\(Path.segment(id))", json: patch)
    }

    /// Returns the item and the activities it was on (keep it for undo).
    public static func deleteGear(id: String) -> Endpoint<DeletedGear> { Endpoint(.delete, "/api/gear/\(Path.segment(id))") }

    /// Undo of a delete: re-inserts the item and its activity links.
    public static func restoreGear(_ deleted: DeletedGear) -> Endpoint<GearSummary> { .send(.post, "/api/gear/restore", json: deleted) }

    struct BackfillBody: Encodable { let from: LocalDate? }
    /// Links earlier activities of the item's default sports (that have no gear of that kind) to it.
    public static func backfillGear(id: String, from: LocalDate? = nil) -> Endpoint<GearBackfill> {
        .send(.post, "/api/gear/\(Path.segment(id))/backfill", json: BackfillBody(from: from))
    }

    // MARK: An activity's gear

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

    // MARK: Thresholds

    /// The thresholds effective today, resolved per sport.
    public static func currentThresholds() -> Endpoint<CurrentThresholds> { .get("/api/thresholds/current") }

    /// `POST /api/thresholds` → the saved threshold (201). The server checks the value range per kind.
    public static func createThreshold(_ input: ThresholdInput) -> Endpoint<Threshold> { .send(.post, "/api/thresholds", json: input) }
}

extension APIClient {
    public func gear() async throws -> [GearSummary] { try await send(Endpoints.gear()) }
    public func gearItem(id: String) async throws -> GearSummary { try await send(Endpoints.gearItem(id: id)) }
    public func createGear(_ input: GearInput) async throws -> GearSummary { try await send(Endpoints.createGear(input)) }
    public func patchGear(id: String, _ patch: GearPatch) async throws -> GearSummary { try await send(Endpoints.patchGear(id: id, patch)) }
    public func deleteGear(id: String) async throws -> DeletedGear { try await send(Endpoints.deleteGear(id: id)) }
    public func restoreGear(_ deleted: DeletedGear) async throws -> GearSummary { try await send(Endpoints.restoreGear(deleted)) }
    public func backfillGear(id: String, from: LocalDate? = nil) async throws -> GearBackfill {
        try await send(Endpoints.backfillGear(id: id, from: from))
    }

    public func activityGear(activityId: String) async throws -> [GearSummary] {
        try await send(Endpoints.activityGear(activityId: activityId))
    }

    /// Ticks an item on (`on: true`) or off for an activity; returns the activity's gear afterwards.
    public func setActivityGear(activityId: String, gearId: String, on: Bool) async throws -> [GearSummary] {
        try await send(on ? Endpoints.linkGear(activityId: activityId, gearId: gearId)
                          : Endpoints.unlinkGear(activityId: activityId, gearId: gearId))
    }

    public func currentThresholds() async throws -> CurrentThresholds { try await send(Endpoints.currentThresholds()) }
    public func createThreshold(_ input: ThresholdInput) async throws -> Threshold { try await send(Endpoints.createThreshold(input)) }
}
