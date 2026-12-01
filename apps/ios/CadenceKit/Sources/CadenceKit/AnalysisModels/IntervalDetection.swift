import Foundation

// Automatic interval detection on a 1 Hz output stream (power, or speed for pace sports) — a port of
// packages/core/src/metrics/intervals.ts (`detectIntervals`). Smooth → binary segmentation → merge
// neighbours whose levels are close → classify work / recovery / steady → snap boundaries to the
// sharpest step. Returns segments covering the whole recording, or [] when the session doesn't look
// like intervals (steady sessions, terrain).

public enum LapKind: String, Hashable, Sendable {
    case work, rest, steady

    /// "Work" / "Easy" / nil (steady laps carry no word)
    public var label: String? {
        switch self {
        case .work: return "Work"
        case .rest: return "Easy"
        case .steady: return nil
        }
    }
}

public struct DetectedInterval: Hashable, Sendable {
    public var startSec: Double
    public var endSec: Double
    public var kind: LapKind
    /// mean of the smoothed output over the segment, native units
    public var mean: Double
}

public enum IntervalDetection {
    public struct Options: Sendable {
        /// threshold in the stream's units (FTP W, threshold speed m/s)
        public var threshold: Double?
        /// work starts at this fraction of `threshold` (0.75 power, ~0.88 speed)
        public var thresholdFraction: Double
        /// shortest work interval, s
        public var minWorkSec: Double
        /// rolling smoothing window, samples
        public var smooth: Int

        public init(threshold: Double? = nil, thresholdFraction: Double = 0.75, minWorkSec: Double = 30, smooth: Int = 10) {
            self.threshold = threshold
            self.thresholdFraction = thresholdFraction
            self.minWorkSec = minWorkSec
            self.smooth = smooth
        }
    }

    static func median(_ xs: [Double]) -> Double {
        guard !xs.isEmpty else { return 0 }
        let s = xs.sorted()
        return s[s.count / 2]
    }

    private static func split(_ x: [Double], _ a: Int, _ b: Int, minLen: Int, penalty: Double, out: inout [Int], depth: Int = 0) {
        let n = b - a
        if n < 2 * minLen || depth > 24 { return }
        var total = 0.0
        for i in a..<b { total += x[i] }
        var left = 0.0
        var best = -1
        var bestGain = 0.0
        for k in (a + 1)..<b {
            left += x[k - 1]
            let n1 = Double(k - a), n2 = Double(b - k)
            if k - a < minLen || b - k < minLen { continue }
            let right = total - left
            let gain = left * left / n1 + right * right / n2 - total * total / Double(n)
            if gain > bestGain {
                bestGain = gain
                best = k
            }
        }
        if best < 0 || bestGain <= penalty { return }
        out.append(best)
        split(x, a, best, minLen: minLen, penalty: penalty, out: &out, depth: depth + 1)
        split(x, best, b, minLen: minLen, penalty: penalty, out: &out, depth: depth + 1)
    }

    public static func detect(t: [Double], values v: [Double?], options opts: Options = Options()) -> [DetectedInterval] {
        let n = min(t.count, v.count)
        if n < 120 { return [] }
        let minWork = opts.minWorkSec
        let w = max(1, opts.smooth)
        // gaps are 0 (stopped), then a centred rolling mean
        var raw = [Double](repeating: 0, count: n)
        for i in 0..<n {
            if let x = v[i], x.isFinite { raw[i] = max(0, x) }
        }
        var x = [Double](repeating: 0, count: n)
        var acc = 0.0
        let half = w / 2
        for i in 0..<min(n, half + 1) { acc += raw[i] }
        for i in 0..<n {
            let lo = i - half, hi = i + half
            let cnt = min(n - 1, hi) - max(0, lo) + 1
            x[i] = acc / Double(cnt)
            if hi + 1 < n { acc += raw[hi + 1] }
            if lo >= 0 { acc -= raw[lo] }
        }
        var moving: [Double] = []
        var i = 0
        while i < n {
            if raw[i] > 0 { moving.append(x[i]) }
            i += 5
        }
        let med = median(moving)
        if med <= 0 { return [] }

        // segment (minimum piece 15 s; a split must separate levels ≈ 7 % of the median apart)
        let minLen = 15
        var cuts: [Int] = []
        split(x, 0, n, minLen: minLen, penalty: 20 * pow(0.07 * med, 2), out: &cuts)
        let bounds = Array(Set([0, n] + cuts)).sorted()
        struct Piece { var a: Int; var b: Int; var mean: Double }
        func pieceMean(_ a: Int, _ b: Int) -> Double {
            var s = 0.0
            for i in a..<b { s += x[i] }
            return s / Double(max(1, b - a))
        }
        var pieces: [Piece] = []
        for k in 0..<(bounds.count - 1) {
            pieces.append(Piece(a: bounds[k], b: bounds[k + 1], mean: pieceMean(bounds[k], bounds[k + 1])))
        }
        // merge neighbours whose levels are within 6 % of the median
        var changed = true
        while changed {
            changed = false
            var best = -1
            var bestD = Double.infinity
            for k in 0..<max(0, pieces.count - 1) {
                let d = abs(pieces[k].mean - pieces[k + 1].mean)
                if d < bestD {
                    bestD = d
                    best = k
                }
            }
            if best >= 0 && bestD < 0.06 * med {
                let p = pieces[best], q = pieces[best + 1]
                pieces.replaceSubrange(best...(best + 1), with: [Piece(a: p.a, b: q.b, mean: pieceMean(p.a, q.b))])
                changed = true
            }
        }

        // with a threshold: work is above its fraction AND clearly above the session's easy level
        let sortedMoving = moving.sorted()
        let q25 = sortedMoving.isEmpty ? med : sortedMoving[Int(Double(sortedMoving.count) * 0.25)]
        let cut: Double
        if let th = opts.threshold, th > 0 {
            cut = max(opts.thresholdFraction * th, 1.12 * q25)
        } else {
            cut = 1.1 * med
        }
        func dur(_ p: Piece) -> Double { t[min(n - 1, p.b - 1)] - t[p.a] + 1 }
        var isWork = pieces.map { $0.mean >= cut && dur($0) >= minWork }
        // work is relative to the session's real efforts
        let top = pieces.indices.filter { isWork[$0] }.map { pieces[$0].mean }.max() ?? 0
        for k in pieces.indices where isWork[k] && pieces[k].mean < 0.8 * top { isWork[k] = false }
        // merge adjacent pieces of the same class
        struct Block { var a: Int; var b: Int; var work: Bool }
        var merged: [Block] = []
        for (k, p) in pieces.enumerated() {
            if let last = merged.last, last.work == isWork[k] {
                merged[merged.count - 1].b = p.b
            } else {
                merged.append(Block(a: p.a, b: p.b, work: isWork[k]))
            }
        }
        // snap each boundary to the sharpest step within ±30 s
        let W = 12
        func winMean(_ a: Int, _ b: Int) -> Double {
            let lo = max(0, a), hi = min(n, b)
            var sum = 0.0
            if lo < hi { for i in lo..<hi { sum += raw[i] } }
            return sum / Double(max(1, hi - lo))
        }
        if merged.count > 1 {
            for k in 1..<merged.count {
                let prev = merged[k - 1], cur = merged[k]
                let lo = max(prev.a + W, cur.a - 30)
                let hi = min(cur.b - W, cur.a + 30)
                var best = cur.a
                var bestD = -1.0
                if lo <= hi {
                    for i in lo...hi {
                        let d = abs(winMean(i, i + W) - winMean(i - W, i))
                        if d > bestD {
                            bestD = d
                            best = i
                        }
                    }
                }
                merged[k - 1].b = best
                merged[k].a = best
            }
        }
        let works = merged.filter(\.work)
        let workSec = works.reduce(0.0) { $0 + (t[$1.b - 1] - t[$1.a]) }
        let total = t[n - 1] - t[0]
        // not intervals: no work, or one long block that is most of the session (a steady effort)
        if works.isEmpty || (works.count == 1 && ((opts.threshold ?? 0) <= 0 || workSec > 0.6 * total)) { return [] }
        // terrain, not structure: many short irregular surges
        let workDur = works.map { t[$0.b - 1] - t[$0.a] }.sorted()
        if works.count > 12 && workDur[workDur.count / 2] < 180 { return [] }
        let first = merged.firstIndex { $0.work } ?? 0
        let lastW = merged.lastIndex { $0.work } ?? 0
        return merged.enumerated().map { k, m in
            DetectedInterval(startSec: t[m.a],
                             endSec: k + 1 < merged.count ? t[merged[k + 1].a] : t[n - 1],
                             kind: m.work ? .work : (k > first && k < lastW ? .rest : .steady),
                             mean: pieceMean(m.a, m.b))
        }
    }
}
