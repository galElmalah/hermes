import Foundation

// What the activity charts draw over or under the lines: lap boundaries, the planned targets as
// bands over each step's actual span (web 1be0c95), zone shading under the line for power, heart
// rate and pace (web 425a169). All values come out in each track's PLOTTED units (pace is negative
// seconds per unit), clamped into the track's y domain, so the view only draws them.

/// A planned target over a step's actual span; `lowStart…highStart` at the start, `…End` at the end
/// (equal unless the step ramps).
public struct TargetBand: Hashable, Sendable, Identifiable {
    public var id: Int
    public var metric: StreamMetric
    public var startSec: Double
    public var endSec: Double
    public var lowStart: Double
    public var highStart: Double
    public var lowEnd: Double
    public var highEnd: Double
}

/// One plotted point of the zone shading: areas from the track's floor up to `y`, one series per
/// run of the same zone (neighbouring runs share their boundary point so the fill is continuous).
public struct ZoneShadePoint: Hashable, Sendable {
    public var x: Double
    public var y: Double
    public var series: Int
    /// 1…7
    public var zone: Int
}

extension StreamChartModel {
    /// The track a planned target metric belongs on (speed → pace or speed by sport).
    public func trackMetric(for m: ExecutionMetric) -> StreamMetric? {
        switch m {
        case .power: return .power
        case .hr: return .heartRate
        case .cadence: return .cadence
        case .speed: return Format.usesPace(sport) ? .pace : .speed
        case .unknown: return nil
        }
    }

    /// Native value (m/s for pace / speed, W, bpm, rpm, kJ) → plotted value on the track.
    public func plotted(_ m: StreamMetric, native v: Double) -> Double? {
        guard v.isFinite else { return nil }
        switch m {
        case .pace:
            guard v > 0 else { return nil }
            return -(Format.paceBasis(sport: sport, units: units).metres / v)
        case .speed:
            return v * (units == .imperial ? 3600 / Format.metresPerMile : 3.6)
        default:
            return v
        }
    }

    /// Plotted value → native value (inverse of `plotted`).
    public func native(_ m: StreamMetric, plotted y: Double) -> Double? {
        switch m {
        case .pace:
            guard y < 0 else { return nil }
            return Format.paceBasis(sport: sport, units: units).metres / -y
        case .speed:
            return y / (units == .imperial ? 3600 / Format.metresPerMile : 3.6)
        default:
            return y
        }
    }

    /// Planned target bands per track, from the execution analysis (executed steps with a target).
    public func targetBands(_ execution: ExecutionAnalysis?) -> [StreamMetric: [TargetBand]] {
        guard let steps = execution?.steps else { return [:] }
        var out: [StreamMetric: [TargetBand]] = [:]
        for (i, step) in steps.enumerated() {
            guard let tg = step.planned?.target, let a = step.actual, let start = a.startSec, let end = a.endSec, end > start,
                  let metric = trackMetric(for: tg.metric), let track = tracks.first(where: { $0.metric == metric }) else { continue }
            guard let low = tg.plannedLow ?? tg.low, let high = tg.plannedHigh ?? tg.high else { continue }
            let half = (high - low) / 2
            let ramp = tg.from != nil && tg.to != nil
            let nLowStart = ramp ? tg.from! - half : low, nHighStart = ramp ? tg.from! + half : high
            let nLowEnd = ramp ? tg.to! - half : low, nHighEnd = ramp ? tg.to! + half : high
            let d = track.yDomain
            func clamp(_ v: Double?) -> Double? { v.map { min(d.upperBound, max(d.lowerBound, $0)) } }
            guard let p1 = clamp(plotted(metric, native: nLowStart)), let p2 = clamp(plotted(metric, native: nHighStart)),
                  let p3 = clamp(plotted(metric, native: nLowEnd)), let p4 = clamp(plotted(metric, native: nHighEnd)) else { continue }
            // pace flips the order (a higher speed plots higher): keep low ≤ high in plotted units
            out[metric, default: []].append(TargetBand(id: i, metric: metric, startSec: max(xDomain.lowerBound, start),
                                                       endSec: min(xDomain.upperBound, end),
                                                       lowStart: min(p1, p2), highStart: max(p1, p2),
                                                       lowEnd: min(p3, p4), highEnd: max(p3, p4)))
        }
        return out.mapValues { bands in bands.filter { $0.endSec > $0.startSec } }
    }

    /// Zone upper bounds per track in native units: power from FTP (rides), heart rate and pace from
    /// the activity's own zone bounds.
    public static func zoneBounds(_ d: ActivityDetail) -> [StreamMetric: [Double]] {
        var out: [StreamMetric: [Double]] = [:]
        if d.sport == .bike, let ftp = d.thresholdsUsed.ftp, ftp > 0 {
            out[.power] = [0.55, 0.75, 0.9, 1.05, 1.2, 1.5].map { $0 * ftp }
        }
        let hr = (d.zones.hr ?? []).sorted { $0.zone < $1.zone }.compactMap(\.high)
        if !hr.isEmpty { out[.heartRate] = hr }
        let pace = (d.zones.pace ?? []).sorted { $0.zone < $1.zone }.compactMap(\.high)
        if !pace.isEmpty {
            out[.pace] = pace
            out[.speed] = pace
        }
        return out
    }

    /// Zone of a native value against ascending upper bounds: 1 + the number of bounds it reaches.
    public static func zone(of v: Double, bounds: [Double]) -> Int {
        min(7, 1 + bounds.filter { v >= $0 }.count)
    }

    /// The zone shading of a track (empty without bounds).
    public func zoneShading(_ track: StreamTrack, bounds: [Double]) -> [ZoneShadePoint] {
        guard !bounds.isEmpty, track.points.count >= 2 else { return [] }
        var out: [ZoneShadePoint] = []
        var series = 0
        var prev: (p: StreamPoint, zone: Int)?
        for p in track.points {
            guard let v = native(track.metric, plotted: p.y) else { prev = nil; continue }
            let z = StreamChartModel.zone(of: v, bounds: bounds)
            if let pr = prev, pr.p.segment == p.segment {
                if pr.zone != z {
                    // close the run at this point, then open the next one from the same point
                    out.append(ZoneShadePoint(x: p.x, y: p.y, series: series, zone: pr.zone))
                    series += 1
                }
            } else if prev != nil || !out.isEmpty {
                series += 1
            }
            out.append(ZoneShadePoint(x: p.x, y: p.y, series: series, zone: z))
            prev = (p, z)
        }
        return out
    }

    /// Lap boundaries inside the chart (the start of every lap after the first).
    public func lapBoundaries(_ set: LapSet) -> [Double] {
        set.laps.dropFirst().map(\.startSec).filter { $0 > xDomain.lowerBound && $0 < xDomain.upperBound }
    }

    /// A chart of the same streams zoomed into `span` (labels keep reading elapsed time).
    public static func zoomed(_ s: ActivityStreams, to span: ChartSpan, sport: Sport, units: UnitSystem, cpModel: CPModel?) -> StreamChartModel {
        StreamChartModel(streams: s.slice(span), sport: sport, units: units, cpModel: nil, origin: s.t.first ?? 0)
            .withWBal(from: s, span: span, cpModel: sport == .bike ? cpModel : nil, units: units)
    }

    /// W′ balance depends on the whole ride before the window: computed on the full power stream and
    /// then cut, so a zoomed chart shows the same values.
    func withWBal(from s: ActivityStreams, span: ChartSpan, cpModel: CPModel?, units: UnitSystem) -> StreamChartModel {
        guard let cpModel, cpModel.isUsable, let p = s.power, StreamChartModel.hasSignal(p) else { return self }
        var copy = self
        let full = StreamStats.wPrimeBalance(p, cp: cpModel.cp, wPrime: cpModel.wPrime).map { Optional($0 / 1000) }
        let a = StreamStats.lowerBound(s.t, span.startSec)
        let b = min(s.t.count, StreamStats.lowerBound(s.t, span.endSec) + 1)
        guard a < b else { return self }
        let cut = Array(full[a..<b])
        copy.raw[.wbal] = cut
        if let track = StreamChartModel.makeTrack(metric: .wbal, isPrimary: false, t: Array(s.t[a..<b]), values: cut, sport: sport,
                                                  units: units, smoothWindow: 0, maxPoints: 300) {
            copy.tracks.append(track)
        }
        return copy
    }
}
