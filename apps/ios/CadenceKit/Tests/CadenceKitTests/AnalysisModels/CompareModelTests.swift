import XCTest
@testable import CadenceKit

/// Compare two activities + "Compared with last time" (CompareModels.swift).
final class CompareModelTests: XCTestCase {
    private let ns = "\u{202F}"
    private let minus = "\u{2212}"

    // MARK: Delta

    func testDeltaTextDirectionAndImprovement() throws {
        let up = try XCTUnwrap(DeltaModel(value: 108, reference: 100, better: .higher))
        XCTAssertEqual(up.text, "+8%")
        XCTAssertEqual(up.direction, .up)
        XCTAssertEqual(up.isImprovement, true)
        XCTAssertEqual(up.accessibilityText, "up 8 percent, better")

        let down = try XCTUnwrap(DeltaModel(value: 92, reference: 100, better: .higher))
        XCTAssertEqual(down.text, "\(minus)8%")
        XCTAssertEqual(down.direction, .down)
        XCTAssertEqual(down.isImprovement, false)

        // lower is better (pace seconds): a drop is the improvement
        let faster = try XCTUnwrap(DeltaModel(value: 290, reference: 300, better: .lower))
        XCTAssertEqual(faster.text, "\(minus)3%")
        XCTAssertEqual(faster.isImprovement, true)

        // under 1 % reads flat, whichever side
        let flat = try XCTUnwrap(DeltaModel(value: 100.9, reference: 100, better: .higher))
        XCTAssertEqual(flat.text, "\u{00B1}0%")
        XCTAssertEqual(flat.direction, .flat)
        XCTAssertNil(flat.isImprovement)
        XCTAssertEqual(flat.accessibilityText, "no change")

        // no better direction: neither good nor bad
        XCTAssertNil(DeltaModel(value: 120, reference: 100)?.isImprovement)

        XCTAssertNil(DeltaModel(value: nil, reference: 100))
        XCTAssertNil(DeltaModel(value: 100, reference: 0))
        XCTAssertNil(DeltaModel(value: .nan, reference: 100))
    }

    // MARK: Similar session decoding

    func testPreviousSimilarDecodesFromFixtures() throws {
        let run = try Fixtures.decode(ActivityDetail.self, "activity_run")
        let p = try XCTUnwrap(run.previousSimilar)
        XCTAssertEqual(p.id, "act_szaha8xemy")
        XCTAssertEqual(p.sport, .run)
        XCTAssertEqual(p.localDate, "2026-10-18")
        XCTAssertEqual(p.avgSpeedMps, 3.534)
        XCTAssertLessThan(p.startedAt, run.startedAt, "an earlier session")
        for name in ["activity_bike", "activity_row", "activity_swim", "activity_strength"] {
            let d = try Fixtures.decode(ActivityDetail.self, name)
            let prev = try XCTUnwrap(d.previousSimilar, name)
            XCTAssertEqual(prev.sport, d.sport, "\(name): same sport")
            XCTAssertNotEqual(prev.id, d.id)
        }
    }

    func testPreviousSimilarAbsentOrNullDecodesAsNil() throws {
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Fixtures.data("activity_run")) as? [String: Any])
        json.removeValue(forKey: "previousSimilar")
        let absent = try APIClient.decode(ActivityDetail.self, from: JSONSerialization.data(withJSONObject: json))
        XCTAssertNil(absent.previousSimilar)
        XCTAssertNil(VsLastTimeModel(detail: absent, units: .metric))
        json["previousSimilar"] = NSNull()
        let null = try APIClient.decode(ActivityDetail.self, from: JSONSerialization.data(withJSONObject: json))
        XCTAssertNil(null.previousSimilar)
    }

    // MARK: Vs last time

    func testVsLastTimeRun() throws {
        let d = try Fixtures.decode(ActivityDetail.self, "activity_run")
        let m = try XCTUnwrap(VsLastTimeModel(detail: d, units: .metric))
        XCTAssertEqual(m.title, "Compared with last time")
        XCTAssertEqual(m.subtitle, "Costa Brava Half \u{2014} Run 21.1k \u{00B7} Sun 18 Oct")
        XCTAssertEqual(m.currentLabel, "This session")
        XCTAssertEqual(m.previousLabel, "Sun 18")
        XCTAssertEqual(m.currentId, "act_j0oj4dkl7h")
        XCTAssertEqual(m.previousId, "act_szaha8xemy")
        // no power on these runs
        XCTAssertEqual(m.items.map(\.id), ["duration", "load", "pace", "avgHr", "efficiency"])

        let dur = m.items[0]
        XCTAssertEqual(dur.currentText, "1:25:05")
        XCTAssertEqual(dur.previousText, "1:39:25")
        XCTAssertEqual(dur.delta.text, "\(minus)14%")
        XCTAssertNil(dur.delta.isImprovement)
        XCTAssertEqual(dur.previousFraction, 1)
        XCTAssertEqual(dur.currentFraction, 5105.0 / 5965.0, accuracy: 1e-9)

        // this session vs last time, on the pace shown: 5:02 vs 4:43 /km → +7 %, slower = worse
        let pace = m.items[2]
        XCTAssertEqual(pace.label, "Pace")
        XCTAssertEqual(pace.currentText, "5:02")
        XCTAssertEqual(pace.previousText, "4:43")
        XCTAssertEqual(pace.unit, "/km")
        XCTAssertEqual(pace.delta.text, "+7%")
        XCTAssertEqual(pace.delta.direction, .up)
        XCTAssertEqual(pace.delta.isImprovement, false)

        XCTAssertEqual(m.items[3].delta.text, "\(minus)2%")
        XCTAssertEqual(m.items[4].currentText, "1.293")
        XCTAssertEqual(m.items[4].delta.isImprovement, false)
        XCTAssertEqual(m.summary, "Pace +7% \u{00B7} Avg HR \(minus)2%")
        XCTAssertTrue(pace.accessibilityText.hasPrefix("Pace: 5:02 /km this session, 4:43 /km last time, up 7 percent"))
    }

    func testVsLastTimeImperialPace() throws {
        let d = try Fixtures.decode(ActivityDetail.self, "activity_run")
        let m = try XCTUnwrap(VsLastTimeModel(detail: d, units: .imperial))
        let pace = try XCTUnwrap(m.items.first { $0.id == "pace" })
        XCTAssertEqual(pace.unit, "/mi")
        XCTAssertEqual(pace.currentText, "8:06")
        XCTAssertEqual(pace.delta.text, "+7%", "the delta does not depend on the unit")
    }

    func testVsLastTimeBikeHasPowerAndNoPace() throws {
        let d = try Fixtures.decode(ActivityDetail.self, "activity_bike")
        let m = try XCTUnwrap(VsLastTimeModel(detail: d, units: .metric))
        XCTAssertEqual(m.items.map(\.id), ["duration", "load", "avgPower", "avgHr", "efficiency"])
        let power = m.items[2]
        XCTAssertEqual(power.currentText, "168")
        XCTAssertEqual(power.previousText, "169")
        XCTAssertEqual(power.unit, "W")
        XCTAssertEqual(power.delta.direction, .flat)
        XCTAssertEqual(m.items[4].currentText, "1.46", "bike efficiency: 2 decimals")
    }

    // MARK: Side-by-side table

    func testTableBikeRowsValuesAndDeltaAgainstFirst() throws {
        let d = try Fixtures.decode(ActivityDetail.self, "activity_bike")
        let prev = try XCTUnwrap(d.previousSimilar)
        let t = CompareTableModel(activities: [d.activity, prev], units: .metric)
        XCTAssertEqual(t.columns.map(\.id), ["act_8e86x8nud2", "act_5357aptjmj"])
        XCTAssertEqual(t.columns[0].dateText, "Sat 21 Nov")
        XCTAssertEqual(t.columns[1].shortDate, "Sat 14")
        XCTAssertEqual(t.rows.map(\.id), ["duration", "distance", "load", "intensity", "weightedPower", "avgPower", "speed", "avgHr",
                                          "efficiency", "elevation"], "decoupling is missing on both: no row")
        let dist = try XCTUnwrap(t.rows.first { $0.id == "distance" })
        XCTAssertEqual(dist.cells[0].value, "57.84")
        XCTAssertEqual(dist.cells[0].unit, "km")
        XCTAssertNil(dist.cells[0].delta, "the first column is the reference")
        XCTAssertEqual(dist.cells[1].value, "52.91")
        // the second session against the first: 52.9 / 57.8 − 1
        XCTAssertEqual(dist.cells[1].delta?.text, "\(minus)9%")
        XCTAssertEqual(dist.cells[1].delta?.direction, .down)

        let wp = try XCTUnwrap(t.rows.first { $0.id == "weightedPower" })
        XCTAssertEqual(wp.cells[1].delta?.text, "\(minus)2%")
        XCTAssertEqual(wp.cells[1].delta?.isImprovement, false)
        XCTAssertEqual(t.rows.first { $0.id == "avgPower" }?.cells[1].delta?.text, "\u{00B1}0%")
        XCTAssertEqual(t.rows.first { $0.id == "speed" }?.cells[0].value, "27.5")
        XCTAssertEqual(t.rows.first { $0.id == "speed" }?.cells[0].unit, "km/h")
        XCTAssertEqual(t.footnote, "Deltas are against the first activity.")
    }

    func testTableImperialUnits() throws {
        let d = try Fixtures.decode(ActivityDetail.self, "activity_bike")
        let prev = try XCTUnwrap(d.previousSimilar)
        let t = CompareTableModel(activities: [d.activity, prev], units: .imperial)
        let dist = try XCTUnwrap(t.rows.first { $0.id == "distance" })
        XCTAssertEqual(dist.cells[0].value, "35.94")
        XCTAssertEqual(dist.cells[0].unit, "mi")
        XCTAssertEqual(dist.cells[1].delta?.text, "\(minus)9%", "deltas are unit-independent")
        let elev = try XCTUnwrap(t.rows.first { $0.id == "elevation" })
        XCTAssertEqual(elev.cells[0].value, "2,369")
        XCTAssertEqual(elev.cells[0].unit, "ft")
        let speed = try XCTUnwrap(t.rows.first { $0.id == "speed" })
        XCTAssertEqual(speed.cells[0].value, "17.1")
        XCTAssertEqual(speed.cells[0].unit, "mph")
    }

    func testTableRunPaceAndMissingValues() throws {
        let d = try Fixtures.decode(ActivityDetail.self, "activity_run")
        var prev = try XCTUnwrap(d.previousSimilar)
        prev.efficiency = nil
        let t = CompareTableModel(activities: [d.activity, prev], units: .metric)
        XCTAssertTrue(t.rows.contains { $0.id == "pace" })
        XCTAssertFalse(t.rows.contains { $0.id == "speed" }, "pace sports show pace, not speed")
        XCTAssertFalse(t.rows.contains { $0.id == "avgPower" })
        let pace = try XCTUnwrap(t.rows.first { $0.id == "pace" })
        // 4:43 against 5:02: faster → −6 %, an improvement
        XCTAssertEqual(pace.cells.map(\.value), ["5:02", "4:43"])
        XCTAssertEqual(pace.cells[1].delta?.text, "\(minus)6%")
        XCTAssertEqual(pace.cells[1].delta?.isImprovement, true)
        let ef = try XCTUnwrap(t.rows.first { $0.id == "efficiency" })
        XCTAssertEqual(ef.cells[1].value, "\u{2014}")
        XCTAssertEqual(ef.cells[1].unit, "")
        XCTAssertNil(ef.cells[1].delta)
        let dec = try XCTUnwrap(t.rows.first { $0.id == "decoupling" })
        XCTAssertEqual(dec.cells[1].delta?.isImprovement, true, "less decoupling is better")
        XCTAssertTrue(pace.accessibilityText.contains("down 6 percent, better"))
    }

    // MARK: Overlay: alignment

    private func stream(start: Double, seconds: Int, step: Double = 1, speed: Double, hr: Double? = 150,
                        power: Double? = nil, distance: Bool = true) -> ActivityStreams {
        let t = (0...seconds).map { start + Double($0) * step }
        return ActivityStreams(t: t, hr: hr.map { v in t.map { _ in v } }, power: power.map { v in t.map { _ in v } },
                               speed: t.map { _ in speed },
                               distance: distance ? t.map { ($0 - start) * speed } : nil)
    }

    func testOverlayAlignsByTimeFromEachStart() throws {
        // A starts at t = 100 and lasts 600 s; B starts at 0 and lasts 300 s
        let a = stream(start: 100, seconds: 600, speed: 4)
        let b = stream(start: 0, seconds: 300, speed: 2)
        let m = CompareOverlayModel(streams: [a, b], sport: .run, units: .metric, metric: .heartRate, axis: .time)
        XCTAssertEqual(m.axis, .time)
        XCTAssertEqual(m.series.map(\.id), [0, 1])
        XCTAssertEqual(m.series[0].points.first?.x, 0, "aligned from the start of the activity")
        XCTAssertEqual(m.series[1].points.first?.x, 0)
        XCTAssertEqual(m.series[0].xEnd, 600)
        XCTAssertEqual(m.series[1].xEnd, 300)
        XCTAssertEqual(m.xDomain, 0...600)
        XCTAssertEqual(m.xTicks.map(\.label), ["0:05", "0:10"], "whole minutes")
        XCTAssertLessThanOrEqual(m.series[0].points.count, 400)
        // past the end of B: a value for A, a dash for B
        XCTAssertEqual(m.valueText(series: 0, at: 450), "150")
        XCTAssertEqual(m.valueText(series: 1, at: 450), "\u{2014}")
        let label = try XCTUnwrap(m.scrubLabel(at: 450, labels: ["Sat 21", "Sat 14"]))
        XCTAssertEqual(label.position, "7:30")
        XCTAssertEqual(label.items.map(\.text), ["Sat 21 150\(ns)bpm", "Sat 14 \u{2014}"])
    }

    func testOverlayAlignsByDistanceAndPlotsPaceFasterHigher() throws {
        let a = stream(start: 0, seconds: 600, speed: 4)  // 2,400 m at 4:10 /km
        let b = stream(start: 50, seconds: 300, speed: 2) // 600 m at 8:20 /km
        let m = CompareOverlayModel(streams: [a, b], sport: .run, units: .metric, metric: .speed, axis: .distance)
        XCTAssertEqual(m.axes, [.time, .distance])
        XCTAssertEqual(m.axis, .distance)
        XCTAssertEqual(m.metric.label(sport: .run), "Pace")
        XCTAssertEqual(m.unit, "/km")
        XCTAssertEqual(m.series[0].xEnd, 2400, accuracy: 1e-9)
        XCTAssertEqual(m.series[1].xEnd, 600, accuracy: 1e-9)
        XCTAssertEqual(m.series[1].points.first?.x, 0)
        XCTAssertEqual(m.xTicks.map(\.label), ["1\(ns)km", "2\(ns)km"])
        XCTAssertEqual(m.series[0].averageText, "avg 4:10")
        XCTAssertEqual(m.series[1].averageText, "avg 8:20")
        // faster is higher on the chart
        let ya = try XCTUnwrap(m.plottedValue(series: 0, at: 300))
        let yb = try XCTUnwrap(m.plottedValue(series: 1, at: 300))
        XCTAssertGreaterThan(ya, yb)
        XCTAssertEqual(m.valueText(series: 0, at: 300), "4:10")
        XCTAssertEqual(m.positionText(1234), "1.23\(ns)km")
        XCTAssertTrue(m.yTicks.allSatisfy { m.yDomain.contains($0.value) })
        XCTAssertFalse(m.yTicks.contains { $0.label.hasPrefix(minus) }, "pace ticks read as positive times")
    }

    func testOverlayImperialDistanceAndSpeed() {
        let a = stream(start: 0, seconds: 600, speed: 4)
        let run = CompareOverlayModel(streams: [a, a], sport: .run, units: .imperial, metric: .speed, axis: .distance)
        XCTAssertEqual(run.unit, "/mi")
        XCTAssertEqual(run.xTicks.map(\.label), ["0.5\(ns)mi", "1.0\(ns)mi"])
        XCTAssertEqual(run.series[0].averageText, "avg 6:42")

        let ride = stream(start: 0, seconds: 600, speed: 10, power: 200)
        let bike = CompareOverlayModel(streams: [ride, ride], sport: .bike, units: .imperial, metric: .speed)
        XCTAssertEqual(bike.metric.label(sport: .bike), "Speed")
        XCTAssertEqual(bike.unit, "mph")
        XCTAssertEqual(bike.series[0].averageText, "avg 22.4")
        XCTAssertEqual(bike.yDomain.lowerBound, 0, "speed from 0")
        let metric = CompareOverlayModel(streams: [ride, ride], sport: .bike, units: .metric, metric: .speed)
        XCTAssertEqual(metric.unit, "km/h")
        XCTAssertEqual(metric.series[0].averageText, "avg 36.0")
    }

    func testOverlayFallbacks() {
        let withPower = stream(start: 0, seconds: 300, speed: 8, power: 220)
        let noDistance = stream(start: 0, seconds: 300, speed: 8, distance: false)
        // distance requested but one activity has none → time
        let m = CompareOverlayModel(streams: [withPower, noDistance], sport: .bike, units: .metric, metric: .power, axis: .distance)
        XCTAssertEqual(m.axes, [.time])
        XCTAssertEqual(m.axis, .time)
        XCTAssertEqual(m.metrics, [.power, .heartRate, .speed])
        XCTAssertEqual(m.metric, .power)
        XCTAssertEqual(m.yDomain.lowerBound, 0, "power from 0")
        XCTAssertTrue(m.series[1].isEmpty, "no power on the second ride")
        XCTAssertFalse(m.isEmpty)
        XCTAssertEqual(m.unit, "W")

        // a metric nobody recorded falls back to the first available one
        let hrOnly = CompareOverlayModel(streams: [noDistance, noDistance], sport: .bike, units: .metric, metric: .power)
        XCTAssertEqual(hrOnly.metric, .heartRate)
        XCTAssertEqual(hrOnly.unit, "bpm")

        // the second activity has no streams (yet)
        let half = CompareOverlayModel(streams: [withPower, nil], sport: .bike, units: .metric)
        XCTAssertEqual(half.series.count, 2)
        XCTAssertTrue(half.series[1].isEmpty)
        XCTAssertEqual(half.metric, .power, "first available metric")

        let none = CompareOverlayModel(streams: [nil, nil], sport: .run, units: .metric)
        XCTAssertTrue(none.isEmpty)
        XCTAssertNil(none.scrubLabel(at: 10, labels: []))
    }

    func testOverlaySmoothsWithThirtySecondWindow() {
        // HR alternating 140 / 160 every second: the 30-s mean is flat at ~150
        let t = (0...600).map(Double.init)
        let s = ActivityStreams(t: t, hr: t.map { Int($0) % 2 == 0 ? 140 : 160 })
        let m = CompareOverlayModel(streams: [s], sport: .run, units: .metric, metric: .heartRate)
        let mid = m.series[0].points.filter { $0.x > 60 && $0.x < 540 }
        XCTAssertFalse(mid.isEmpty)
        XCTAssertTrue(mid.allSatisfy { abs($0.y - 150) < 1 })
        XCTAssertEqual(m.series[0].averageText, "avg 150")
    }

    func testOverlayFromStreamsFixture() throws {
        let s = try Fixtures.decode(ActivityStreams.self, "activity_streams")
        let m = CompareOverlayModel(streams: [s, s], sport: .bike, units: .metric)
        XCTAssertEqual(m.series.count, 2)
        XCTAssertEqual(m.series[0].points, m.series[1].points)
        XCTAssertTrue(m.accessibilitySummary(labels: ["A", "B"]).hasPrefix("\(m.metric.label(sport: .bike)) overlay of 2 activities, aligned by time"))
    }

    func testTicks() {
        XCTAssertEqual(CompareOverlayModel.timeTicks(xMax: 5400).map(\.label), ["0:30", "1:00", "1:30"])
        XCTAssertEqual(CompareOverlayModel.timeTicks(xMax: 7561).map(\.value), [3600, 7200])
        XCTAssertEqual(CompareOverlayModel.distanceTicks(xMax: 57_840, sport: .bike, units: .metric).map(\.label),
                       ["20\(ns)km", "40\(ns)km"])
        XCTAssertEqual(CompareOverlayModel.distanceTicks(xMax: 2000, sport: .swim, units: .metric).map(\.label),
                       ["1,000\(ns)m", "2,000\(ns)m"])
        XCTAssertEqual(CompareOverlayModel.distanceTicks(xMax: 1500, sport: .swim, units: .metric).map(\.label),
                       ["500\(ns)m", "1,000\(ns)m", "1,500\(ns)m"])
    }

    // MARK: Picker

    private func activity(_ base: Activity, id: String, title: String, date: LocalDate, minutes: Double,
                          sport: Sport? = nil) -> Activity {
        var a = base
        a.id = id
        a.title = title
        a.localDate = date
        a.startedAt = date + "T08:00:00.000Z"
        a.movingSec = minutes * 60
        a.durationSec = minutes * 60
        if let sport { a.sport = sport }
        return a
    }

    func testPickerDefaultsToMostSimilarAndRanksSuggestions() throws {
        let base = try Fixtures.decode(ActivityDetail.self, "activity_run").activity // 85 min, 2026-11-15
        let list = [
            activity(base, id: "later", title: "Easy", date: "2026-11-20", minutes: 85),
            activity(base, id: "short", title: "Easy", date: "2026-11-10", minutes: 30),
            activity(base, id: "close", title: "Hills", date: "2026-11-08", minutes: 80),
            activity(base, id: "same", title: base.title, date: "2026-11-01", minutes: 120),
            activity(base, id: "ride", title: "Ride", date: "2026-11-09", minutes: 85, sport: .bike),
            base,
        ]
        // no server choice: best score among earlier sessions ("same" title wins over duration)
        XCTAssertEqual(ComparePickerModel.defaultChoice(base: base, previousSimilarId: nil, candidates: list), "same")
        XCTAssertEqual(ComparePickerModel.defaultChoice(base: base, previousSimilarId: "close", candidates: list), "close")
        XCTAssertNil(ComparePickerModel.defaultChoice(base: base, previousSimilarId: nil, candidates: [base]))

        let m = ComparePickerModel(base: base, previousSimilarId: "short", activities: list, units: .metric, suggestionCount: 3)
        XCTAssertEqual(m.suggested.map(\.id), ["short", "same", "later"], "server's choice pinned first, then by score")
        XCTAssertTrue(m.suggested[0].isMostSimilar)
        XCTAssertEqual(m.others.map(\.id), ["close"], "the rest newest first; other sports and the reference excluded")
        XCTAssertNil(m.emptyText)
        XCTAssertEqual(m.suggested[1].detail, "Sun 1 Nov \u{00B7} 2:00:00 \u{00B7} 16.9\(ns)km \u{00B7} 100 load")
        XCTAssertTrue(m.suggested[0].accessibilityLabel.hasPrefix("Most similar, Easy, "))

        let excluded = ComparePickerModel(base: base, previousSimilarId: nil, activities: list, exclude: ["same"], units: .metric)
        XCTAssertFalse((excluded.suggested + excluded.others).contains { $0.id == "same" })
    }

    func testPickerSearchAndEmpty() throws {
        let base = try Fixtures.decode(ActivityDetail.self, "activity_run").activity
        let list = [
            activity(base, id: "a", title: "Hill repeats", date: "2026-11-08", minutes: 60),
            activity(base, id: "b", title: "Easy", date: "2026-11-03", minutes: 40),
        ]
        let hills = ComparePickerModel(base: base, previousSimilarId: nil, activities: list, query: " hill ", units: .metric)
        XCTAssertTrue(hills.suggested.isEmpty)
        XCTAssertEqual(hills.others.map(\.id), ["a"])
        let byDate = ComparePickerModel(base: base, previousSimilarId: nil, activities: list, query: "3 nov", units: .metric)
        XCTAssertEqual(byDate.others.map(\.id), ["b"])
        let nothing = ComparePickerModel(base: base, previousSimilarId: nil, activities: list, query: "tempo", units: .metric)
        XCTAssertTrue(nothing.isEmpty)
        XCTAssertEqual(nothing.emptyText, "No run sessions match \u{201C}tempo\u{201D}.")
        let empty = ComparePickerModel(base: base, previousSimilarId: nil, activities: [base], units: .metric)
        XCTAssertEqual(empty.emptyText, "No other run sessions yet.")
    }
}
