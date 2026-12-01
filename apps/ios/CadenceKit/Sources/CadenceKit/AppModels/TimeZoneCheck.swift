import Foundation

/// The account's time zone (it decides what "today" is, week boundaries and session times) against
/// this device's. A mismatch is usually a leftover from first setup on another machine, so the app
/// offers a one-tap fix instead of silently showing another city's day.
public struct TimeZoneCheck: Hashable, Sendable {
    /// account time zone, e.g. "Asia/Bangkok"
    public var account: String
    /// this device's, e.g. "Asia/Jerusalem"
    public var device: String

    public init(account: String, device: String) {
        self.account = account; self.device = device
    }

    /// True when the two zones differ now (same offset under another name, e.g. Asia/Tel_Aviv vs
    /// Asia/Jerusalem, is not a mismatch; neither is an unknown identifier).
    public func isMismatch(at date: Date = Date()) -> Bool {
        guard account != device, let a = TimeZone(identifier: account), let d = TimeZone(identifier: device) else { return false }
        return a.secondsFromGMT(for: date) != d.secondsFromGMT(for: date)
    }

    /// "Asia/Ho_Chi_Minh" → "Ho Chi Minh"; "UTC" → "UTC".
    public static func city(_ identifier: String) -> String {
        (identifier.split(separator: "/").last.map(String.init) ?? identifier).replacingOccurrences(of: "_", with: " ")
    }

    /// "Your Hermes time zone is Bangkok, but this iPhone is in Jerusalem."
    public var message: String {
        "Your Hermes time zone is \(Self.city(account)), but this iPhone is in \(Self.city(device))."
    }

    /// "Use Jerusalem time"
    public var actionTitle: String { "Use \(Self.city(device)) time" }

    /// Key for remembering "keep it" for this exact pair (a later move asks again).
    public var dismissKey: String { "tz.keep.\(account)>\(device)" }
}
