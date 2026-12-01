import Foundation

// Gear: shoes, bikes and other kit (domain.ts `Gear`, `GearSummary`; worker routes/gear.ts).
// Minimal on purpose — shared by the activity header's gear picker and the Settings → Gear page.

public enum GearKind: String, TolerantEnum {
    case shoes, bike, other
    case unknown
}

/// ok · soon (≥ 90 % of retireAtM) · due (distance ≥ retireAtM).
public enum GearWear: String, TolerantEnum {
    case ok, soon, due
    case unknown
}

public struct GearTotals: Codable, Hashable, Sendable {
    /// startDistanceM + the distance of every linked activity, m
    public var distanceM: Double
    public var movingSec: Double
    public var activityCount: Int
    public var lastUsed: LocalDate?
}

/// `GearSummary`: a gear item with its derived totals and wear.
public struct GearSummary: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var kind: GearKind
    public var brand: String?
    public var model: String?
    /// new activities of these sports get this item automatically
    public var defaultSports: [Sport]
    /// distance already on the item before Hermes tracked it, m
    public var startDistanceM: Double
    public var startDate: LocalDate?
    /// total distance (m) at which the item is due for retirement
    public var retireAtM: Double?
    public var retired: Bool
    public var retiredOn: LocalDate?
    public var notes: String?
    public var createdAt: IsoInstant
    public var updatedAt: IsoInstant
    public var totals: GearTotals
    public var wear: GearWear
}
