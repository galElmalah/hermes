import Foundation

// Settings → Gear (web features/settings/gear.tsx) and the Athlete screen's "gear in use" (web
// AthletePage GearInUse): rows, the editor draft and the one-tap switch of the current shoes / bike.

extension GearKind {
    public var label: String {
        switch self {
        case .shoes: return "Shoes"
        case .bike: return "Bike"
        case .other: return "Other"
        case .unknown: return "Gear"
        }
    }

    /// SF Symbol
    public var symbolName: String {
        switch self {
        case .shoes: return "shoe"
        case .bike: return "bicycle"
        case .other: return "wrench.and.screwdriver"
        case .unknown: return "shippingbox"
        }
    }

    /// Shoes and bikes are worn one at a time: one default per sport.
    public var isExclusive: Bool { self == .shoes || self == .bike }

    /// The sports a new item of this kind starts with.
    public var suggestedSports: [Sport] {
        switch self {
        case .shoes: return [.run]
        case .bike: return [.bike]
        default: return []
        }
    }

    public static var pickerCases: [GearKind] { [.shoes, .bike, .other] }
}

public enum GearText {
    /// Gear distances read in km / mi (the run unit).
    public static func distanceUnit(_ units: UnitSystem) -> (unit: String, metresPer: Double) {
        units == .imperial ? ("mi", Format.metresPerMile) : ("km", 1000)
    }

    /// "602 km"
    public static func distance(_ m: Double, units: UnitSystem) -> Format.Parts {
        let u = distanceUnit(units)
        return Format.Parts(value: Format.number(m / u.metresPer), unit: u.unit)
    }

    /// "runs", "rides, runs", "4 sports"
    public static func sportsLabel(_ sports: [Sport]) -> String {
        if sports.isEmpty { return "" }
        if sports.count > 3 { return "\(sports.count) sports" }
        return sports.map { $0.label.lowercased() + "s" }.joined(separator: ", ")
    }

    /// Sports offered as defaults: the distance sports first (where gear wears), then the rest.
    public static var sportChoices: [Sport] {
        Sport.knownCases.filter { $0.style.hasDistance } + Sport.knownCases.filter { !$0.style.hasDistance }
    }
}

// MARK: - Settings → Gear list

public struct GearRowModel: Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var kind: GearKind
    public var retired: Bool
    /// "602" + "km"
    public var distance: Format.Parts
    /// "Nike Pegasus · Default for runs" / "Retired Tue 1 Dec 2026" (the kind when empty)
    public var subtitle: String
    /// "of 700 km" (active items with a limit)
    public var limitText: String?
    /// towards the retire-at distance, 0…1 (active items with a limit)
    public var fraction: Double?
    public var wear: GearWear
    /// "98 km to go · 58 activities · 52h 39m · last today"
    public var context: String
    public var accessibilityLabel: String

    public init(_ g: GearSummary, today: LocalDate, units: UnitSystem) {
        id = g.id
        name = g.name
        kind = g.kind
        retired = g.retired
        wear = g.wear
        distance = GearText.distance(g.totals.distanceM, units: units)
        let brandModel = [g.brand, g.model].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
        let state: String
        if g.retired {
            state = g.retiredOn.map { "Retired \(Format.dateMedium($0, withYear: true))" } ?? "Retired"
        } else {
            state = g.defaultSports.isEmpty ? "" : "Default for \(GearText.sportsLabel(g.defaultSports))"
        }
        let sub = [brandModel, state].filter { !$0.isEmpty }.joined(separator: Format.dot)
        subtitle = sub.isEmpty ? g.kind.label : sub
        if let limit = g.retireAtM, limit > 0, !g.retired {
            limitText = "of " + GearText.distance(limit, units: units).joined
            fraction = min(1, g.totals.distanceM / limit)
        } else {
            limitText = nil
            fraction = nil
        }
        var parts: [String] = []
        parts.append(g.totals.activityCount > 0 ? "\(Format.number(Double(g.totals.activityCount))) \(g.totals.activityCount == 1 ? "activity" : "activities")" : "Not used yet")
        if g.totals.movingSec > 0 { parts.append(Format.duration(g.totals.movingSec, style: .short)) }
        if let last = g.totals.lastUsed { parts.append("last \(Format.relativeDay(last, today: today).lowercased())") }
        var ctx = parts.joined(separator: Format.dot)
        if g.wear == .soon, let limit = g.retireAtM {
            ctx = GearText.distance(limit - g.totals.distanceM, units: units).joined + " to go" + Format.dot + ctx
        }
        context = ctx
        accessibilityLabel = [g.name, distance.joined, limitText, g.wear == .due ? "Due for retirement" : nil, subtitle, context]
            .compactMap { $0 }.joined(separator: ", ")
    }
}

public struct GearListModel: Hashable, Sendable {
    /// in use; items due for retirement first
    public var active: [GearRowModel]
    public var retired: [GearRowModel]

    public static let description = "Shoes, bikes and other kit. Each item adds up the activities it was used for; new activities get the default gear of their sport."

    public init(_ items: [GearSummary], today: LocalDate, units: UnitSystem) {
        let act = items.filter { !$0.retired }.enumerated().sorted { a, b in
            let da = a.element.wear == .due, db = b.element.wear == .due
            return da != db ? da : a.offset < b.offset
        }.map(\.element)
        active = act.map { GearRowModel($0, today: today, units: units) }
        retired = items.filter(\.retired).map { GearRowModel($0, today: today, units: units) }
    }

    public var isEmpty: Bool { active.isEmpty && retired.isEmpty }
}

// MARK: - Editor

/// The add / edit form. Distances are in display units (km / mi).
public struct GearDraft: Hashable, Sendable {
    public var name: String
    public var kind: GearKind
    public var brand: String
    public var model: String
    public var defaultSports: [Sport]
    public var startDate: LocalDate?
    public var startDistance: Double?
    public var retireAt: Double?
    public var notes: String
    public var isNew: Bool

    /// Running shoes last ~600–800 km: new shoes suggest 700 km.
    public static let shoeRetireM = 700_000.0

    static func round1(_ x: Double) -> Double { (x * 10).rounded() / 10 }

    /// The default retire-at for new shoes in display units (700 km / 430 mi).
    public static func suggestedRetireAt(_ units: UnitSystem) -> Double {
        (shoeRetireM / GearText.distanceUnit(units).metresPer / 10).rounded() * 10
    }

    /// A new item (shoes, for running, retire at 700 km).
    public init(units: UnitSystem) {
        name = ""; kind = .shoes; brand = ""; model = ""; defaultSports = GearKind.shoes.suggestedSports
        startDate = nil; startDistance = nil; retireAt = GearDraft.suggestedRetireAt(units); notes = ""; isNew = true
    }

    public init(_ g: GearSummary, units: UnitSystem) {
        let per = GearText.distanceUnit(units).metresPer
        name = g.name; kind = g.kind; brand = g.brand ?? ""; model = g.model ?? ""; defaultSports = g.defaultSports
        startDate = g.startDate
        startDistance = g.startDistanceM > 0 ? GearDraft.round1(g.startDistanceM / per) : nil
        retireAt = g.retireAtM.map { GearDraft.round1($0 / per) }
        notes = g.notes ?? ""
        isNew = false
    }

    /// Switching the kind of a new item carries the suggestions along (sports, shoe limit) unless edited.
    public mutating func setKind(_ next: GearKind, units: UnitSystem) {
        if isNew && defaultSports.allSatisfy({ kind.suggestedSports.contains($0) }) { defaultSports = next.suggestedSports }
        let suggested = GearDraft.suggestedRetireAt(units)
        if isNew && next != .shoes && retireAt == suggested { retireAt = nil }
        if isNew && next == .shoes && retireAt == nil { retireAt = suggested }
        kind = next
    }

    public mutating func toggle(_ sport: Sport) {
        if let i = defaultSports.firstIndex(of: sport) { defaultSports.remove(at: i) } else { defaultSports.append(sport) }
    }

    /// "Pegasus 41" / "Road bike" / "Power pedals"
    public var namePlaceholder: String {
        switch kind {
        case .shoes: return "Pegasus 41"
        case .bike: return "Road bike"
        default: return "Power pedals"
        }
    }

    /// "New activities of these sports get it automatically. One pair per sport: …"
    public var defaultsHint: String {
        var s = "New activities of these sports get it automatically."
        if kind.isExclusive { s += " One \(kind == .shoes ? "pair" : "bike") per sport: this takes over from the current default." }
        return s
    }

    public func retireHint(_ units: UnitSystem) -> String? {
        kind == .shoes ? "Running shoes last about \(units == .imperial ? "370\u{2013}500 mi" : "600\u{2013}800 km")." : nil
    }

    /// The error to show, or nil when it can be saved.
    public var validationError: String? {
        name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Give it a name, e.g. \u{201C}Pegasus 41\u{201D}." : nil
    }

    private func metres(_ v: Double?, _ units: UnitSystem) -> Double? {
        guard let v, v > 0 else { return nil }
        return (v * GearText.distanceUnit(units).metresPer).rounded()
    }

    private static func trimmed(_ s: String) -> String? {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty ? nil : t
    }

    /// `POST /api/gear` body.
    public func input(units: UnitSystem) -> GearInput {
        GearInput(name: name.trimmingCharacters(in: .whitespacesAndNewlines), kind: kind, brand: GearDraft.trimmed(brand),
                  model: GearDraft.trimmed(model), defaultSports: defaultSports, startDistanceM: metres(startDistance, units) ?? 0,
                  startDate: startDate, retireAtM: metres(retireAt, units), notes: GearDraft.trimmed(notes))
    }

    /// `PATCH /api/gear/:id` body (every field; cleared ones as null).
    public func patch(units: UnitSystem) -> GearPatch {
        GearPatch(name: name.trimmingCharacters(in: .whitespacesAndNewlines), kind: kind,
                  brand: Nullable(GearDraft.trimmed(brand)), model: Nullable(GearDraft.trimmed(model)),
                  defaultSports: defaultSports, startDistanceM: metres(startDistance, units) ?? 0,
                  startDate: Nullable(startDate), retireAtM: Nullable(metres(retireAt, units)), notes: Nullable(GearDraft.trimmed(notes)))
    }
}

// MARK: - Athlete: gear in use

/// Name, caption, distance and the bar toward retire-at (Athlete → gear in use).
public struct GearUseRow: Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var kind: GearKind
    /// "602 km"
    public var distance: String
    public var fraction: Double?
    public var wear: GearWear
    /// "Running shoes · 98 km left · last used 1 Dec" / "Due for retirement"
    public var caption: String

    public init(_ g: GearSummary, caption base: String, today: LocalDate, units: UnitSystem) {
        id = g.id; name = g.name; kind = g.kind; wear = g.wear
        distance = GearText.distance(g.totals.distanceM, units: units).joined
        fraction = g.retireAtM.flatMap { $0 > 0 ? min(1, g.totals.distanceM / $0) : nil }
        var parts = [g.wear == .due ? "Due for retirement" : base]
        if let limit = g.retireAtM, g.wear != .due {
            parts.append(GearText.distance(max(0, limit - g.totals.distanceM), units: units).joined + " left")
        }
        if let last = g.totals.lastUsed { parts.append("last used \(AthleteModels.dayText(last, today: today))") }
        caption = parts.joined(separator: Format.dot)
    }
}

/// One sport's "current" shoes / bike: switchable in one tap (new activities of the sport get it).
public struct GearSlot: Hashable, Sendable, Identifiable {
    public var id: Sport { sport }
    public var sport: Sport
    public var kind: GearKind
    /// "Running shoes", "Bike"
    public var label: String
    public var current: GearUseRow?
    /// every active item of the kind
    public var options: [GearUseRow]

    /// "Running shoes: Pegasus 41. Switch"
    public var accessibilityLabel: String { "\(label): \(current?.name ?? "none"). Switch" }
}

public struct GearInUseModel: Hashable, Sendable {
    public var slots: [GearSlot]
    /// other kit (power meter, HR strap …)
    public var other: [GearUseRow]
    public var isEmpty: Bool

    public static let description = "The current pair or bike goes on new activities automatically. Tap to switch."
    public static let emptyText = "Add your shoes and bike to track their distance and know when they\u{2019}re due."

    static let switchable: [(sport: Sport, kind: GearKind, label: String)] = [
        (.run, .shoes, "Running shoes"), (.bike, .bike, "Bike"), (.walk, .shoes, "Walking shoes"), (.hike, .shoes, "Hiking shoes"),
    ]

    /// Whether a sport's view shows a gear section at all.
    public static func showsGear(for sport: Sport) -> Bool { switchable.contains { $0.sport == sport } || sport == .swim }

    /// `sport` nil = the All view.
    public init(gear: [GearSummary], sport: Sport?, today: LocalDate, units: UnitSystem) {
        let all = gear.filter { !$0.retired }
        isEmpty = all.isEmpty
        slots = GearInUseModel.switchable.filter { s in
            (sport == nil || s.sport == sport) && all.contains { $0.kind == s.kind }
                && (s.sport == .run || s.sport == .bike || s.sport == sport || all.contains { $0.defaultSports.contains(s.sport) })
        }.map { s in
            let opts = all.filter { $0.kind == s.kind }
            let cur = opts.first { $0.defaultSports.contains(s.sport) }
            return GearSlot(sport: s.sport, kind: s.kind, label: s.label,
                            current: cur.map { GearUseRow($0, caption: s.label, today: today, units: units) },
                            options: opts.map { GearUseRow($0, caption: s.label, today: today, units: units) })
        }
        other = all.filter { $0.kind == .other && (sport == nil || $0.defaultSports.contains(sport!)) }.map { g in
            let cap = g.defaultSports.isEmpty ? "Other kit" : "With " + g.defaultSports.map { $0.label.lowercased() }.joined(separator: ", ")
            return GearUseRow(g, caption: cap, today: today, units: units)
        }
    }

    /// The patch that makes `item` the default of `sport` (keeps its other sports); nil when it already is.
    public static func switchPatch(_ item: GearSummary, to sport: Sport) -> GearPatch? {
        if item.defaultSports.contains(sport) { return nil }
        return GearPatch(defaultSports: item.defaultSports + [sport])
    }

    /// The list after `owner` takes `sport` (optimistic; mirrors the server's releasedDefaults).
    public static func applySwitch(_ gear: [GearSummary], owner id: String, sport: Sport) -> [GearSummary] {
        guard let owner = gear.first(where: { $0.id == id }) else { return gear }
        return gear.map { g in
            var g = g
            if g.id == id {
                if !g.defaultSports.contains(sport) { g.defaultSports.append(sport) }
            } else if owner.kind.isExclusive && g.kind == owner.kind && !g.retired {
                g.defaultSports.removeAll { $0 == sport }
            }
            return g
        }
    }
}
