import Foundation

// Performance models ported 1:1 from packages/core/src/metrics (profile.ts, pace.ts, power.ts,
// fitness.ts) so the phone and the web read the same numbers:
//  - powerProfile: 5 s / 1 min / 5 min / threshold W/kg scored 0–100 against the Coggan table, + rider type
//  - runProfile: Daniels VDOT per best effort, + runner type
//  - fatigueFit / fatiguePredict / slowdownPerDoubling: your own Riegel exponent t = a·d^b
//  - cpPower / timeToExhaustion: critical-power model P = CP + W′/t and its inverse
//  - predictRaces: Riegel 5 km → marathon from the nearest usable best effort
//  - monotony / strain: Foster, from daily load

public struct DurationValue: Hashable, Sendable {
    public var durationSec: Double
    public var value: Double
    public init(durationSec: Double, value: Double) { self.durationSec = durationSec; self.value = value }
}

public struct DistanceTime: Hashable, Sendable {
    public var distanceM: Double
    public var timeSec: Double
    public init(distanceM: Double, timeSec: Double) { self.distanceM = distanceM; self.timeSec = timeSec }
}

public enum PowerAxisKey: String, CaseIterable, Hashable, Sendable {
    case sprint, anaerobic, vo2, threshold

    /// Radar label ("5 s", "1 min", "5 min", "FTP").
    public var shortLabel: String {
        switch self {
        case .sprint: return "5 s"
        case .anaerobic: return "1 min"
        case .vo2: return "5 min"
        case .threshold: return "FTP"
        }
    }
}

public struct PowerAxis: Hashable, Sendable {
    public var key: PowerAxisKey
    public var label: String
    public var durationSec: Double
    public var watts: Double
    public var wkg: Double
    /// 0–100 between the table's bottom and top for that duration
    public var score: Double
    /// Coggan class ("Good", "Very good", …)
    public var klass: String
}

public enum RiderType: String, Hashable, Sendable {
    case sprinter, puncheur, climber
    case timeTrialist = "time_trialist"
    case allRounder = "all_rounder"

    public var label: String {
        switch self {
        case .sprinter: return "Sprinter"
        case .puncheur: return "Puncheur"
        case .climber: return "Climber"
        case .timeTrialist: return "Time trialist"
        case .allRounder: return "All-rounder"
        }
    }

    public var blurb: String {
        switch self {
        case .sprinter: return "Your short, explosive power stands out against your endurance."
        case .puncheur: return "Strongest over 1\u{2013}5 minutes: short climbs, attacks and repeated surges."
        case .climber: return "Your 5-minute power leads \u{2014} strong on sustained climbs relative to your sprint."
        case .timeTrialist: return "Threshold is your strength: long, steady efforts at high power."
        case .allRounder: return "No duration dominates \u{2014} a balanced profile from sprint to threshold."
        }
    }
}

public struct PowerProfile: Hashable, Sendable {
    public var axes: [PowerAxis]
    public var type: RiderType
}

public struct RunAxis: Hashable, Sendable {
    public var distanceM: Double
    public var timeSec: Double
    public var vdot: Double
}

public enum RunnerType: String, Hashable, Sendable {
    case speed, endurance, balanced

    public var label: String {
        switch self {
        case .speed: return "Speed-leaning"
        case .endurance: return "Endurance-leaning"
        case .balanced: return "Balanced"
        }
    }

    public var blurb: String {
        switch self {
        case .speed: return "You are relatively faster over short distances \u{2014} more endurance work would lift your long races."
        case .endurance: return "You hold pace well as races get longer \u{2014} speed work is where the easy gains are."
        case .balanced: return "Your short and long efforts sit on the same fitness level."
        }
    }
}

public struct RunProfile: Hashable, Sendable {
    public var axes: [RunAxis]
    public var type: RunnerType
}

public struct FatigueFit: Hashable, Sendable {
    public var a: Double
    public var exponent: Double
    public var n: Int
}

public struct RacePrediction<E: Hashable & Sendable>: Hashable, Sendable {
    public var distanceM: Double
    public var timeSec: Double
    public var basis: E
}

public struct RacePredictions<E: Hashable & Sendable>: Hashable, Sendable {
    /// highest VDOT among efforts of at least `minBasisM`, and the effort it comes from
    public var vdot: Double
    public var vdotBasis: E
    public var predictions: [RacePrediction<E>]
}

/// Anything with a distance and a time (best efforts).
public protocol DistanceTimed {
    var distanceM: Double { get }
    var timeSec: Double { get }
}

extension DistanceTime: DistanceTimed {}
extension SourcedBestEffort: DistanceTimed {}

public enum PerformanceMath {
    public static let mileM = 1609.344
    /// 5 km, 10 km, half, marathon (m)
    public static let raceDistances: [Double] = [5000, 10000, 21097.5, 42195]

    // MARK: Power curve

    /// Exact-duration lookup (core power.ts curveAt).
    public static func curveAt(_ curve: [DurationValue], _ durationSec: Double) -> Double? {
        curve.first { $0.durationSec == durationSec }?.value
    }

    static let classes = ["Untrained", "Fair", "Moderate", "Good", "Very good", "Excellent", "Exceptional", "World class"]

    /// Coggan class for a 0–100 profile score.
    public static func powerClass(_ score: Double) -> String {
        let n = Double(classes.count)
        let i = Int(min(n - 1, max(0, (score / (100 / n)).rounded(.down))))
        return classes[i]
    }

    /// [bottom, top] W/kg of the Coggan table per axis (approximate).
    static func table(_ sex: Sex) -> [PowerAxisKey: (Double, Double)] {
        if sex == .female {
            return [.sprint: (8.4, 19.42), .anaerobic: (4.4, 9.29), .vo2: (2.0, 6.61), .threshold: (1.6, 5.69)]
        }
        return [.sprint: (10.17, 24.04), .anaerobic: (5.64, 11.5), .vo2: (2.33, 7.6), .threshold: (1.86, 6.4)]
    }

    static let axes: [(key: PowerAxisKey, label: String, durationSec: Double)] = [
        (.sprint, "Sprint \u{00B7} 5 s", 5),
        (.anaerobic, "Anaerobic \u{00B7} 1 min", 60),
        (.vo2, "VO\u{2082}max \u{00B7} 5 min", 300),
        (.threshold, "Threshold", 3600),
    ]

    public static func powerProfile(_ curve: [DurationValue], weightKg: Double, sex: Sex = .unspecified) -> PowerProfile? {
        guard weightKg > 0, !curve.isEmpty else { return nil }
        let t = table(sex)
        var out: [PowerAxis] = []
        for ax in axes {
            var watts: Double?
            if ax.key == .threshold {
                let p20 = curveAt(curve, 1200)
                let p60 = curveAt(curve, 3600)
                let w = max(p20.map { 0.95 * $0 } ?? 0, p60 ?? 0)
                watts = w > 0 ? w : nil
            } else {
                watts = curveAt(curve, ax.durationSec)
            }
            guard let w = watts, w > 0 else { return nil }
            let wkg = w / weightKg
            let (lo, hi) = t[ax.key]!
            let score = max(0, min(100, (wkg - lo) / (hi - lo) * 100))
            out.append(PowerAxis(key: ax.key, label: ax.label, durationSec: ax.durationSec, watts: w, wkg: wkg, score: score, klass: powerClass(score)))
        }
        return PowerProfile(axes: out, type: riderType(out.map(\.score)))
    }

    static func riderType(_ s: [Double]) -> RiderType {
        guard s.count == 4, let mx = s.max(), let mn = s.min() else { return .allRounder }
        if mx - mn < 10 { return .allRounder }
        let top = s.firstIndex(of: mx)!
        switch top {
        case 0: return s[0] - (s[2] + s[3]) / 2 > 10 ? .sprinter : .puncheur
        case 1: return .puncheur
        case 2: return .climber
        default: return .timeTrialist
        }
    }

    // MARK: Running

    /// Daniels & Gilbert VDOT for a race of `distanceM` in `timeSec`.
    public static func vdot(distanceM: Double, timeSec: Double) -> Double? {
        guard distanceM > 0, timeSec > 0 else { return nil }
        let tMin = timeSec / 60
        let v = distanceM / tMin
        let vo2 = -4.6 + 0.182258 * v + 0.000104 * v * v
        let pctMax = 0.8 + 0.1894393 * exp(-0.012778 * tMin) + 0.2989558 * exp(-0.1932605 * tMin)
        return vo2 / pctMax
    }

    public static func riegelTime(_ t1Sec: Double, _ d1M: Double, _ d2M: Double, exponent: Double = 1.06) -> Double {
        t1Sec * pow(d2M / d1M, exponent)
    }

    /// VDOT per best effort (≥ 400 m), shortest first, and the lean. Nil with < 3 usable efforts.
    public static func runProfile<E: DistanceTimed>(_ efforts: [E]) -> RunProfile? {
        let axes = efforts
            .filter { $0.distanceM >= 400 && $0.timeSec > 0 }
            .map { RunAxis(distanceM: $0.distanceM, timeSec: $0.timeSec, vdot: vdot(distanceM: $0.distanceM, timeSec: $0.timeSec) ?? 0) }
            .filter { $0.vdot > 10 }
            .sorted { $0.distanceM < $1.distanceM }
        guard axes.count >= 3 else { return nil }
        func mean(_ xs: [RunAxis]) -> Double { xs.reduce(0) { $0 + $1.vdot } / Double(max(1, xs.count)) }
        let shortOnes = axes.filter { $0.distanceM <= 1609.4 }
        let longOnes = axes.filter { $0.distanceM >= 5000 }
        let short = mean(shortOnes), long = mean(longOnes)
        let type: RunnerType = (shortOnes.isEmpty || longOnes.isEmpty || abs(short - long) < 2) ? .balanced : (short > long ? .speed : .endurance)
        return RunProfile(axes: axes, type: type)
    }

    /// Personal Riegel fit t = a·d^b on best efforts of `minM`+ (log–log OLS), exponent clamped to 1.0…1.25.
    public static func fatigueFit<E: DistanceTimed>(_ efforts: [E], minM: Double = 1000) -> FatigueFit? {
        let pts = efforts.filter { $0.distanceM >= minM && $0.timeSec > 0 }.map { (log($0.distanceM), log($0.timeSec)) }
        guard pts.count >= 2 else { return nil }
        let n = Double(pts.count)
        let mx = pts.reduce(0) { $0 + $1.0 } / n
        let my = pts.reduce(0) { $0 + $1.1 } / n
        var sxy = 0.0, sxx = 0.0
        for (x, y) in pts {
            sxy += (x - mx) * (y - my)
            sxx += (x - mx) * (x - mx)
        }
        guard sxx > 0 else { return nil }
        let exponent = max(1.0, min(1.25, sxy / sxx))
        return FatigueFit(a: exp(my - exponent * mx), exponent: exponent, n: pts.count)
    }

    public static func fatiguePredict(_ fit: FatigueFit, distanceM: Double) -> Double { fit.a * pow(distanceM, fit.exponent) }

    /// How much slower per metre each time the distance doubles (0.042 = 4.2 %).
    public static func slowdownPerDoubling(_ exponent: Double) -> Double { pow(2, exponent - 1) - 1 }

    /// Riegel predictions from best efforts (core pace.ts predictRaces): efforts ≥ a mile at a
    /// plausible speed; each target from the nearest effort within `maxRatio` (ties → faster); nil
    /// without an effort of at least `minBasisM`.
    public static func predictRaces<E: DistanceTimed & Hashable & Sendable>(_ efforts: [E], targets: [Double] = raceDistances,
                                                                          minEffortM: Double = mileM - 1, minBasisM: Double = 3000,
                                                                          maxRatio: Double = 8.5) -> RacePredictions<E>? {
        let use = efforts.filter { $0.distanceM >= minEffortM && $0.timeSec > 0 && $0.distanceM / $0.timeSec < 7 }
        var best: (vdot: Double, e: E)?
        for e in use where e.distanceM >= minBasisM {
            if let v = vdot(distanceM: e.distanceM, timeSec: e.timeSec), best == nil || v > best!.vdot { best = (v, e) }
        }
        guard let best else { return nil }
        var predictions: [RacePrediction<E>] = []
        for d in targets {
            var pick: (timeSec: Double, basis: E, ratio: Double)?
            for e in use {
                let ratio = d > e.distanceM ? d / e.distanceM : e.distanceM / d
                if ratio > maxRatio { continue }
                let t = riegelTime(e.timeSec, e.distanceM, d)
                if let p = pick {
                    if ratio < p.ratio - 1e-9 || (abs(ratio - p.ratio) <= 1e-9 && t < p.timeSec) { pick = (t, e, ratio) }
                } else {
                    pick = (t, e, ratio)
                }
            }
            if let pick { predictions.append(RacePrediction(distanceM: d, timeSec: pick.timeSec, basis: pick.basis)) }
        }
        return RacePredictions(vdot: best.vdot, vdotBasis: best.e, predictions: predictions)
    }

    // MARK: Critical power

    /// Power you can hold for `durationSec` (CP model; meaningful ~2–30 min).
    public static func cpPower(cp: Double, wPrime: Double, durationSec: Double) -> Double { cp + wPrime / durationSec }

    /// How long you can hold `watts` (infinity at or below CP).
    public static func timeToExhaustion(cp: Double, wPrime: Double, watts: Double) -> Double {
        watts > cp ? wPrime / (watts - cp) : .infinity
    }

    // MARK: Load pattern

    /// Foster monotony = mean daily load / its (population) standard deviation; nil when flat or empty.
    public static func monotony(_ loads: [Double]) -> Double? {
        guard !loads.isEmpty else { return nil }
        let n = Double(loads.count)
        let m = loads.reduce(0, +) / n
        let sd = (loads.reduce(0) { $0 + ($1 - m) * ($1 - m) } / n).squareRoot()
        return sd > 0 ? m / sd : nil
    }

    /// Foster strain = Σ load × monotony.
    public static func strain(_ loads: [Double]) -> Double? {
        monotony(loads).map { loads.reduce(0, +) * $0 }
    }

    // MARK: Input

    /// Duration text → seconds (web lib/format parseDuration): "20:00" (m:ss with `minutesSeconds`,
    /// else h:mm), "1:05:00", "45" (minutes), "1h30", "4m30s", "90s". Nil when unreadable.
    public static func parseDuration(_ text: String, minutesSeconds: Bool = false) -> Double? {
        var t = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        t = t.replacingOccurrences(of: "\u{2033}", with: "s").replacingOccurrences(of: "''", with: "s").replacingOccurrences(of: "\"", with: "s")
        t = t.replacingOccurrences(of: "\u{2032}", with: "m").replacingOccurrences(of: "'", with: "m")
        t = t.filter { !$0.isWhitespace }
        guard !t.isEmpty else { return nil }
        let colon = t.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        if colon.count >= 2 {
            guard colon.count <= 3, colon.allSatisfy({ !$0.isEmpty && $0.allSatisfy(\.isASCII) && $0.allSatisfy(\.isNumber) }),
                  colon.dropFirst().allSatisfy({ $0.count <= 2 }) else { return nil }
            let p = colon.compactMap { Double($0) }
            if p.dropFirst().contains(where: { $0 >= 60 }) { return nil }
            if p.count == 3 { return p[0] * 3600 + p[1] * 60 + p[2] }
            return minutesSeconds ? p[0] * 60 + p[1] : p[0] * 3600 + p[1] * 60
        }
        if let n = Double(t), t.allSatisfy({ $0.isNumber || $0 == "." }) { return (n * 60).rounded() }
        let units: [String: Double] = ["h": 3600, "hr": 3600, "hrs": 3600, "hour": 3600, "hours": 3600,
                                       "m": 60, "min": 60, "mins": 60, "minute": 60, "minutes": 60,
                                       "s": 1, "sec": 1, "secs": 1, "second": 1, "seconds": 1]
        var total = 0.0, prev = 0.0
        var i = t.startIndex
        while i < t.endIndex {
            var j = i
            while j < t.endIndex, t[j].isNumber || t[j] == "." { j = t.index(after: j) }
            guard j > i, let n = Double(t[i..<j]) else { return nil }
            var k = j
            while k < t.endIndex, t[k].isLetter { k = t.index(after: k) }
            let unit = String(t[j..<k])
            let f: Double?
            if unit.isEmpty { f = prev == 3600 ? 60 : prev == 60 ? 1 : nil } else { f = units[unit] }
            guard let f else { return nil }
            total += n * f
            prev = f
            i = k
        }
        return total.rounded()
    }
}
