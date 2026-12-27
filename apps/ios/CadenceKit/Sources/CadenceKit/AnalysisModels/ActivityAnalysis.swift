import Foundation

// The interactive analysis of the activity page (web: charts/StreamChart.tsx lap strip + lap bar,
// features/activities/Analysis.tsx selection panel + laps table): the zone-coloured lap strip,
// the lap bar's words and figures, the range figures for a selection (whole activity without one)
// and the laps table built from the current lap set. Pure: the app only lays these out.

/// A value with its unit ("4:05" "/km"), for inline figure rows.
public struct FigureItem: Hashable, Sendable, Identifiable {
    public var id: String { value + "|" + unit }
    public var value: String
    public var unit: String

    public init(_ value: String, _ unit: String = "") {
        self.value = value
        self.unit = unit
    }

    public var text: String { unit.isEmpty ? value : value + Format.unitSpace + unit }
}

// MARK: - Lap strip

/// One bar of the lap strip: width = the lap's duration, height = its output, fill = its zone.
public struct LapStripBar: Hashable, Sendable, Identifiable {
    /// position in the lap set
    public var id: Int
    public var startSec: Double
    public var endSec: Double
    /// 0.18 (no value) … 1 of the strip height
    public var height: Double
    /// zone 1…7 against FTP / threshold pace / CSS; nil without a threshold (neutral fill)
    public var level: Int?
    public var kind: LapKind
}

public enum LapZones {
    /// Zone 1…7 for an intensity (fraction of threshold): < 55 %, 75, 90, 105, 120, 150 % and up.
    public static func level(_ intensity: Double) -> Int {
        let bounds = [0.55, 0.75, 0.9, 1.05, 1.2, 1.5]
        var z = 1
        for b in bounds where intensity >= b { z += 1 }
        return min(7, z)
    }

    /// The thresholds the strip colours against: power (row threshold for rows, else FTP) and
    /// speed (CSS for swims, threshold pace for runs).
    public static func thresholds(_ d: ActivityDetail) -> (power: Double?, speedMps: Double?) {
        let th = d.thresholdsUsed
        let power = d.sport == .row ? th.rowThresholdW : th.ftp
        let speed: Double? = d.sport == .swim ? th.swimCssMps : (d.sport == .run ? th.runThresholdMps : nil)
        return (power, speed)
    }
}

public struct LapStripModel: Hashable, Sendable {
    public var bars: [LapStripBar]

    /// Bars for a lap set: output = power when any lap has it, else speed, else heart rate.
    public init(set: LapSet, power: Double?, speedMps: Double?) {
        let laps = set.laps
        let usePower = laps.contains { ($0.avgPower ?? 0) > 0 }
        let useSpeed = !usePower && laps.contains { ($0.avgSpeedMps ?? 0) > 0 }
        func val(_ l: Lap) -> Double? { usePower ? l.avgPower : (useSpeed ? l.avgSpeedMps : l.avgHr) }
        let vs = laps.compactMap(val).filter { $0 > 0 }
        let lo = vs.min() ?? 0, hi = vs.max() ?? 1
        let ref = usePower ? power : (useSpeed ? speedMps : nil)
        bars = laps.enumerated().map { i, l in
            let v = val(l)
            let has = (v ?? 0) > 0
            let f = !has ? 0 : (hi > lo ? (v! - lo) / (hi - lo) : 1)
            let level: Int? = has && (ref ?? 0) > 0 ? LapZones.level(v! / ref!) : nil
            return LapStripBar(id: i, startSec: l.startSec, endSec: l.startSec + l.durationSec,
                               height: has ? 0.28 + 0.72 * f : 0.18, level: level, kind: set.kind(at: i))
        }
    }

    /// The bar under an x position (seconds); the nearest bar when x falls in a gap or outside.
    public func bar(at sec: Double) -> Int? {
        guard !bars.isEmpty else { return nil }
        if let hit = bars.firstIndex(where: { sec >= $0.startSec && sec < $0.endSec }) { return hit }
        if sec < bars[0].startSec { return 0 }
        if sec >= bars[bars.count - 1].endSec { return bars.count - 1 }
        return bars.indices.min { abs(bars[$0].startSec - sec) < abs(bars[$1].startSec - sec) }
    }
}

// MARK: - Lap bar

/// The bar above the chart: "Lap 2 of 10 · Work" and the lap's figures between ‹ › steppers.
public struct LapBarModel: Hashable, Sendable {
    /// "Lap 2"
    public var name: String
    /// " of 10"
    public var countText: String
    /// "Work" / "Easy" / nil
    public var kindText: String?
    /// "8:00", "1.96 km", "4:05 /km", "245 W (max 300)", "175 bpm (max 182)"
    public var figures: [FigureItem]
    /// "16:50–24:50"
    public var spanText: String
    public var canStepBack: Bool
    public var canStepForward: Bool
    public var accessibilityText: String

    public init(set: LapSet, position i: Int, sport: Sport, units: UnitSystem) {
        let lap = set.laps[i]
        name = set.name(at: i)
        countText = " of \(set.laps.count)"
        kindText = set.kind(at: i).label
        figures = LapBarModel.figures(lap, sport: sport, units: units)
        spanText = Format.duration(lap.startSec, style: .hms) + Format.enDash + Format.duration(lap.startSec + lap.durationSec, style: .hms)
        canStepBack = i > 0
        canStepForward = i < set.laps.count - 1
        var spoken = "\(name)\(countText)"
        if let kindText { spoken += ", \(kindText.lowercased())" }
        spoken += ", " + figures.map(\.text).joined(separator: ", ")
        accessibilityText = spoken
    }

    /// "10 laps · tap or slide along the bars"
    public static func hint(_ set: LapSet) -> String {
        "\(set.laps.count) \(set.pluralNoun)\(Format.dot)tap or slide along the bars"
    }

    /// A lap's figures, most telling first: time, distance, pace / speed, power (max), HR (max).
    public static func figures(_ lap: Lap, sport: Sport, units: UnitSystem) -> [FigureItem] {
        var out = [FigureItem(Format.duration(lap.durationSec, style: .hms))]
        if let m = lap.distanceM, m > 0 {
            let basis = Format.paceBasis(sport: sport, units: units).label
            if Format.usesPace(sport) && (basis == "/100m" || basis == "/500m") {
                out.append(FigureItem(Format.number(m), "m"))
            } else {
                let mi = units == .imperial
                out.append(FigureItem(Format.number(m / (mi ? Format.metresPerMile : 1000), decimals: 2), mi ? "mi" : "km"))
            }
        }
        if let v = lap.avgSpeedMps, v > 0 {
            let p = Format.usesPace(sport) ? Format.paceParts(v, sport: sport, units: units) : Format.speedParts(v, units: units)
            out.append(FigureItem(p.value, p.unit))
        }
        if let p = lap.avgPower {
            out.append(FigureItem(Format.number(p), lap.maxPower.map { "W (max \(Format.number($0)))" } ?? "W"))
        }
        if let hr = lap.avgHr {
            out.append(FigureItem(Format.number(hr), lap.maxHr.map { "bpm (max \(Format.number($0)))" } ?? "bpm"))
        }
        return out
    }
}

// MARK: - Range figures

/// The figures for the selected range (whole activity without one). Stream figures, but the
/// recorded summary wins where it exists — the activity's totals with no selection, the lap's when
/// the selection is exactly a lap — so nothing contradicts the hero, figures or laps table.
public struct RangeFiguresModel: Hashable, Sendable {
    /// "Whole activity", "Lap 3", "Selection"
    public var title: String
    public var isWholeActivity: Bool
    /// position of the lap the selection is exactly (in the current lap set)
    public var lapPosition: Int?
    public var figures: [KeyFigure]
    /// "0:00" … "1:03:10" — the range fields
    public var fromText: String
    public var toText: String
    /// end of the recording (the last sample + 1 s)
    public var endSec: Double

    public init(detail d: ActivityDetail, streams s: ActivityStreams, set: LapSet, selection: ChartSpan?, units: UnitSystem) {
        let a = d.activity
        let end = (s.t.last ?? 0) + 1
        endSec = end
        let sel = selection
        let raw = StreamStats.compute(s, startSec: sel?.startSec ?? 0, endSec: sel?.endSec ?? end)
        let lapPos = sel.flatMap { set.position(matching: $0) }
        lapPosition = lapPos
        isWholeActivity = sel == nil
        title = sel == nil ? "Whole activity" : (lapPos.map { set.name(at: $0) } ?? "Selection")
        fromText = Format.duration(sel?.startSec ?? 0, style: .hms)
        toText = Format.duration(sel?.endSec ?? end, style: .hms)

        var st = raw
        if sel == nil {
            st.durationSec = a.movingSec > 0 ? a.movingSec : a.durationSec
            st.distanceM = a.distanceM ?? raw.distanceM
            st.avgSpeed = a.avgSpeedMps ?? raw.avgSpeed
            st.maxSpeed = d.facts?.maxSpeedMps ?? raw.maxSpeed
            st.maxCadence = d.facts?.maxCadence ?? raw.maxCadence
            st.elevationLoss = d.facts?.elevationLossM ?? raw.elevationLoss
            st.avgPower = a.avgPower ?? raw.avgPower
            st.maxPower = a.maxPower ?? raw.maxPower
            st.weightedPower = a.weightedPower ?? raw.weightedPower
            st.avgHr = a.avgHr ?? raw.avgHr
            st.maxHr = a.maxHr ?? raw.maxHr
            st.avgCadence = a.avgCadence ?? raw.avgCadence
            st.workKj = a.workKj ?? raw.workKj
            st.elevationGain = a.elevationGainM ?? raw.elevationGain
            st.decouplingPct = a.decouplingPct ?? raw.decouplingPct
        } else if let i = lapPos {
            let l = set.laps[i]
            if let m = l.movingSec, m < l.durationSec - 5 { st.durationSec = m } else { st.durationSec = l.durationSec }
            st.distanceM = l.distanceM ?? raw.distanceM
            st.avgSpeed = l.avgSpeedMps ?? raw.avgSpeed
            st.maxSpeed = l.maxSpeedMps ?? raw.maxSpeed
            st.avgPower = l.avgPower ?? raw.avgPower
            st.maxPower = l.maxPower ?? raw.maxPower
            st.weightedPower = l.weightedPower ?? raw.weightedPower
            st.avgHr = l.avgHr ?? raw.avgHr
            st.maxHr = l.maxHr ?? raw.maxHr
            st.avgCadence = l.avgCadence ?? raw.avgCadence
            st.maxCadence = l.maxCadence ?? raw.maxCadence
            st.elevationGain = l.elevationGainM ?? raw.elevationGain
            st.elevationLoss = l.elevationLossM ?? raw.elevationLoss
        }
        figures = RangeFiguresModel.rows(st, detail: d, exact: sel == nil || lapPos != nil, units: units)
    }

    static func rows(_ st: RangeStats, detail d: ActivityDetail, exact: Bool, units: UnitSystem) -> [KeyFigure] {
        let sport = d.sport
        let pace = Format.usesPace(sport)
        let basis = Format.paceBasis(sport: sport, units: units)
        let small = basis.metres == 100 || basis.metres == 500
        let imperial = units == .imperial
        let cadUnit = sport == .bike ? "rpm" : "spm"
        let ftp = sport == .bike ? d.thresholdsUsed.ftp : nil
        let kg = d.thresholdsUsed.weightKg
        func w(_ v: Double) -> String { Format.number(v) }
        var out: [KeyFigure] = [KeyFigure(id: "duration", label: "Duration", value: Format.duration(st.durationSec, style: .hms))]
        if let m = st.distanceM, m > 0 {
            let v = m / (small ? 1 : (imperial ? Format.metresPerMile : 1000))
            out.append(KeyFigure(id: "distance", label: "Distance", value: Format.number(v, decimals: small ? 0 : 2),
                                 unit: small ? "m" : (imperial ? "mi" : "km")))
        }
        if let sp = st.avgSpeed, sp > 0 {
            if pace {
                // a free selection reads its pace from distance over time (moving pace for the rest)
                let mps = exact ? sp : ((st.distanceM ?? 0) > 0 && st.durationSec > 0 ? st.distanceM! / st.durationSec : sp)
                let p = Format.paceParts(mps, sport: sport, units: units)
                out.append(KeyFigure(id: "pace", label: sport == .row ? "Avg split" : "Avg pace", value: p.value, unit: p.unit))
            } else {
                let p = Format.speedParts(sp, units: units)
                out.append(KeyFigure(id: "speed", label: "Avg speed", value: p.value, unit: p.unit))
            }
        }
        if let mx = st.maxSpeed, mx > 0 {
            if pace {
                let p = Format.paceParts(mx, sport: sport, units: units)
                out.append(KeyFigure(id: "best", label: sport == .row ? "Best split" : "Best pace", value: p.value, unit: p.unit))
            } else {
                let p = Format.speedParts(mx, units: units)
                out.append(KeyFigure(id: "maxSpeed", label: "Max speed", value: p.value, unit: p.unit))
            }
        }
        if let p = st.avgPower {
            out.append(KeyFigure(id: "avgPower", label: "Avg power", value: w(p), unit: "W"))
            if let kg, kg > 0 { out.append(KeyFigure(id: "wkg", label: "Avg W/kg", value: Format.number(p / kg, decimals: 2), unit: "W/kg")) }
        }
        if let np = st.weightedPower, sport == .bike { out.append(KeyFigure(id: "np", label: "Weighted power", value: w(np), unit: "W")) }
        if let mp = st.maxPower { out.append(KeyFigure(id: "maxPower", label: "Max power", value: w(mp), unit: "W")) }
        if let ftp, ftp > 0, let np = st.weightedPower {
            out.append(KeyFigure(id: "if", label: "Intensity", value: Format.number(np / ftp, decimals: 2), context: "IF vs FTP \(Format.number(ftp)) W"))
        }
        if let wk = st.workKj, wk > 0 { out.append(KeyFigure(id: "work", label: "Work", value: w(wk), unit: "kJ")) }
        if let hr = st.avgHr { out.append(KeyFigure(id: "avgHr", label: "Avg HR", value: w(hr), unit: "bpm")) }
        if let hr = st.maxHr { out.append(KeyFigure(id: "maxHr", label: "Max HR", value: w(hr), unit: "bpm")) }
        if let c = st.avgCadence { out.append(KeyFigure(id: "cad", label: "Avg cadence", value: w(c), unit: cadUnit)) }
        if let c = st.maxCadence { out.append(KeyFigure(id: "maxCad", label: "Max cadence", value: w(c), unit: cadUnit)) }
        let eu = imperial ? "ft" : "m"
        func elev(_ m: Double) -> Double { imperial ? m / Format.metresPerFoot : m }
        if let g = st.elevationGain, g > 0 { out.append(KeyFigure(id: "gain", label: "Elevation gain", value: w(elev(g)), unit: eu)) }
        if let l = st.elevationLoss, l > 0 { out.append(KeyFigure(id: "loss", label: "Elevation loss", value: w(elev(l)), unit: eu)) }
        if let dc = st.decouplingPct {
            out.append(KeyFigure(id: "decoupling", label: "Decoupling", value: Format.signed(dc, decimals: 1).replacingOccurrences(of: "+", with: ""),
                                 unit: "%", context: "under 5 % reads as aerobically steady"))
        }
        return out
    }

    /// Parses a typed time: "1:05:30", "12:30" (m:ss), "90s", "15m", "90" (seconds). nil when invalid.
    public static func parseTime(_ text: String) -> Double? {
        let s = text.trimmingCharacters(in: .whitespaces).lowercased()
        guard !s.isEmpty else { return nil }
        if s.contains(":") {
            let parts = s.split(separator: ":", omittingEmptySubsequences: false).map { Double($0) }
            guard parts.allSatisfy({ $0 != nil && $0! >= 0 }), (2...3).contains(parts.count) else { return nil }
            let v = parts.map { $0! }
            if v.count == 2 { return v[1] < 60 ? v[0] * 60 + v[1] : nil }
            return v[1] < 60 && v[2] < 60 ? v[0] * 3600 + v[1] * 60 + v[2] : nil
        }
        let units: [(String, Double)] = [("h", 3600), ("m", 60), ("s", 1)]
        for (suffix, k) in units where s.hasSuffix(suffix) {
            guard let v = Double(s.dropLast().trimmingCharacters(in: .whitespaces)), v >= 0 else { return nil }
            return v * k
        }
        guard let v = Double(s), v >= 0 else { return nil }
        return v
    }

    /// A typed range committed: clamped to the recording; nil = the whole activity (or too short).
    /// Only an exact lap span (within 0.5 s) reads as the lap.
    public static func typedRange(from: Double, to: Double, endSec: Double) -> ChartSpan? {
        let lo = max(0, min(from, to)), hi = min(endSec, max(from, to))
        if hi - lo < 1 { return nil }
        if lo <= 0.5 && hi >= endSec - 0.5 { return nil }
        return ChartSpan(startSec: lo, endSec: hi)
    }

    /// What a hold-and-drag on a chart selects. Same clamping as a typed range, but a drag under a
    /// second is not a selection: it leaves the current one alone instead of clearing it.
    public static func draggedRange(from: Double, to: Double, endSec: Double) -> DraggedRange {
        let lo = max(0, min(from, to)), hi = min(endSec, max(from, to))
        if hi - lo < 1 { return .tooShort }
        return typedRange(from: lo, to: hi, endSec: endSec).map(DraggedRange.span) ?? .wholeActivity
    }
}

/// The result of dragging a range on a chart (`RangeFiguresModel.draggedRange`).
public enum DraggedRange: Hashable, Sendable {
    case span(ChartSpan)
    case wholeActivity
    case tooShort
}

// MARK: - Laps table

public struct LapColumn: Hashable, Sendable, Identifiable {
    public var id: String
    /// "Pace"
    public var title: String
    /// "/km" — shown under the title; empty when none
    public var unit: String
    /// a secondary column (maxima, W/kg, calories): quieter cells
    public var isSecondary: Bool
}

public struct LapTableRow: Hashable, Sendable, Identifiable {
    /// position in the lap set; footer rows are negative
    public var id: Int
    /// "3"; footers "Work avg (4)", "Total"
    public var name: String
    /// "Work" / "Easy" / nil
    public var kindText: String?
    public var kind: LapKind
    /// one per column after the name column
    public var cells: [String]
    /// the lap's span (nil for footers)
    public var span: ChartSpan?
    public var accessibilityText: String
}

public struct LapsTableModel: Hashable, Sendable {
    /// "Lap", "Km", "Interval" — the name column
    public var nameTitle: String
    public var columns: [LapColumn]
    public var rows: [LapTableRow]
    /// "Work avg (4)", "Total"
    public var footers: [LapTableRow]
    /// section title: "Laps", "Intervals", "Km splits"
    public var title: String
    /// "10 laps · tap a row to see it on the chart"
    public var description: String

    public init?(set: LapSet, detail d: ActivityDetail, units u: UnitSystem) {
        guard set.isUsable else { return nil }
        let laps = set.laps
        let sport = d.sport
        let pace = Format.usesPace(sport)
        let imperial = u == .imperial
        let kmish = sport != .row && sport != .swim
        let ftp: Double? = sport == .bike ? d.thresholdsUsed.ftp : (sport == .row ? d.thresholdsUsed.rowThresholdW : nil)
        let kg = d.thresholdsUsed.weightKg
        func any(_ f: (Lap) -> Double?) -> Bool { laps.contains { (f($0) ?? 0) != 0 } }
        let dash = Format.placeholder
        func num(_ v: Double?, _ dec: Int = 0) -> String { v.map { Format.number($0, decimals: dec) } ?? dash }
        func speedText(_ mps: Double?) -> String {
            guard let mps, mps > 0 else { return dash }
            return pace ? Format.paceParts(mps, sport: sport, units: u).value : Format.speedParts(mps, units: u).value
        }
        let speedUnit = pace ? Format.paceBasis(sport: sport, units: u).label : (imperial ? "mph" : "km/h")
        let eu = imperial ? "ft" : "m"
        func elev(_ m: Double) -> Double { imperial ? m / Format.metresPerFoot : m }

        typealias Col = (col: LapColumn, cell: (Lap) -> String)
        var cols: [Col] = []
        func add(_ id: String, _ title: String, _ unit: String = "", secondary: Bool = false, _ cell: @escaping (Lap) -> String) {
            cols.append((LapColumn(id: id, title: title, unit: unit, isSecondary: secondary), cell))
        }
        add("time", "Time") { l in
            Format.duration((l.movingSec ?? 0) > 0 && l.movingSec! < l.durationSec - 5 ? l.movingSec! : l.durationSec, style: .hms)
        }
        if any(\.distanceM) {
            add("dist", "Distance", kmish ? (imperial ? "mi" : "km") : "m") { l in
                guard let m = l.distanceM, m > 0 else { return dash }
                return kmish ? Format.number(m / (imperial ? Format.metresPerMile : 1000), decimals: 2) : Format.number(m)
            }
        }
        if any(\.avgSpeedMps) { add("pace", pace ? (sport == .row ? "Split" : "Pace") : "Speed", speedUnit) { speedText($0.avgSpeedMps) } }
        if any(\.maxSpeedMps) {
            add("maxs", pace ? (sport == .row ? "Best split" : "Best pace") : "Max speed", speedUnit, secondary: true) { speedText($0.maxSpeedMps) }
        }
        if any(\.avgPower) { add("pw", "Power", "W") { num($0.avgPower) } }
        if any(\.weightedPower) && sport == .bike { add("np", "Weighted", "W") { num($0.weightedPower) } }
        if let ftp, ftp > 0, laps.contains(where: { ($0.weightedPower ?? $0.avgPower) != nil }) {
            add("if", "IF") { l in (l.weightedPower ?? l.avgPower).map { Format.number($0 / ftp, decimals: 2) } ?? dash }
        }
        if let kg, kg > 0, any(\.avgPower) { add("wkg", "W/kg", secondary: true) { l in l.avgPower.map { Format.number($0 / kg, decimals: 2) } ?? dash } }
        if any(\.maxPower) { add("maxp", "Max power", "W", secondary: true) { num($0.maxPower) } }
        if any(\.avgHr) { add("hr", "Avg HR", "bpm") { num($0.avgHr) } }
        if any(\.maxHr) { add("maxhr", "Max HR", "bpm", secondary: true) { num($0.maxHr) } }
        if any(\.avgCadence) { add("cad", sport == .swim || sport == .row ? "Rate" : "Cadence", sport == .bike ? "rpm" : "spm") { num($0.avgCadence) } }
        if any(\.maxCadence) { add("maxcad", "Max cad.", sport == .bike ? "rpm" : "spm", secondary: true) { num($0.maxCadence) } }
        if any(\.strokes) && sport == .row { add("strokes", "Strokes", secondary: true) { num($0.strokes) } }
        if sport == .swim && any(\.swolf) { add("swolf", "SWOLF") { num($0.swolf) } }
        if any(\.elevationGainM) || any(\.elevationLossM) {
            add("elev", "Elev.", eu) { l in
                let g = elev(l.elevationGainM ?? 0), s = elev(l.elevationLossM ?? 0)
                if g.rounded() == 0 && s.rounded() == 0 { return dash }
                return "+\(Format.number(g)) / \(Format.minus)\(Format.number(s))"
            }
        }
        if any(\.avgGroundContactMs) { add("gct", "Contact", "ms") { num($0.avgGroundContactMs) } }
        if any(\.avgVerticalOscillationCm) {
            add("vo", "Vert. osc.", imperial ? "in" : "cm") { l in l.avgVerticalOscillationCm.map { Format.number(imperial ? $0 / 2.54 : $0, decimals: 1) } ?? dash }
        }
        if any(\.avgVerticalRatioPct) { add("vr", "Vert. ratio", "%") { num($0.avgVerticalRatioPct, 1) } }
        if any(\.avgStrideLengthM) {
            add("stride", "Stride", imperial ? "ft" : "m") { l in l.avgStrideLengthM.map { Format.number(imperial ? $0 * 3.28084 : $0, decimals: 2) } ?? dash }
        }
        if any(\.calories) { add("kcal", "Calories", "kcal", secondary: true) { num($0.calories) } }
        if any(\.avgTempC) {
            add("temp", "Temp", imperial ? "°F" : "°C", secondary: true) { l in l.avgTempC.map { Format.number(imperial ? $0 * 9 / 5 + 32 : $0) } ?? dash }
        }

        nameTitle = set.noun
        columns = cols.map(\.col)
        rows = laps.enumerated().map { i, l in
            let kind = set.kind(at: i)
            let cells = cols.map { $0.cell(l) }
            var spoken = set.name(at: i)
            if let k = kind.label { spoken += ", \(k.lowercased())" }
            spoken += ", " + zip(cols, cells).filter { $0.1 != dash }.map { "\($0.0.col.title) \($0.1)\($0.0.col.unit.isEmpty ? "" : " " + $0.0.col.unit)" }
                .joined(separator: ", ")
            return LapTableRow(id: i, name: "\(i + 1)", kindText: kind.label, kind: kind, cells: cells, span: l.span, accessibilityText: spoken)
        }
        let work = laps.indices.filter { set.kind(at: $0) == .work }.map { laps[$0] }
        var foot: [LapTableRow] = []
        func footer(_ id: Int, _ name: String, _ lap: Lap) -> LapTableRow {
            let cells = cols.map { $0.col.id == "np" ? dash : $0.cell(lap) }
            return LapTableRow(id: id, name: name, kindText: nil, kind: .steady, cells: cells, span: nil,
                               accessibilityText: name + ", " + zip(cols, cells).filter { $0.1 != dash }.map { "\($0.0.col.title) \($0.1)" }.joined(separator: ", "))
        }
        if work.count >= 2 { foot.append(footer(-1, "Work avg (\(work.count))", LapSets.summarize(work, mean: true))) }
        foot.append(footer(-2, "Total", LapSets.summarize(laps, mean: false)))
        footers = foot

        let what = set.pluralNoun
        switch set.mode {
        case .laps: title = "Laps"
        case .intervals: title = set.options.count > 1 ? "Laps" : "Intervals"
        case .splits: title = set.options.count > 1 ? "Laps" : (set.splitsTitle ?? "Splits")
        }
        var desc = "\(laps.count) \(what)"
        if set.mode != .laps && d.laps.isEmpty { desc += " (no device laps recorded)" }
        if set.mode == .intervals { desc += ", \(work.count) work, detected from the recording" }
        desc += ". "
        if set.kinds.contains(.work) { desc += "Recoveries are dimmed. " }
        desc += "Tap a row to see it on the chart."
        description = desc
    }
}
