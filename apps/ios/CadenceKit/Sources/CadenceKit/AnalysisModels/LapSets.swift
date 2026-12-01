import Foundation

// The lap set of an activity page: device laps, distance splits from the streams, or automatically
// detected intervals — one set shared by the chart's lap strip, the lap bar, the range figures and
// the laps table (web: features/activities/Analysis.tsx `useLapSet`, splits.ts, sync.tsx).

public enum LapMode: String, Hashable, Sendable, CaseIterable {
    case laps, splits, intervals
}

public struct LapSetOption: Hashable, Sendable, Identifiable {
    public var id: LapMode { mode }
    public var mode: LapMode
    /// "Device laps (10)", "Km splits", "Intervals (4 work)"
    public var label: String
}

public struct LapSet: Hashable, Sendable {
    public var mode: LapMode
    /// in time order
    public var laps: [Lap]
    /// one per lap (same order)
    public var kinds: [LapKind]
    /// "Lap", "Km", "Mile", "Split" or "Interval"
    public var noun: String
    /// the views on offer, in toggle order (empty or one = no toggle)
    public var options: [LapSetOption]
    /// "Km splits" when splits apply
    public var splitsTitle: String?

    public static let empty = LapSet(mode: .laps, laps: [], kinds: [], noun: "Lap", options: [], splitsTitle: nil)

    /// at least two laps: worth a strip and a table
    public var isUsable: Bool { laps.count > 1 }

    public func kind(at position: Int) -> LapKind {
        kinds.indices.contains(position) ? kinds[position] : .steady
    }

    /// The position of the lap whose span is `span` (within 1.5 s at both ends), else nil.
    public func position(matching span: ChartSpan, tolerance: Double = 1.5) -> Int? {
        laps.firstIndex { $0.span.matches(span, tolerance: tolerance) }
    }

    /// The position of the lap containing `sec`, else nil.
    public func position(containing sec: Double) -> Int? {
        var lo = 0, hi = laps.count - 1, hit = -1
        while lo <= hi {
            let m = (lo + hi) / 2
            if laps[m].startSec <= sec { hit = m; lo = m + 1 } else { hi = m - 1 }
        }
        guard hit >= 0 else { return nil }
        let l = laps[hit]
        return sec <= l.startSec + l.durationSec ? hit : nil
    }

    /// "laps", "splits", "intervals"
    public var pluralNoun: String {
        switch noun {
        case "Lap": return "laps"
        case "Interval": return "intervals"
        default: return "splits"
        }
    }

    /// "Lap 3"
    public func name(at position: Int) -> String { "\(noun) \(position + 1)" }
}

public enum LapSets {
    /// Split length (m) and its names, or nil when splits don't apply (pool swims, no distance).
    public static func splitUnit(sport: Sport, units: UnitSystem) -> (meters: Double, noun: String, title: String)? {
        let imperial = units == .imperial
        let mile = Format.metresPerMile
        switch sport {
        case .run, .walk, .hike, .ski:
            return imperial ? (mile, "Mile", "Mile splits") : (1000, "Km", "Km splits")
        case .bike:
            return imperial ? (5 * mile, "Split", "5 mi splits") : (5000, "Split", "5 km splits")
        case .row:
            return (1000, "Km", "Km splits")
        default:
            return nil
        }
    }

    /// Splits are offered when the activity has streams and covers at least two split lengths.
    public static func canSplit(_ a: Activity, units: UnitSystem) -> Bool {
        guard let u = splitUnit(sport: a.sport, units: units) else { return false }
        return a.hasStreams && (a.distanceM ?? 0) >= u.meters * 2 && a.sport != .swim
    }

    /// One lap-shaped summary of the streams over [a, b).
    static func rangeLap(_ s: ActivityStreams, index: Int, _ a: Double, _ b: Double) -> Lap {
        let st = StreamStats.compute(s, startSec: a, endSec: b)
        func r(_ v: Double?) -> Double? { v.map { $0.rounded() } }
        let speed: Double? = (st.distanceM ?? 0) > 0 && b > a ? st.distanceM! / (b - a) : st.avgSpeed
        return Lap(index: index, startSec: a, durationSec: b - a, distanceM: st.distanceM,
                   avgHr: r(st.avgHr), maxHr: r(st.maxHr), avgPower: r(st.avgPower), weightedPower: r(st.weightedPower),
                   avgSpeedMps: speed, avgCadence: r(st.avgCadence), elevationGainM: st.elevationGain,
                   maxPower: r(st.maxPower), maxSpeedMps: st.maxSpeed, maxCadence: r(st.maxCadence),
                   elevationLossM: st.elevationLoss)
    }

    /// Distance splits (keeps the trailing partial split; skips one shorter than 20 m).
    public static func computeSplits(_ s: ActivityStreams, meters: Double) -> [Lap] {
        guard let d = s.distance, s.t.count >= 2, meters > 0 else { return [] }
        let t = s.t
        var cuts = [0]
        var next = meters
        for i in 0..<min(t.count, d.count) {
            guard let v = d[i] else { continue }
            while v >= next {
                cuts.append(i)
                next += meters
            }
        }
        let last = t.count - 1
        let lastD = d.compactMap { $0 }.max() ?? 0
        if cuts[cuts.count - 1] < last && lastD - Double(cuts.count - 1) * meters >= 20 { cuts.append(last) }
        var out: [Lap] = []
        for k in 0..<max(0, cuts.count - 1) {
            let a = t[cuts[k]], b = t[cuts[k + 1]]
            if b - a < 1 { continue }
            out.append(rangeLap(s, index: out.count, a, b))
        }
        return out
    }

    /// Detected work / recovery intervals (power for bikes and rows with power, else speed), as laps.
    public static func computeIntervals(_ d: ActivityDetail, _ s: ActivityStreams) -> (laps: [Lap], kinds: [LapKind]) {
        let sport = d.sport
        if sport == .swim || sport == .strength || sport == .yoga { return ([], []) }
        let usePower = (sport == .bike || sport == .row) && (s.power?.contains { ($0 ?? 0) > 0 } ?? false)
        guard let series = usePower ? s.power : s.speed else { return ([], []) }
        let th = d.thresholdsUsed
        let threshold: Double? = usePower ? (sport == .row ? th.rowThresholdW : th.ftp) : (sport == .run ? th.runThresholdMps : nil)
        let found = IntervalDetection.detect(t: s.t, values: series,
                                             options: .init(threshold: threshold, thresholdFraction: usePower ? 0.75 : 0.88))
        let laps = found.enumerated().map { i, f in rangeLap(s, index: i, f.startSec, f.endSec) }
        return (laps, found.map(\.kind))
    }

    /// Work / recovery / steady per lap for an interval session: two clusters at the midpoint of the
    /// laps' output (power for bike / row, else speed). Fast laps are work; a slow lap is a recovery
    /// between two work laps, or right after one and shorter than it. Warm-up / cool-down stay steady.
    public static func workRest(_ laps: [Lap], sport: Sport) -> [LapKind] {
        func val(_ l: Lap) -> Double? { sport == .bike || sport == .row ? l.avgPower : l.avgSpeedMps }
        let plain = laps.map { ($0.isRest ?? false) ? LapKind.rest : .steady }
        let vals = laps.compactMap(val).filter { $0 > 0 }
        guard vals.count >= 3, let lo = vals.min(), let hi = vals.max(), hi > 0, (hi - lo) / hi >= 0.12 else { return plain }
        let mid = (lo + hi) / 2
        let work = laps.map { !($0.isRest ?? false) && (val($0) ?? 0) >= mid }
        let first = work.firstIndex(of: true) ?? -1
        let last = work.lastIndex(of: true) ?? -1
        return laps.enumerated().map { i, l in
            if work[i] { return .work }
            let recovery = (i > first && i < last) || (i > 0 && work[i - 1] && l.durationSec < laps[i - 1].durationSec)
            return (l.isRest ?? false) || recovery ? .rest : .steady
        }
    }

    /// Work / easy labels only make sense when the session was a planned interval workout.
    public static func isIntervalPlan(_ d: ActivityDetail) -> Bool {
        d.plannedWorkout?.structure?.steps.contains { $0.kind == .repeat } ?? false
    }

    public static func deviceKinds(_ d: ActivityDetail) -> [LapKind] {
        isIntervalPlan(d) ? workRest(d.laps, sport: d.sport) : d.laps.map { ($0.isRest ?? false) ? .rest : .steady }
    }

    public static func isPoolSwim(_ d: ActivityDetail) -> Bool {
        d.sport == .swim && d.subSport != .openWater && d.laps.contains { $0.lengths != nil }
    }

    /// The lap set to show. `preferred` is the athlete's pick; it falls back when not on offer
    /// (no device laps → detected intervals when there are any, else splits).
    public static func make(_ d: ActivityDetail, streams: ActivityStreams?, units: UnitSystem, preferred: LapMode? = nil) -> LapSet {
        let unit = splitUnit(sport: d.sport, units: units)
        let device = d.laps.count > 1
        var splits: [Lap] = []
        if let unit, let streams, streams.distance != nil, canSplit(d.activity, units: units) {
            splits = computeSplits(streams, meters: unit.meters)
        }
        let intervals: (laps: [Lap], kinds: [LapKind]) = streams.map { computeIntervals(d, $0) } ?? ([], [])
        let nWork = intervals.kinds.filter { $0 == .work }.count
        var options: [LapSetOption] = []
        if device { options.append(LapSetOption(mode: .laps, label: "Device laps (\(d.laps.count))")) }
        if splits.count > 1, let unit { options.append(LapSetOption(mode: .splits, label: unit.title)) }
        if nWork > 0 { options.append(LapSetOption(mode: .intervals, label: "Intervals (\(nWork) work)")) }
        let fallback: LapMode = device ? .laps : (nWork > 0 ? .intervals : .splits)
        let mode: LapMode = preferred.flatMap { p in options.contains { $0.mode == p } ? p : nil } ?? fallback
        switch mode {
        case .intervals:
            return LapSet(mode: .intervals, laps: intervals.laps, kinds: intervals.kinds, noun: "Interval", options: options, splitsTitle: unit?.title)
        case .splits:
            return LapSet(mode: .splits, laps: splits, kinds: splits.map { _ in .steady }, noun: unit?.noun ?? "Split",
                          options: options, splitsTitle: unit?.title)
        case .laps:
            if isPoolSwim(d) {
                // pool swims: the swims only (rests at the wall aren't laps to step through)
                var swims = d.laps.filter { !($0.isRest ?? false) && ($0.distanceM ?? 0) > 0 }
                for i in swims.indices { swims[i].index = i }
                return LapSet(mode: .laps, laps: swims, kinds: swims.map { _ in .work }, noun: "Interval", options: options, splitsTitle: unit?.title)
            }
            let order = d.laps.indices.sorted { d.laps[$0].startSec < d.laps[$1].startSec }
            let kinds = deviceKinds(d)
            return LapSet(mode: .laps, laps: order.map { d.laps[$0] }, kinds: order.map { kinds[$0] }, noun: "Lap",
                          options: options, splitsTitle: unit?.title)
        }
    }

    /// One summary row over `laps`: totals or, with `mean`, per-lap averages of those; rates are
    /// time-weighted, maxima are maxima. Weighted power is not additive (left out).
    public static func summarize(_ laps: [Lap], mean: Bool) -> Lap {
        let T = laps.reduce(0) { $0 + $1.durationSec }
        let total = T > 0 ? T : 1
        let n = Double(max(1, laps.count))
        func sum(_ f: (Lap) -> Double?) -> Double? {
            laps.contains { f($0) != nil } ? laps.reduce(0) { $0 + (f($1) ?? 0) } : nil
        }
        func tw(_ f: (Lap) -> Double?) -> Double? {
            var v = 0.0, w = 0.0
            for l in laps { if let x = f(l) { v += x * l.durationSec; w += l.durationSec } }
            return w > 0 ? v / w : nil
        }
        func mx(_ f: (Lap) -> Double?) -> Double? { laps.compactMap(f).max() }
        func per(_ x: Double?) -> Double? { x.map { mean ? $0 / n : $0 } }
        func int(_ x: Double?) -> Double? { x.map { $0.rounded() } }
        let dist = sum(\.distanceM)
        let movingTotal = laps.reduce(0.0) { $0 + (($1.movingSec ?? 0) > 0 ? $1.movingSec! : $1.durationSec) }
        let speed: Double? = (dist ?? 0) > 0 ? dist! / (movingTotal > 0 ? movingTotal : total) : tw(\.avgSpeedMps)
        var out = Lap(index: -1, startSec: laps.first?.startSec ?? 0, durationSec: mean ? total / n : total)
        out.movingSec = per(sum { $0.movingSec ?? $0.durationSec })
        out.distanceM = per(dist)
        out.avgSpeedMps = speed
        out.maxSpeedMps = mx(\.maxSpeedMps)
        out.avgPower = int(tw(\.avgPower))
        out.maxPower = mx(\.maxPower)
        out.avgHr = int(tw(\.avgHr))
        out.maxHr = mx(\.maxHr)
        out.avgCadence = int(tw(\.avgCadence))
        out.maxCadence = mx(\.maxCadence)
        out.elevationGainM = per(sum(\.elevationGainM))
        out.elevationLossM = per(sum(\.elevationLossM))
        out.avgGroundContactMs = tw(\.avgGroundContactMs)
        out.avgVerticalOscillationCm = tw(\.avgVerticalOscillationCm)
        out.avgVerticalRatioPct = tw(\.avgVerticalRatioPct)
        out.avgStrideLengthM = tw(\.avgStrideLengthM)
        out.avgTempC = tw(\.avgTempC)
        out.calories = per(sum(\.calories))
        out.strokes = per(sum(\.strokes))
        return out
    }
}
