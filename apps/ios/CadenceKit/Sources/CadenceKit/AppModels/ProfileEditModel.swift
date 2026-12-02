import Foundation

/// Edit profile: the body numbers kept as dated thresholds (weight, resting and max heart rate) and
/// their value ranges (the server's `KIND_RULES`), shown in the athlete's units.
public enum ProfileField: String, CaseIterable, Hashable, Sendable, Identifiable {
    case weight, hrRest, hrMax

    public var id: String { rawValue }

    public var kind: ThresholdKind {
        switch self {
        case .weight: return .weight
        case .hrRest: return .hrRest
        case .hrMax: return .hrMax
        }
    }

    public var title: String {
        switch self {
        case .weight: return "Weight"
        case .hrRest: return "Resting heart rate"
        case .hrMax: return "Max heart rate"
        }
    }

    public func unit(_ units: UnitSystem) -> String {
        switch self {
        case .weight: return units == .imperial ? "lb" : "kg"
        case .hrRest, .hrMax: return "bpm"
        }
    }

    /// The stored (metric) value from a snapshot.
    public func value(in snapshot: ThresholdSnapshot?) -> Double? {
        switch self {
        case .weight: return snapshot?.weightKg
        case .hrRest: return snapshot?.hrRest
        case .hrMax: return snapshot?.hrMax
        }
    }

    /// Stored value → what the field shows ("72.6", "48").
    public func display(_ stored: Double?, units: UnitSystem) -> String {
        guard let stored else { return "" }
        switch self {
        case .weight:
            let v = units == .imperial ? stored / Format.kgPerPound : stored
            return String(format: "%.1f", (v * 10).rounded() / 10)
        case .hrRest, .hrMax:
            return String(Int(stored.rounded()))
        }
    }

    /// What was typed → the stored (metric) value, or nil when it is not a number in range.
    /// Accepts "72,6" as well as "72.6".
    public func parse(_ text: String, units: UnitSystem) -> Double? {
        let t = text.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")
        guard let v = Double(t), v.isFinite else { return nil }
        let stored: Double
        switch self {
        case .weight: stored = units == .imperial ? v * Format.kgPerPound : v
        case .hrRest, .hrMax: stored = v.rounded()
        }
        return range.contains(stored) ? stored : nil
    }

    /// Server limits (routes/settings.ts KIND_RULES), metric.
    public var range: ClosedRange<Double> {
        switch self {
        case .weight: return 20...300
        case .hrRest: return 20...120
        case .hrMax: return 90...240
        }
    }

    /// "Between 44 and 661 lb" for an out-of-range value.
    public func rangeHint(_ units: UnitSystem) -> String {
        let lo = display(range.lowerBound, units: units), hi = display(range.upperBound, units: units)
        let clean = { (s: String) in s.hasSuffix(".0") ? String(s.dropLast(2)) : s }
        return "Between \(clean(lo)) and \(clean(hi)) \(unit(units))"
    }

    /// True when `new` differs from `old` enough to be worth a new dated entry.
    public static func changed(_ old: Double?, _ new: Double) -> Bool {
        guard let old else { return true }
        return abs(old - new) > 0.01
    }

    /// The value shown for "all": the first sport's snapshot that has it (they share "all" entries).
    public func current(_ th: CurrentThresholds?) -> Double? {
        guard let th else { return nil }
        for s in Sport.knownCases { if let v = value(in: th.sports[s.rawValue]) { return v } }
        return th.sports.values.compactMap { value(in: $0) }.first
    }
}

public enum BirthYear {
    /// Server-side sanity range used by the web app.
    public static func options(now: Date = Date()) -> [Int] {
        let year = Calendar(identifier: .gregorian).component(.year, from: now)
        return Array((1920...min(2020, year - 5)).reversed())
    }
}
