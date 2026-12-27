import XCTest
@testable import CadenceKit

/// Synthetic 1 Hz streams for the analysis tests.
enum Synth {
    /// Builds streams from (seconds, power W, speed m/s) blocks; HR follows power loosely.
    static func streams(_ blocks: [(sec: Int, power: Double?, speed: Double)], altitude: ((Int) -> Double)? = nil) -> ActivityStreams {
        var t: [Double] = [], p: [Double?] = [], v: [Double?] = [], d: [Double?] = [], hr: [Double?] = [], alt: [Double?] = []
        var dist = 0.0
        var i = 0
        for b in blocks {
            for _ in 0..<b.sec {
                t.append(Double(i))
                p.append(b.power)
                v.append(b.speed)
                d.append(dist)
                dist += b.speed
                hr.append(100 + (b.power ?? b.speed * 30) / 4)
                alt.append(altitude?(i))
                i += 1
            }
        }
        return ActivityStreams(t: t, hr: hr, power: p.contains { $0 != nil } ? p : nil, speed: v, cadence: nil,
                               altitude: altitude == nil ? nil : alt, distance: d, grade: nil, temp: nil, lat: nil, lng: nil)
    }

    static func detail(sport: Sport, laps: [Lap] = [], ftp: Double? = 280, runThreshold: Double? = 4.0, distance: Double? = nil,
                       weightKg: Double? = 70, structure: Bool = false) throws -> ActivityDetail {
        var obj: [String: Any] = [
            "id": "act_t", "source": "garmin", "startedAt": "2026-11-20T07:00:00.000Z", "utcOffsetMin": 60,
            "localDate": "2026-11-20", "sport": sport.rawValue, "title": "Test", "durationSec": 3600, "movingSec": 3600,
            "load": 80, "loadSource": "power", "intensityAuto": "tempo", "intensity": "tempo", "isKey": false, "tags": [],
            "hasStreams": true, "createdAt": "2026-11-20T09:00:00.000Z", "updatedAt": "2026-11-20T09:00:00.000Z",
            "zones": [:], "peaks": [:],
        ]
        var th: [String: Any] = [:]
        if let ftp { th["ftp"] = ftp }
        if let runThreshold { th["runThresholdMps"] = runThreshold }
        if let weightKg { th["weightKg"] = weightKg }
        obj["thresholdsUsed"] = th
        if let distance { obj["distanceM"] = distance }
        let lapData = try JSONEncoder().encode(laps)
        obj["laps"] = try JSONSerialization.jsonObject(with: lapData)
        if structure {
            obj["plannedWorkout"] = try JSONSerialization.jsonObject(with: Fixtures.data("workout_structured"))
        }
        return try JSONDecoder().decode(ActivityDetail.self, from: JSONSerialization.data(withJSONObject: obj))
    }

    static func lap(_ i: Int, _ start: Double, _ dur: Double, power: Double? = nil, speed: Double? = nil, hr: Double? = nil,
                    dist: Double? = nil, rest: Bool? = nil) -> Lap {
        Lap(index: i, startSec: start, durationSec: dur, distanceM: dist, avgHr: hr, avgPower: power, avgSpeedMps: speed, isRest: rest)
    }
}

final class IntervalDetectionTests: XCTestCase {
    /// 10′ warm-up, 4 × (3′ hard, 2′ easy), 10′ cool-down.
    private func repsRide() -> ActivityStreams {
        var blocks: [(sec: Int, power: Double?, speed: Double)] = [(600, 170, 8)]
        for _ in 0..<4 { blocks += [(180, 300, 10), (120, 130, 7)] }
        blocks.append((600, 160, 8))
        return Synth.streams(blocks)
    }

    func testFindsFourRepsWithRecoveries() {
        let s = repsRide()
        let found = IntervalDetection.detect(t: s.t, values: s.power!, options: .init(threshold: 280))
        let work = found.filter { $0.kind == .work }
        XCTAssertEqual(work.count, 4)
        for (k, w) in work.enumerated() {
            let expected = 600.0 + Double(k) * 300
            XCTAssertEqual(w.startSec, expected, accuracy: 6, "rep \(k + 1) start")
            XCTAssertEqual(w.endSec - w.startSec, 180, accuracy: 10, "rep \(k + 1) length")
        }
        XCTAssertEqual(found.filter { $0.kind == .rest }.count, 3, "recoveries between reps")
        XCTAssertEqual(found.first?.kind, .steady, "warm-up stays steady")
        XCTAssertEqual(found.first?.startSec, 0)
        XCTAssertEqual(found.last?.endSec, s.t.last)
    }

    func testRunRepsWithoutThreshold() {
        var blocks: [(sec: Int, power: Double?, speed: Double)] = [(600, nil, 2.8)]
        for _ in 0..<5 { blocks += [(240, nil, 4.3), (90, nil, 2.6)] }
        blocks.append((400, nil, 2.8))
        let s = Synth.streams(blocks)
        let found = IntervalDetection.detect(t: s.t, values: s.speed!, options: .init(thresholdFraction: 0.88))
        XCTAssertEqual(found.filter { $0.kind == .work }.count, 5)
    }

    func testSteadySessionIsNotIntervals() {
        let s = Synth.streams([(3600, 200, 9)])
        XCTAssertTrue(IntervalDetection.detect(t: s.t, values: s.power!, options: .init(threshold: 280)).isEmpty)
        let short = Synth.streams([(60, 300, 9)])
        XCTAssertTrue(IntervalDetection.detect(t: short.t, values: short.power!).isEmpty, "under 2 minutes")
    }

    func testOneLongTempoBlockWithoutThresholdIsSteady() {
        let s = Synth.streams([(300, 150, 8), (2400, 250, 9), (300, 150, 8)])
        XCTAssertTrue(IntervalDetection.detect(t: s.t, values: s.power!).isEmpty)
    }
}

final class StreamStatsTests: XCTestCase {
    func testRangeStats() {
        let s = Synth.streams([(100, 200, 5), (100, 300, 10)], altitude: { i in i < 100 ? Double(i) : Double(200 - i) })
        let st = StreamStats.compute(s, startSec: 0, endSec: 99)
        XCTAssertEqual(st.avgPower!, 200, accuracy: 0.01)
        XCTAssertEqual(st.weightedPower!, 200, accuracy: 0.01, "constant power: NP = power")
        XCTAssertEqual(st.maxPower, 200)
        XCTAssertEqual(st.distanceM!, 495, accuracy: 0.01)
        XCTAssertEqual(st.workKj!, 19.8, accuracy: 0.01)
        XCTAssertEqual(st.elevationGain!, 99, accuracy: 0.01)
        XCTAssertEqual(st.elevationLoss!, 0, accuracy: 0.01)
        let all = StreamStats.compute(s, startSec: 0, endSec: 199)
        XCTAssertEqual(all.maxPower, 300)
        XCTAssertEqual(all.maxSpeed, 10)
        XCTAssertGreaterThan(all.elevationLoss!, 90)
        XCTAssertNil(all.decouplingPct, "under 10 minutes")
    }

    func testDecoupling() {
        XCTAssertEqual(StreamStats.decoupling(output: [200, 200, 200, 200], hr: [140, 140, 140, 140])!, 0, accuracy: 1e-9)
        // same output, HR drifts up 10 % → output per beat drops ≈ 9.1 %
        XCTAssertEqual(StreamStats.decoupling(output: [200, 200, 200, 200], hr: [140, 140, 154, 154])!, 9.09, accuracy: 0.01)
        XCTAssertNil(StreamStats.decoupling(output: [200], hr: [140]))
    }

    func testWPrimeBalance() {
        let w = StreamStats.wPrimeBalance([200, 400, 400, nil, 100], cp: 250, wPrime: 20000)
        XCTAssertEqual(w[0], 20000, accuracy: 1e-9, "below CP from full stays full")
        XCTAssertEqual(w[1], 19850, accuracy: 1e-9)
        XCTAssertEqual(w[2], 19700, accuracy: 1e-9)
        XCTAssertGreaterThan(w[3], w[2], "recovers below CP")
        XCTAssertLessThanOrEqual(w[4], 20000)
    }

    func testSliceAndSpan() {
        let s = Synth.streams([(300, 200, 5)])
        let cut = s.slice(ChartSpan(startSec: 100, endSec: 200))
        XCTAssertEqual(cut.t.first, 100)
        XCTAssertEqual(cut.t.last, 200)
        XCTAssertEqual(cut.power?.count, cut.t.count)
        let a = ChartSpan(startSec: 10, endSec: 70)
        XCTAssertTrue(a.matches(ChartSpan(startSec: 11, endSec: 69)))
        XCTAssertFalse(a.matches(ChartSpan(startSec: 12, endSec: 70)))
        XCTAssertEqual(ChartSpan(startSec: 70, endSec: 10), a, "start/end are ordered")
    }

    func testCPModelRules() {
        XCTAssertNil(CPModel(CriticalPowerEstimate(cp: 260, wPrime: 4000, r2: 0.9, valid: true, reason: nil)), "W′ < 5 kJ")
        XCTAssertNil(CPModel(CriticalPowerEstimate(cp: 260, wPrime: 18000, r2: 0.9, valid: false, reason: nil)))
        XCTAssertEqual(CPModel(CriticalPowerEstimate(cp: 260, wPrime: 18000, r2: 0.9, valid: true, reason: nil))?.cp, 260)
    }
}

final class LapSetTests: XCTestCase {
    func testSplitsKeepTheTrailingPart() {
        // 2600 s at 4 m/s = 10.4 km
        let s = Synth.streams([(2600, nil, 4)])
        let splits = LapSets.computeSplits(s, meters: 1000)
        XCTAssertEqual(splits.count, 11)
        XCTAssertEqual(splits[0].durationSec, 250, accuracy: 1)
        XCTAssertEqual(splits[0].distanceM!, 1000, accuracy: 4)
        XCTAssertEqual(splits[0].avgSpeedMps!, 4, accuracy: 0.05)
        XCTAssertEqual(splits.last!.distanceM!, 396, accuracy: 8, "trailing partial split")
        XCTAssertEqual(splits.map(\.index), Array(0..<11))
        XCTAssertEqual(LapSets.splitUnit(sport: .run, units: .imperial)?.noun, "Mile")
        XCTAssertEqual(LapSets.splitUnit(sport: .bike, units: .metric)?.meters, 5000)
        XCTAssertNil(LapSets.splitUnit(sport: .swim, units: .metric))
    }

    func testWorkRestTwoClusters() {
        let laps = [Synth.lap(0, 0, 600, power: 170), Synth.lap(1, 600, 480, power: 300), Synth.lap(2, 1080, 120, power: 130),
                    Synth.lap(3, 1200, 480, power: 305), Synth.lap(4, 1680, 120, power: 125), Synth.lap(5, 1800, 480, power: 298),
                    Synth.lap(6, 2280, 180, power: 140), Synth.lap(7, 2460, 600, power: 160)]
        XCTAssertEqual(LapSets.workRest(laps, sport: .bike), [.steady, .work, .rest, .work, .rest, .work, .rest, .steady])
        // flat session: everything steady
        let flat = laps.map { var l = $0; l.avgPower = 200; return l }
        XCTAssertTrue(LapSets.workRest(flat, sport: .bike).allSatisfy { $0 == .steady })
    }

    func testMakeOffersDeviceLapsSplitsAndIntervals() throws {
        var blocks: [(sec: Int, power: Double?, speed: Double)] = [(600, 170, 8)]
        for _ in 0..<4 { blocks += [(180, 300, 10), (120, 130, 7)] }
        blocks.append((600, 160, 8))
        let s = Synth.streams(blocks)
        let laps = [Synth.lap(0, 0, 1200, power: 220), Synth.lap(1, 1200, 1199, power: 200)]
        let d = try Synth.detail(sport: .bike, laps: laps, distance: 22_000)
        let set = LapSets.make(d, streams: s, units: .metric)
        XCTAssertEqual(set.mode, .laps)
        XCTAssertEqual(set.options.map(\.mode), [.laps, .splits, .intervals])
        XCTAssertEqual(set.options[0].label, "Device laps (2)")
        XCTAssertEqual(set.options[2].label, "Intervals (4 work)")
        let intervals = LapSets.make(d, streams: s, units: .metric, preferred: .intervals)
        XCTAssertEqual(intervals.noun, "Interval")
        XCTAssertEqual(intervals.kinds.filter { $0 == .work }.count, 4)
        XCTAssertEqual(intervals.laps.count, intervals.kinds.count)
        let splits = LapSets.make(d, streams: s, units: .metric, preferred: .splits)
        XCTAssertEqual(splits.noun, "Split")
        XCTAssertGreaterThan(splits.laps.count, 3)

        // no device laps: starts on the detected intervals
        let bare = try Synth.detail(sport: .bike, laps: [], distance: 22_000)
        XCTAssertEqual(LapSets.make(bare, streams: s, units: .metric).mode, .intervals)
        // an unavailable preference falls back
        XCTAssertEqual(LapSets.make(bare, streams: s, units: .metric, preferred: .laps).mode, .intervals)
    }

    func testPositionsAndNames() {
        let set = LapSet(mode: .laps, laps: [Synth.lap(0, 0, 60), Synth.lap(1, 60, 60), Synth.lap(2, 120, 60)],
                         kinds: [.steady, .work, .rest], noun: "Lap", options: [], splitsTitle: nil)
        XCTAssertEqual(set.position(matching: ChartSpan(startSec: 60.4, endSec: 120.6)), 1)
        XCTAssertNil(set.position(matching: ChartSpan(startSec: 63, endSec: 120)))
        XCTAssertEqual(set.position(containing: 130), 2)
        XCTAssertNil(set.position(containing: 500))
        XCTAssertEqual(set.name(at: 1), "Lap 2")
        XCTAssertEqual(set.kind(at: 9), .steady)
        XCTAssertEqual(set.pluralNoun, "laps")
    }

    func testSummarize() {
        let laps = [Synth.lap(0, 0, 100, power: 200, hr: 140, dist: 1000), Synth.lap(1, 100, 300, power: 300, hr: 160, dist: 3000)]
        let total = LapSets.summarize(laps, mean: false)
        XCTAssertEqual(total.durationSec, 400)
        XCTAssertEqual(total.distanceM, 4000)
        XCTAssertEqual(total.avgPower, 275, "time-weighted")
        XCTAssertEqual(total.avgHr, 155)
        XCTAssertEqual(total.avgSpeedMps!, 10, accuracy: 1e-9)
        let mean = LapSets.summarize(laps, mean: true)
        XCTAssertEqual(mean.durationSec, 200)
        XCTAssertEqual(mean.distanceM, 2000)
    }
}

final class LapStripAndFiguresTests: XCTestCase {
    private func set() -> LapSet {
        LapSet(mode: .laps,
               laps: [Synth.lap(0, 0, 600, power: 170, hr: 120, dist: 5000), Synth.lap(1, 600, 480, power: 300, speed: 10, hr: 160, dist: 4800),
                      Synth.lap(2, 1080, 120, power: 130, hr: 140, dist: 800)],
               kinds: [.steady, .work, .rest], noun: "Lap", options: [], splitsTitle: nil)
    }

    func testStripHeightsAndZones() {
        let strip = LapStripModel(set: set(), power: 280, speedMps: nil)
        XCTAssertEqual(strip.bars.count, 3)
        XCTAssertEqual(strip.bars[1].height, 1, accuracy: 1e-9, "the hardest lap fills the strip")
        XCTAssertEqual(strip.bars[2].height, 0.28, accuracy: 1e-9, "the easiest lap is the floor")
        XCTAssertEqual(strip.bars[1].level, 5, "300 / 280 = 107 % → zone 5")
        XCTAssertEqual(strip.bars[2].level, 1)
        XCTAssertEqual(strip.bars[1].kind, .work)
        XCTAssertNil(LapStripModel(set: set(), power: nil, speedMps: nil).bars[0].level, "neutral without a threshold")
        XCTAssertEqual(strip.bar(at: 700), 1)
        XCTAssertEqual(strip.bar(at: -5), 0)
        XCTAssertEqual(strip.bar(at: 9999), 2)
        XCTAssertEqual(LapZones.level(0.5), 1)
        XCTAssertEqual(LapZones.level(0.9), 4)
        XCTAssertEqual(LapZones.level(2), 7)
    }

    func testLapBar() {
        let bar = LapBarModel(set: set(), position: 1, sport: .bike, units: .metric)
        XCTAssertEqual(bar.name, "Lap 2")
        XCTAssertEqual(bar.countText, " of 3")
        XCTAssertEqual(bar.kindText, "Work")
        XCTAssertEqual(bar.figures.map(\.text), ["8:00", "4.80\u{202F}km", "36.0\u{202F}km/h", "300\u{202F}W", "160\u{202F}bpm"])
        XCTAssertTrue(bar.canStepBack)
        XCTAssertTrue(bar.canStepForward)
        XCTAssertFalse(LapBarModel(set: set(), position: 2, sport: .bike, units: .metric).canStepForward)
        XCTAssertEqual(LapBarModel.hint(set()), "3 laps \u{00B7} tap or slide along the bars")
        var lap = set().laps[1]
        lap.maxPower = 420
        XCTAssertEqual(LapBarModel.figures(lap, sport: .bike, units: .metric)[3].unit, "W (max 420)")
        let swim = Synth.lap(0, 0, 90, speed: 1.1, dist: 100)
        XCTAssertEqual(LapBarModel.figures(swim, sport: .swim, units: .metric)[1].text, "100\u{202F}m")
        XCTAssertEqual(LapBarModel.figures(swim, sport: .swim, units: .metric)[2].text, "1:31\u{202F}/100m")
    }

    func testRangeFigures() throws {
        let s = Synth.streams([(600, 170, 8.33), (480, 300, 10), (120, 130, 6.67)])
        let d = try Synth.detail(sport: .bike, laps: set().laps, distance: 10_600)
        let whole = RangeFiguresModel(detail: d, streams: s, set: set(), selection: nil, units: .metric)
        XCTAssertEqual(whole.title, "Whole activity")
        XCTAssertTrue(whole.isWholeActivity)
        XCTAssertEqual(whole.figures.first { $0.id == "duration" }?.value, "1:00:00", "the activity's moving time")
        XCTAssertEqual(whole.figures.first { $0.id == "distance" }?.value, "10.60", "the activity's distance")
        XCTAssertEqual(whole.toText, "20:00")

        let lap = RangeFiguresModel(detail: d, streams: s, set: set(), selection: ChartSpan(startSec: 600, endSec: 1080), units: .metric)
        XCTAssertEqual(lap.title, "Lap 2")
        XCTAssertEqual(lap.lapPosition, 1)
        XCTAssertEqual(lap.figures.first { $0.id == "avgPower" }?.value, "300")
        XCTAssertEqual(lap.figures.first { $0.id == "wkg" }?.value, "4.29")
        XCTAssertEqual(lap.figures.first { $0.id == "if" }?.value, "1.07")
        XCTAssertEqual(lap.fromText, "10:00")

        let free = RangeFiguresModel(detail: d, streams: s, set: set(), selection: ChartSpan(startSec: 650, endSec: 700), units: .metric)
        XCTAssertEqual(free.title, "Selection")
        XCTAssertNil(free.lapPosition)
        XCTAssertEqual(free.figures.first { $0.id == "avgPower" }?.value, "300")
    }

    func testTypedTimes() {
        XCTAssertEqual(RangeFiguresModel.parseTime("1:05:30"), 3930)
        XCTAssertEqual(RangeFiguresModel.parseTime("12:30"), 750)
        XCTAssertEqual(RangeFiguresModel.parseTime("90s"), 90)
        XCTAssertEqual(RangeFiguresModel.parseTime("15m"), 900)
        XCTAssertEqual(RangeFiguresModel.parseTime(" 45 "), 45)
        XCTAssertNil(RangeFiguresModel.parseTime("12:75"))
        XCTAssertNil(RangeFiguresModel.parseTime("abc"))
        XCTAssertNil(RangeFiguresModel.typedRange(from: 0, to: 1000, endSec: 1000), "the whole activity")
        XCTAssertNil(RangeFiguresModel.typedRange(from: 10, to: 10.5, endSec: 1000), "too short")
        XCTAssertEqual(RangeFiguresModel.typedRange(from: 300, to: 100, endSec: 1000), ChartSpan(startSec: 100, endSec: 300))
        XCTAssertEqual(RangeFiguresModel.typedRange(from: 100, to: 5000, endSec: 1000)?.endSec, 1000, "clamped")
    }

    func testDraggedRange() {
        func drag(_ a: Double, _ b: Double) -> DraggedRange { RangeFiguresModel.draggedRange(from: a, to: b, endSec: 1000) }
        XCTAssertEqual(drag(100, 300), .span(ChartSpan(startSec: 100, endSec: 300)))
        XCTAssertEqual(drag(300, 100), .span(ChartSpan(startSec: 100, endSec: 300)), "dragged right to left")
        XCTAssertEqual(drag(900, 1400), .span(ChartSpan(startSec: 900, endSec: 1000)), "clamped to the recording")
        XCTAssertEqual(drag(0, 1000), .wholeActivity)
        XCTAssertEqual(drag(500, 500.6), .tooShort, "a hold without a real drag keeps the current selection")
    }

    func testLapsTable() throws {
        let d = try Synth.detail(sport: .bike, laps: set().laps)
        var laps = set()
        laps.laps[1].maxPower = 420
        let t = try XCTUnwrap(LapsTableModel(set: laps, detail: d, units: .metric))
        XCTAssertEqual(t.nameTitle, "Lap")
        XCTAssertEqual(t.title, "Laps")
        let ids = t.columns.map(\.id)
        XCTAssertEqual(Array(ids.prefix(3)), ["time", "dist", "pace"])
        XCTAssertTrue(ids.contains("if"))
        XCTAssertTrue(ids.contains("wkg"))
        XCTAssertTrue(ids.contains("maxp"))
        XCTAssertTrue(t.rows.allSatisfy { $0.cells.count == t.columns.count })
        let ifCol = try XCTUnwrap(ids.firstIndex(of: "if"))
        XCTAssertEqual(t.rows[1].cells[ifCol], "1.07")
        XCTAssertEqual(t.rows[1].kindText, "Work")
        XCTAssertEqual(t.rows[2].kindText, "Easy")
        XCTAssertEqual(t.rows[1].span, ChartSpan(startSec: 600, endSec: 1080))
        XCTAssertEqual(t.footers.map(\.name), ["Total"], "one work lap: no work average")
        XCTAssertTrue(t.description.contains("Recoveries are dimmed"))
        XCTAssertNil(LapsTableModel(set: .empty, detail: d, units: .metric))
    }
}

final class ChartOverlayTests: XCTestCase {
    func testTargetBandsAndZones() throws {
        let s = Synth.streams([(600, 170, 8.33), (600, 240, 10), (600, 150, 8)])
        let chart = StreamChartModel(streams: s, sport: .bike, units: .metric)
        let json = """
        {"version":2,"workoutId":"w","activityId":"a","method":"laps","confidence":"high","score":90,"state":"on_target",
         "summary":"ok","counts":{"planned":2,"onTarget":2,"over":0,"under":0,"skipped":0,"extra":0},
         "planned":{},"actual":{},
         "steps":[
          {"label":"Tempo","verdict":"on_target","planned":{"measure":"time","durationSec":600,
             "target":{"metric":"power","plannedLow":230,"plannedHigh":250}},
           "actual":{"startSec":600,"endSec":1200}},
          {"label":"Ramp","verdict":"on_target","planned":{"measure":"time","durationSec":600,
             "target":{"metric":"power","plannedLow":140,"plannedHigh":160,"from":120,"to":180}},
           "actual":{"startSec":1200,"endSec":1799}},
          {"label":"Skipped","verdict":"skipped","planned":{"measure":"time","durationSec":60,
             "target":{"metric":"hr","plannedLow":140,"plannedHigh":150}}}
         ]}
        """
        let e = try JSONDecoder().decode(ExecutionAnalysis.self, from: Data(json.utf8))
        let bands = chart.targetBands(e)
        XCTAssertEqual(bands[.power]?.count, 2)
        let tempo = try XCTUnwrap(bands[.power]?.first)
        XCTAssertEqual(tempo.startSec, 600)
        XCTAssertEqual(tempo.lowStart, 230)
        XCTAssertEqual(tempo.highEnd, 250)
        let ramp = try XCTUnwrap(bands[.power]?.last)
        XCTAssertEqual(ramp.lowStart, 110, "ramp from 120 ± 10")
        XCTAssertEqual(ramp.highEnd, 190)
        XCTAssertNil(bands[.heartRate], "a step without an actual span draws nothing")

        // zone shading: power zones from FTP 280
        let power = try XCTUnwrap(chart.primary)
        let shade = chart.zoneShading(power, bounds: [0.55, 0.75, 0.9, 1.05, 1.2, 1.5].map { $0 * 280 })
        XCTAssertFalse(shade.isEmpty)
        // 170 W = 61 % → z2, 240 W = 86 % → z3, 150 W = 54 % → z1
        XCTAssertTrue(Set([1, 2, 3]).isSubset(of: Set(shade.map(\.zone))))
        XCTAssertGreaterThan(Set(shade.map(\.series)).count, 1, "a new series at every zone change")
        XCTAssertEqual(StreamChartModel.zone(of: 240, bounds: [154, 210, 252]), 3)
        XCTAssertEqual(StreamChartModel.zone(of: 100, bounds: [154, 210, 252]), 1)

        let lapSet = LapSet(mode: .laps, laps: [Synth.lap(0, 0, 600), Synth.lap(1, 600, 600), Synth.lap(2, 1200, 599)],
                            kinds: [.steady, .work, .steady], noun: "Lap", options: [], splitsTitle: nil)
        XCTAssertEqual(chart.lapBoundaries(lapSet), [600, 1200])
    }

    func testPaceTrackPlotsNegativeAndConvertsBack() {
        let s = Synth.streams([(600, nil, 4)])
        let chart = StreamChartModel(streams: s, sport: .run, units: .metric)
        XCTAssertEqual(chart.plotted(.pace, native: 4)!, -250, accuracy: 1e-9)
        XCTAssertEqual(chart.native(.pace, plotted: -250)!, 4, accuracy: 1e-9)
        XCTAssertEqual(chart.trackMetric(for: .speed), .pace)
    }

    func testWBalTrackForRidesWithCP() throws {
        let s = Synth.streams([(300, 200, 9), (300, 400, 11), (300, 150, 8)])
        let chart = StreamChartModel(streams: s, sport: .bike, units: .metric, cpModel: CPModel(cp: 280, wPrime: 20000))
        let wbal = try XCTUnwrap(chart.tracks.first { $0.metric == .wbal })
        XCTAssertFalse(wbal.isPrimary)
        XCTAssertEqual(wbal.unit, "kJ")
        XCTAssertTrue(wbal.summary?.hasPrefix("lowest ") ?? false)
        XCTAssertNil(StreamChartModel(streams: s, sport: .bike, units: .metric).tracks.first { $0.metric == .wbal }, "no CP, no track")
        XCTAssertNil(StreamChartModel(streams: s, sport: .run, units: .metric, cpModel: CPModel(cp: 280, wPrime: 20000))
            .tracks.first { $0.metric == .wbal }, "rides only")
        let zoomed = StreamChartModel.zoomed(s, to: ChartSpan(startSec: 600, endSec: 899), sport: .bike, units: .metric,
                                             cpModel: CPModel(cp: 280, wPrime: 20000))
        XCTAssertEqual(zoomed.xDomain.lowerBound, 600)
        XCTAssertEqual(zoomed.readout(at: 700)?.timeText, "11:40", "zoomed labels keep the elapsed time")
        XCTAssertNotNil(zoomed.tracks.first { $0.metric == .wbal })
    }

    func testTimeTicksWithOrigin() {
        XCTAssertEqual(StreamChartModel.timeTicks(duration: 3600).map(\.label), ["0:15", "0:30", "0:45"])
        let zoomed = StreamChartModel.timeTicks(duration: 600, start: 1000, origin: 0)
        XCTAssertTrue(zoomed.allSatisfy { $0.value > 1000 && $0.value < 1600 })
        XCTAssertEqual(zoomed.first?.value, 1200)
        XCTAssertEqual(zoomed.first?.label, "0:20")
    }
}

final class SelectableRowsTests: XCTestCase {
    func testPeakRowsCarryTheirSpan() throws {
        let peaks = ActivityPeaks(power: [PeakPoint(durationSec: 5, value: 700, startSec: 2985),
                                          PeakPoint(durationSec: 60, value: 400, startSec: nil)])
        let rows = ActivityDetailModel.peakRows(peaks, sport: .bike, units: .metric)
        XCTAssertEqual(rows.count, 2)
        XCTAssertEqual(rows[0].span, ChartSpan(startSec: 2985, endSec: 2990))
        XCTAssertNil(rows[1].span, "no start, nothing to select")
        let efforts = ActivityDetailModel.effortRows([BestEffort(distanceM: 1000, timeSec: 240, startSec: 100)], sport: .run, units: .metric)
        XCTAssertEqual(efforts.first?.span, ChartSpan(startSec: 100, endSec: 340))
        XCTAssertNil(ActivityDetailModel.effortRows([BestEffort(distanceM: 1000, timeSec: 240)], sport: .run, units: .metric).first?.span)
    }

    func testExecutionStepRowsCarryTheirSpan() throws {
        let e = try Fixtures.decode(ExecutionAnalysis.self, "execution_doc_example")
        let m = try XCTUnwrap(ExecutionModel(e, sport: .run, units: .metric))
        for (row, step) in zip(m.steps, e.steps) {
            if step.verdict == .skipped || step.actual?.startSec == nil {
                XCTAssertNil(row.span)
            } else {
                XCTAssertEqual(row.span?.startSec, step.actual?.startSec)
                XCTAssertEqual(row.span?.endSec, step.actual?.endSec)
            }
        }
        XCTAssertTrue(m.steps.contains { $0.span != nil })
    }
}

final class GearAndExportTests: XCTestCase {
    func testGearDecodesAndPicker() throws {
        let all = try Fixtures.decode([GearSummary].self, "gear_list")
        let mine = try Fixtures.decode([GearSummary].self, "activity_gear")
        XCTAssertGreaterThanOrEqual(all.count, 2)
        XCTAssertTrue(all.allSatisfy { $0.kind != .unknown && $0.wear != .unknown })
        let m = GearPickerModel(sport: .run, assigned: mine, all: all, units: .metric)
        XCTAssertTrue(m.isVisible)
        XCTAssertEqual(m.label, mine.count > 1 ? "\(mine[0].name) +\(mine.count - 1)" : mine[0].name)
        XCTAssertEqual(m.options.first?.isOn, true, "the activity's gear first")
        XCTAssertEqual(m.symbol, "shoeprints.fill")

        let none = GearPickerModel(sport: .bike, assigned: [], all: all, units: .metric)
        XCTAssertEqual(none.label, "Add gear")
        XCTAssertTrue(none.options.prefix(2).contains { $0.kind == .bike }, "the sport's defaults rank first")
        XCTAssertNotEqual(none.options.last?.kind, .bike)
        XCTAssertFalse(GearPickerModel(sport: .strength, assigned: [], all: all, units: .metric).isVisible,
                       "no distance, nothing assigned: hidden")
        XCTAssertFalse(GearPickerModel(sport: .run, assigned: [], all: [], units: .metric).isVisible, "no gear at all")
    }

    func testGearEndpoints() {
        XCTAssertEqual(Endpoints.gear().path, "/api/gear")
        XCTAssertEqual(Endpoints.activityGear(activityId: "act_1").path, "/api/activities/act_1/gear")
        let link = Endpoints.linkGear(activityId: "act_1", gearId: "gear_2")
        XCTAssertEqual(link.method, .post)
        XCTAssertEqual(link.path, "/api/activities/act_1/gear/gear_2")
        XCTAssertEqual(Endpoints.unlinkGear(activityId: "act_1", gearId: "gear_2").method, .delete)
        XCTAssertEqual(Endpoints.fullStreams(activityId: "act_1").query, [])
        XCTAssertEqual(Endpoints.exportGPX(activityId: "act_1").path, "/api/activities/act_1/export.gpx")
        XCTAssertNil(Endpoints.exportGPX(activityId: "act_1").cacheKey)
    }

    func testDownloadFilename() {
        XCTAssertEqual(DownloadedFile.filename(contentDisposition: "attachment; filename=\"2026-11-12 Cruise intervals 4x8.gpx\""),
                       "2026-11-12 Cruise intervals 4x8.gpx")
        XCTAssertEqual(DownloadedFile.filename(contentDisposition: "attachment; filename=a/b.gpx; size=3"), "a-b.gpx")
        XCTAssertNil(DownloadedFile.filename(contentDisposition: "inline"))
        XCTAssertNil(DownloadedFile.filename(contentDisposition: nil))
    }

    func testExportGPXDownloadsRawBytes() async throws {
        let gpx = "<?xml version=\"1.0\"?><gpx/>"
        let t = MockTransport([MockTransport.Reply(status: 200, body: Data(gpx.utf8),
                                                   headers: ["Content-Type": "application/gpx+xml",
                                                             "Content-Disposition": "attachment; filename=\"2026-11-12 Run.gpx\""])])
        let store = InMemoryTokenStore()
        try store.save(DeviceCredentials(serverURL: URL(string: "https://h.example")!, token: "tok", deviceId: "d", deviceName: "p"))
        let client = APIClient(baseURL: URL(string: "https://h.example")!, tokenStore: store, transport: t)
        let file = try await client.exportGPX(activityId: "act_1")
        XCTAssertEqual(String(decoding: file.data, as: UTF8.self), gpx)
        XCTAssertEqual(file.filename, "2026-11-12 Run.gpx")
        XCTAssertEqual(t.lastRequest?.url?.path, "/api/activities/act_1/export.gpx")
        XCTAssertEqual(t.lastRequest?.value(forHTTPHeaderField: "Authorization"), "Bearer tok")
    }

    func testExportGPXNoRouteIsAServerError() async throws {
        let t = MockTransport([.json(404, #"{"error":{"code":"no_route","message":"This activity has no GPS track to export"}}"#)])
        let store = InMemoryTokenStore()
        try store.save(DeviceCredentials(serverURL: URL(string: "https://h.example")!, token: "tok", deviceId: "d", deviceName: "p"))
        let client = APIClient(baseURL: URL(string: "https://h.example")!, tokenStore: store, transport: t)
        do {
            _ = try await client.exportGPX(activityId: "act_1")
            XCTFail("expected no_route")
        } catch let e as APIError {
            XCTAssertEqual(e, .server(code: "no_route", message: "This activity has no GPS track to export", status: 404))
        }
    }
}
