import Foundation

// The activity header's gear item ("Pegasus 41 +1") and its picker (web: features/activities/
// GearMeta.tsx): tick items on or off; the activity's own gear first, then the sport's defaults,
// then the kind that goes with the sport, then the rest. Retired items only when already on.

public struct GearOptionRow: Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var kind: GearKind
    public var isOn: Bool
    /// "1,366 km" / "848.6 mi"
    public var distanceText: String
    /// "Due for retirement", "Retired" or nil
    public var note: String?
    public var isDue: Bool
    public var accessibilityText: String
}

public struct GearPickerModel: Hashable, Sendable {
    /// "Pegasus 41 +1" or "Add gear"
    public var label: String
    public var hasGear: Bool
    /// any assigned item is due for retirement
    public var isDue: Bool
    /// SF Symbol of the first item's kind (or the sport's natural kind)
    public var symbol: String
    public var options: [GearOptionRow]
    /// hidden until the athlete has gear (and for sports without distance unless something is on)
    public var isVisible: Bool
    public var accessibilityText: String

    /// The kind that naturally goes with a sport (listed first).
    public static func naturalKind(_ sport: Sport) -> GearKind? {
        switch sport {
        case .run, .walk, .hike: return .shoes
        case .bike: return .bike
        default: return nil
        }
    }

    public static func symbol(_ kind: GearKind) -> String {
        switch kind {
        case .shoes: return "shoeprints.fill"
        case .bike: return "bicycle"
        case .other, .unknown: return "backpack"
        }
    }

    public init(sport: Sport, assigned: [GearSummary], all: [GearSummary], units: UnitSystem) {
        let on = Set(assigned.map(\.id))
        let byId = Dictionary(all.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let current = assigned.map { byId[$0.id] ?? $0 }
        isDue = current.contains { $0.wear == .due }
        hasGear = !current.isEmpty
        let hasActive = all.contains { !$0.retired }
        isVisible = !current.isEmpty || (hasActive && sport.style.hasDistance)
        label = current.first.map { $0.name + (current.count > 1 ? " +\(current.count - 1)" : "") } ?? "Add gear"
        symbol = GearPickerModel.symbol(current.first?.kind ?? GearPickerModel.naturalKind(sport) ?? .other)
        func rank(_ g: GearSummary) -> Int {
            if on.contains(g.id) { return 0 }
            if g.defaultSports.contains(sport) { return 1 }
            if GearPickerModel.naturalKind(sport) == g.kind { return 2 }
            return 3
        }
        let pool = all.filter { !$0.retired || on.contains($0.id) } + current.filter { byId[$0.id] == nil }
        options = pool.sorted { (rank($0), $0.name) < (rank($1), $1.name) }.map { g in
            let note: String? = g.wear == .due ? "Due for retirement" : (g.retired ? "Retired" : nil)
            let dist = Format.distance(g.totals.distanceM, sport: .run, units: units)
            let isOn = on.contains(g.id)
            return GearOptionRow(id: g.id, name: g.name, kind: g.kind, isOn: isOn, distanceText: dist, note: note,
                                 isDue: g.wear == .due,
                                 accessibilityText: [g.name, dist, note, isOn ? "used" : nil].compactMap { $0 }.joined(separator: ", "))
        }
        accessibilityText = current.isEmpty ? "Add gear"
            : "Gear: " + current.map(\.name).joined(separator: ", ") + (isDue ? " (due for retirement)" : "")
    }
}
