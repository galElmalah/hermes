import Foundation

/// Week over week in plain numbers: last week → this week, the absolute change and the percentage,
/// for time, distance, sessions and load. Both sides are projected volume (done + still planned; for a
/// past week that is what was done), so a planned week already shows what it adds.
///
///     Time      3h 10m → 4h 35m   +1h 25m · +45%   (steep: > 15 %)
///     Distance  28.8 → 34.2 km    +5.4 km · +19%
///     Sessions  4 → 5             +1 · runs 3 → 4
///     Load      310 → 344         +34 · +11%
public struct WeekComparison: Hashable, Sendable {
    /// Rises above this get a caution mark (the usual "≤ 10–15 % a week" guidance).
    public static let caution = 0.15

    public enum Key: String, Hashable, Sendable { case time, distance, sessions, load }
    public enum Direction: Hashable, Sendable { case up, down, flat }

    public struct Row: Hashable, Sendable, Identifiable {
        public var id: Key { key }
        public var key: Key
        /// "Time"
        public var label: String
        /// "3h 10m" (distance without its unit when both sides share it: "28.8")
        public var from: String
        /// "4h 35m", "34.2 km"
        public var to: String
        /// signed absolute change: "+1h 25m", "+5.4 km", "+1", "−34", "±0"
        public var delta: String
        /// "+45%"; nil for sessions and when last week was zero
        public var percent: String?
        public var fraction: Double?
        public var direction: Direction
        /// a rise above 15 % (time, distance, load)
        public var isSteep: Bool
        /// "runs 3 → 4"
        public var note: String?

        /// "+1h 25m · +45%" (+ " · runs 3 → 4")
        public var changeText: String {
            ([delta, percent, note].compactMap { $0 }).joined(separator: Format.dot)
        }

        /// "Time 3h 10m → 4h 35m (+1h 25m, +45%)"
        public var text: String {
            let pct = percent.map { ", \($0)" } ?? ""
            return "\(label) \(from) \u{2192} \(to) (\(delta)\(pct))" + (note.map { Format.dot + $0 } ?? "")
        }
    }

    public var rows: [Row]
    /// this week's numbers include sessions still planned
    public var includesPlanned: Bool
    /// planned sessions still to come this week
    public var remaining: Int

    /// "vs last week" or "vs last week · incl. 2 still planned"
    public var heading: String {
        guard includesPlanned else { return "vs last week" }
        return "vs last week" + Format.dot + (remaining > 0 ? "incl. \(remaining) still planned" : "incl. the plan")
    }

    /// All rows as one sentence (VoiceOver, sharing).
    public var text: String { rows.map(\.text).joined(separator: Format.dot) }

    public var hasSteepRise: Bool { rows.contains { $0.isSteep } }

    /// nil when there is nothing to compare (no previous totals from the server or `previous`, both weeks empty).
    public init?(_ s: WeekSummary, previous p: WeekSummary? = nil, units: UnitSystem = .metric) {
        guard let pSec = s.prevProjectedSec ?? p?.projectedSec, let pLoad = s.prevProjectedLoad ?? p?.projectedLoad else { return nil }
        let pDist = s.prevProjectedDistanceM ?? p?.projectedDistanceM ?? p?.doneDistanceM
        let pSessions = s.prevSessions ?? p?.projectedSessions
        let pRuns = s.prevRuns ?? p?.projectedRuns
        let cSec = s.projectedSec, cLoad = s.projectedLoad
        let cDist = s.projectedDistanceM ?? s.doneDistanceM
        if cSec == 0 && pSec == 0 && cLoad == 0 && pLoad == 0 { return nil }

        func frac(_ c: Double, _ p: Double) -> Double? { p > 0 ? (c - p) / p : nil }
        func dir(_ d: Double, flat: Double) -> Direction { abs(d) <= flat ? .flat : (d > 0 ? .up : .down) }
        func pct(_ f: Double?) -> String? { f.map { Format.percent($0, signed: true) } }

        var rows: [Row] = []
        let dSec = cSec - pSec
        let tf = frac(cSec, pSec)
        rows.append(Row(key: .time, label: "Time", from: Format.duration(pSec, style: .short), to: Format.duration(cSec, style: .short),
                        delta: abs(dSec) < 30 ? "\u{00B1}0m" : (dSec > 0 ? "+" : Format.minus) + Format.duration(abs(dSec), style: .short),
                        percent: pct(tf), fraction: tf, direction: dir(dSec, flat: 30), isSteep: (tf ?? 0) > Self.caution))
        if let pDist, pDist > 0 || cDist > 0 {
            let a = Format.distanceParts(pDist, sport: .run, units: units)
            let b = Format.distanceParts(cDist, sport: .run, units: units)
            let d = Format.distanceParts(abs(cDist - pDist), sport: .run, units: units)
            let dd = dir(cDist - pDist, flat: 50)
            let df = frac(cDist, pDist)
            rows.append(Row(key: .distance, label: "Distance", from: a.unit == b.unit ? a.value : a.joined, to: b.joined,
                            delta: dd == .flat ? "\u{00B1}0" + Format.unitSpace + d.unit : (dd == .up ? "+" : Format.minus) + d.joined,
                            percent: pct(df), fraction: df, direction: dd, isSteep: (df ?? 0) > Self.caution))
        }
        if let cS = s.projectedSessions, let pS = pSessions {
            let cRuns = s.projectedRuns ?? 0
            let runsDiffer = (cRuns > 0 || (pRuns ?? 0) > 0) && (cRuns != cS || pRuns != pS)
            rows.append(Row(key: .sessions, label: "Sessions", from: "\(pS)", to: "\(cS)",
                            delta: cS == pS ? "\u{00B1}0" : Format.signed(Double(cS - pS)),
                            percent: nil, fraction: frac(Double(cS), Double(pS)), direction: dir(Double(cS - pS), flat: 0), isSteep: false,
                            note: runsDiffer ? pRuns.map { "runs \($0) \u{2192} \(cRuns)" } : nil))
        }
        let lf = frac(cLoad, pLoad)
        rows.append(Row(key: .load, label: "Load", from: Format.load(pLoad), to: Format.load(cLoad),
                        delta: cLoad.rounded() == pLoad.rounded() ? "\u{00B1}0" : Format.signed(cLoad - pLoad),
                        percent: pct(lf), fraction: lf, direction: dir(cLoad - pLoad, flat: 0.5), isSteep: (lf ?? 0) > Self.caution))
        self.rows = rows
        remaining = s.remainingSessions ?? 0
        includesPlanned = s.isProjected && (remaining > 0 || s.projectedSec > s.doneSec)
    }
}
