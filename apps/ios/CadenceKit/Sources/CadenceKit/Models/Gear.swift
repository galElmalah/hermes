import Foundation

// Gear: shoes, bikes and other kit (routes/gear.ts, domain.ts `Gear*`). Totals are derived on read
// from the activities each item was used for.

public enum GearKind: String, TolerantEnum {
    case shoes, bike, other
    case unknown
}

/// ok · soon (≥ 90 % of retireAtM) · due (distance ≥ retireAtM). Always ok without a limit or once retired.
public enum GearWear: String, TolerantEnum {
    case ok, soon, due
    case unknown
}

/// The stored item (no totals): the shape of `DELETE /api/gear/:id` → `gear` and of the restore body.
public struct Gear: Codable, Hashable, Sendable, Identifiable {
    /// "gear_…"
    public var id: String
    public var name: String
    public var kind: GearKind
    public var brand: String?
    public var model: String?
    /// New activities of these sports get it automatically (shoes/bikes: one active item per sport).
    public var defaultSports: [Sport]
    /// distance already on the item before Hermes tracked it (m)
    public var startDistanceM: Double
    /// first day in use
    public var startDate: LocalDate?
    /// total distance (incl. startDistanceM) at which it is due for retirement (m)
    public var retireAtM: Double?
    public var retired: Bool
    public var retiredOn: LocalDate?
    public var notes: String?
    public var createdAt: IsoInstant
    public var updatedAt: IsoInstant
}

public struct GearTotals: Codable, Hashable, Sendable {
    /// startDistanceM + every linked activity's distance (m)
    public var distanceM: Double
    public var movingSec: Double
    public var activityCount: Int
    public var lastUsed: LocalDate?
}

/// `GET /api/gear` item: a `Gear` plus its totals and wear.
public struct GearSummary: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var kind: GearKind
    public var brand: String?
    public var model: String?
    public var defaultSports: [Sport]
    public var startDistanceM: Double
    public var startDate: LocalDate?
    public var retireAtM: Double?
    public var retired: Bool
    public var retiredOn: LocalDate?
    public var notes: String?
    public var createdAt: IsoInstant
    public var updatedAt: IsoInstant
    public var totals: GearTotals
    public var wear: GearWear
}

extension GearSummary {
    /// The stored item without totals (for the restore body after a delete).
    public var gear: Gear {
        Gear(id: id, name: name, kind: kind, brand: brand, model: model, defaultSports: defaultSports,
             startDistanceM: startDistanceM, startDate: startDate, retireAtM: retireAtM, retired: retired,
             retiredOn: retiredOn, notes: notes, createdAt: createdAt, updatedAt: updatedAt)
    }
}

/// `POST /api/gear` body.
public struct GearInput: Codable, Hashable, Sendable {
    public var name: String
    public var kind: GearKind
    public var brand: String?
    public var model: String?
    public var defaultSports: [Sport]?
    public var startDistanceM: Double?
    public var startDate: LocalDate?
    public var retireAtM: Double?
    public var notes: String?

    public init(name: String, kind: GearKind, brand: String? = nil, model: String? = nil, defaultSports: [Sport]? = nil,
                startDistanceM: Double? = nil, startDate: LocalDate? = nil, retireAtM: Double? = nil, notes: String? = nil) {
        self.name = name; self.kind = kind; self.brand = brand; self.model = model; self.defaultSports = defaultSports
        self.startDistanceM = startDistanceM; self.startDate = startDate; self.retireAtM = retireAtM; self.notes = notes
    }
}

/// `PATCH /api/gear/:id` body. `nil` = unchanged, `.null` = clear. `retired: true` stamps retiredOn
/// (today unless given) on the server.
public struct GearPatch: Codable, Hashable, Sendable {
    public var name: String?
    public var kind: GearKind?
    public var brand: Nullable<String>?
    public var model: Nullable<String>?
    public var defaultSports: [Sport]?
    public var startDistanceM: Double?
    public var startDate: Nullable<LocalDate>?
    public var retireAtM: Nullable<Double>?
    public var retired: Bool?
    public var retiredOn: LocalDate?
    public var notes: Nullable<String>?

    public init(name: String? = nil, kind: GearKind? = nil, brand: Nullable<String>? = nil, model: Nullable<String>? = nil,
                defaultSports: [Sport]? = nil, startDistanceM: Double? = nil, startDate: Nullable<LocalDate>? = nil,
                retireAtM: Nullable<Double>? = nil, retired: Bool? = nil, retiredOn: LocalDate? = nil, notes: Nullable<String>? = nil) {
        self.name = name; self.kind = kind; self.brand = brand; self.model = model; self.defaultSports = defaultSports
        self.startDistanceM = startDistanceM; self.startDate = startDate; self.retireAtM = retireAtM
        self.retired = retired; self.retiredOn = retiredOn; self.notes = notes
    }
}

/// `DELETE /api/gear/:id` response; send it back to `POST /api/gear/restore` to undo.
public struct DeletedGear: Codable, Hashable, Sendable {
    public var gear: Gear
    public var activityIds: [String]
}

/// `POST /api/gear/:id/backfill` response.
public struct GearBackfill: Codable, Hashable, Sendable {
    /// how many earlier activities got the item
    public var linked: Int
    public var gear: GearSummary
}
