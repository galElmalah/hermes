import Foundation

/// The time zones Settings offers: every IANA region zone (no "Etc/…" aliases), labelled with the
/// city, its region and the current GMT offset, searchable by any of those.
public struct TimeZoneOption: Hashable, Sendable, Identifiable {
    public var id: String { identifier }
    /// "Europe/Madrid"
    public var identifier: String
    /// "Madrid"
    public var city: String
    /// "Europe" ("America/Argentina/Buenos_Aires" → "America · Argentina")
    public var region: String
    /// "GMT+1", "GMT−3:30", "GMT"
    public var offset: String
    public var secondsFromGMT: Int
}

public enum TimeZoneList {
    private static let regions: Set<String> = ["Africa", "America", "Antarctica", "Arctic", "Asia", "Atlantic", "Australia", "Europe", "Indian", "Pacific"]

    /// All region zones (plus UTC and the given extras, e.g. the account's current zone if it is unusual),
    /// sorted by offset then city.
    public static func all(identifiers: [String] = TimeZone.knownTimeZoneIdentifiers, including extra: [String] = [], at date: Date = Date()) -> [TimeZoneOption] {
        var ids = Set(identifiers.filter { id in id.split(separator: "/").first.map { regions.contains(String($0)) } ?? false })
        ids.insert("UTC")
        for e in extra where TimeZone(identifier: e) != nil { ids.insert(e) }
        return ids.compactMap { option($0, at: date) }
            .sorted { ($0.secondsFromGMT, $0.city) < ($1.secondsFromGMT, $1.city) }
    }

    public static func option(_ identifier: String, at date: Date = Date()) -> TimeZoneOption? {
        guard let tz = TimeZone(identifier: identifier) else { return nil }
        let parts = identifier.split(separator: "/").map { $0.replacingOccurrences(of: "_", with: " ") }
        let seconds = tz.secondsFromGMT(for: date)
        return TimeZoneOption(identifier: identifier, city: TimeZoneCheck.city(identifier),
                              region: parts.dropLast().joined(separator: " · "), offset: offset(seconds), secondsFromGMT: seconds)
    }

    /// 3600 → "GMT+1", −12600 → "GMT−3:30", 0 → "GMT".
    public static func offset(_ seconds: Int) -> String {
        guard seconds != 0 else { return "GMT" }
        let sign = seconds < 0 ? "\u{2212}" : "+"
        let m = abs(seconds) / 60
        return "GMT" + sign + (m % 60 == 0 ? "\(m / 60)" : String(format: "%d:%02d", m / 60, m % 60))
    }

    /// Case- and accent-insensitive match on city, region, identifier or offset ("gmt+2", "+2").
    public static func filter(_ options: [TimeZoneOption], query: String) -> [TimeZoneOption] {
        let q = normalize(query)
        guard !q.isEmpty else { return options }
        return options.filter { o in
            [o.city, o.region, o.identifier, o.offset].contains { normalize($0).contains(q) }
        }
    }

    private static func normalize(_ s: String) -> String {
        s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
            .replacingOccurrences(of: "\u{2212}", with: "-")
            .replacingOccurrences(of: "_", with: " ")
            .trimmingCharacters(in: .whitespaces)
    }
}
