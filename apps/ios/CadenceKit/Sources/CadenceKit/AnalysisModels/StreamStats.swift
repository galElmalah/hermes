import Foundation

// Range statistics over the recorded streams (the web's `streamStats` in charts/StreamChart.tsx),
// aerobic decoupling (core `decoupling`), the W′ balance track (core `wPrimeBalance`, Skiba) and
// time-range slicing of streams. Pure; works on full-resolution (1 Hz) streams.

/// A time span on the activity's stream axis (seconds from start), end exclusive.
public struct ChartSpan: Hashable, Sendable {
    public var startSec: Double
    public var endSec: Double

    public init(startSec: Double, endSec: Double) {
        self.startSec = min(startSec, endSec)
        self.endSec = max(startSec, endSec)
    }

    public var duration: Double { endSec - startSec }

    /// Spans within `tolerance` seconds at both ends are the same (device laps round to the second).
    public func matches(_ other: ChartSpan, tolerance: Double = 1.5) -> Bool {
        abs(startSec - other.startSec) < tolerance && abs(endSec - other.endSec) < tolerance
    }

    public func contains(_ sec: Double) -> Bool { sec >= startSec && sec < endSec }
}

extension Lap {
    /// The lap's span on the stream axis.
    public var span: ChartSpan { ChartSpan(startSec: startSec, endSec: startSec + durationSec) }
}

public struct RangeStats: Hashable, Sendable {
    public var durationSec: Double
    public var distanceM: Double?
    public var avgPower: Double?
    public var maxPower: Double?
    public var weightedPower: Double?
    public var avgHr: Double?
    public var maxHr: Double?
    public var avgSpeed: Double?
    public var maxSpeed: Double?
    public var avgCadence: Double?
    public var maxCadence: Double?
    /// mechanical work, kJ
    public var workKj: Double?
    public var elevationGain: Double?
    public var elevationLoss: Double?
    public var decouplingPct: Double?
}

public enum StreamStats {
    /// First index with `t[i] >= v` (t ascending).
    static func lowerBound(_ t: [Double], _ v: Double) -> Int {
        var lo = 0, hi = t.count
        while lo < hi {
            let mid = (lo + hi) / 2
            if t[mid] < v { lo = mid + 1 } else { hi = mid }
        }
        return lo
    }

    /// Centred rolling mean ignoring nil, window in samples (≤ 1 returns the input). nil stays nil.
    static func rollingMean(_ x: [Double?], window: Int) -> [Double?] {
        guard window > 1 else { return x }
        let n = x.count
        var ps = [Double](repeating: 0, count: n + 1)
        var pc = [Double](repeating: 0, count: n + 1)
        for i in 0..<n {
            ps[i + 1] = ps[i] + (x[i] ?? 0)
            pc[i + 1] = pc[i] + (x[i] == nil ? 0 : 1)
        }
        let back = (window - 1) / 2
        let fwd = window - 1 - back
        var out = [Double?](repeating: nil, count: n)
        for i in 0..<n where x[i] != nil {
            let a = max(0, i - back), b = min(n, i + fwd + 1)
            let c = pc[b] - pc[a]
            out[i] = c > 0 ? (ps[b] - ps[a]) / c : nil
        }
        return out
    }

    /// Summary statistics of the streams over [startSec, endSec].
    public static func compute(_ s: ActivityStreams, startSec: Double, endSec: Double) -> RangeStats {
        let t = s.t
        let a = lowerBound(t, startSec)
        let b = min(t.count, lowerBound(t, endSec) + 1)
        func avg(_ arr: [Double?]?) -> Double? {
            guard let arr, a < b else { return nil }
            var sum = 0.0, c = 0
            for i in a..<min(b, arr.count) { if let v = arr[i] { sum += v; c += 1 } }
            return c > 0 ? sum / Double(c) : nil
        }
        func mx(_ arr: [Double?]?) -> Double? {
            guard let arr, a < b else { return nil }
            return arr[a..<min(b, arr.count)].compactMap { $0 }.max()
        }
        var np: Double?
        if let p = s.power, b - a >= 30 {
            let r = rollingMean(Array(p[a..<min(b, p.count)]), window: 30)
            var s4 = 0.0, c = 0
            for v in r { if let v { s4 += pow(v, 4); c += 1 } }
            np = c > 0 ? pow(s4 / Double(c), 0.25) : nil
        }
        var distance: Double?
        if let d = s.distance, a < b, a < d.count, b - 1 < d.count, let d0 = d[a], let d1 = d[b - 1] {
            distance = d1 - d0
        }
        var work: Double?
        if let p = s.power, b > a {
            var j = 0.0
            var any = false
            for i in (a + 1)..<max(a + 1, min(b, p.count)) {
                guard let v = p[i] else { continue }
                j += v * min(5, max(0, t[i] - t[i - 1]))
                any = true
            }
            work = any ? j / 1000 : nil
        }
        var gain: Double?, loss: Double?
        if let alt = s.altitude, b > a {
            var g = 0.0, l = 0.0
            for i in (a + 1)..<max(a + 1, min(b, alt.count)) {
                let d = (alt[i] ?? 0) - (alt[i - 1] ?? 0)
                if d > 0 { g += d } else { l -= d }
            }
            gain = g
            loss = l
        }
        let dur = (b > a && b - 1 < t.count) ? t[b - 1] - t[a] : endSec - startSec
        return RangeStats(durationSec: dur, distanceM: distance,
                          avgPower: avg(s.power), maxPower: mx(s.power), weightedPower: np,
                          avgHr: avg(s.hr), maxHr: mx(s.hr), avgSpeed: avg(s.speed), maxSpeed: mx(s.speed),
                          avgCadence: avg(s.cadence), maxCadence: mx(s.cadence), workKj: work,
                          elevationGain: gain, elevationLoss: loss, decouplingPct: rangeDecoupling(s, a, b))
    }

    /// Aerobic decoupling (%), power when present else speed, over samples [a, b). nil under 10
    /// minutes or without heart rate. Positive = output per heartbeat dropped in the second half.
    static func rangeDecoupling(_ s: ActivityStreams, _ a: Int, _ b: Int) -> Double? {
        let out = (s.power?.contains { ($0 ?? 0) > 0 } ?? false) ? s.power : s.speed
        guard let out, let hr = s.hr, b - a >= 2, b - 1 < s.t.count else { return nil }
        if s.t[b - 1] - s.t[a] < 600 { return nil }
        let o = Array(out[a..<min(b, out.count)])
        let h = Array(hr[a..<min(b, hr.count)])
        return decoupling(output: o, hr: h)
    }

    /// Core `decoupling`: 100 × (r1 − r2) / r1 where r = mean output / mean HR over each half.
    public static func decoupling(output: [Double?], hr: [Double?]) -> Double? {
        let n = min(output.count, hr.count)
        guard n >= 2 else { return nil }
        let half = n / 2
        func ratio(_ a: Int, _ b: Int) -> Double? {
            var sp = 0.0, sh = 0.0, c = 0
            for i in a..<b {
                if let h = hr[i], h > 0 {
                    sp += output[i] ?? 0
                    sh += h
                    c += 1
                }
            }
            return c > 0 && sh > 0 ? (sp / Double(c)) / (sh / Double(c)) : nil
        }
        guard let r1 = ratio(0, half), let r2 = ratio(half, n), r1 != 0 else { return nil }
        return 100 * (r1 - r2) / r1
    }

    /// W′ balance (J) per sample, Skiba's differential model (core `wPrimeBalance`).
    public static func wPrimeBalance(_ power: [Double?], cp: Double, wPrime: Double) -> [Double] {
        var out = [Double](repeating: 0, count: power.count)
        var w = wPrime
        for i in 0..<power.count {
            let v = power[i] ?? 0
            if v < cp { w += (cp - v) * (wPrime - w) / wPrime } else { w -= v - cp }
            out[i] = w
        }
        return out
    }
}

extension ActivityStreams {
    /// The samples with `t` inside [startSec, endSec] (every series cut the same way); for zooming.
    public func slice(_ span: ChartSpan) -> ActivityStreams {
        let a = StreamStats.lowerBound(t, span.startSec)
        let b = Swift.min(t.count, StreamStats.lowerBound(t, span.endSec) + 1)
        guard a < b else { return self }
        func cut(_ x: [Double?]?) -> [Double?]? { x.map { Array($0[Swift.min(a, $0.count)..<Swift.min(b, $0.count)]) } }
        return ActivityStreams(t: Array(t[a..<b]), hr: cut(hr), power: cut(power), speed: cut(speed), cadence: cut(cadence),
                               altitude: cut(altitude), distance: cut(distance), grade: cut(grade), temp: cut(temp),
                               lat: cut(lat), lng: cut(lng))
    }
}
