import XCTest
@testable import CadenceKit

/// `WeekProgress` (GET /api/weeks/progress): decoding, delta formatting, the summary / detail
/// view-models and the widget's roll-over.
final class WeekProgressTests: XCTestCase {
    private let minus = "\u{2212}"

    // MARK: Decoding

    func testFixtureDecodes() throws {
        let p = try Fixtures.decode(WeekProgress.self, "week_progress")
        XCTAssertEqual(p.weekStart, "2026-11-16")
        XCTAssertEqual(p.dayIndex, 5)
        XCTAssertEqual(p.days.count, 7)
        XCTAssertEqual(p.previousDays.count, 7)
        XCTAssertEqual(p.current.sessions, 5)
        XCTAssertEqual(p.change.distancePct, -6.9)
        XCTAssertEqual(p.change.movingPct, 5.2)
        XCTAssertNil(p.planned.remainingDistanceM)
        XCTAssertEqual(p.bySport.map(\.sport), [.bike, .run, .swim])
        XCTAssertNil(p.bySport[2].change.elevationPct)
        XCTAssertEqual(p, WeekProgress.preview)
    }

    func testClientMethodHitsTheEndpoint() async throws {
        let t = MockTransport([try .fixture("week_progress")])
        let (client, _) = makeClient(t)
        let p = try await client.weekProgress()
        XCTAssertEqual(p.weekEnd, "2026-11-22")
        XCTAssertEqual(t.lastRequest?.url?.absoluteString, "https://hermes.example.com/api/weeks/progress")
        XCTAssertEqual(t.lastRequest?.httpMethod, "GET")
    }

    func testTolerantDecoding() throws {
        // missing numbers → 0, missing change → computed, bad sport row dropped, fractional ints rounded
        let json = """
        {"weekStart":"2026-12-07","dayIndex":9,
         "current":{"distanceM":10000,"movingSec":3600,"sessions":2.0},
         "previousToDate":{"distanceM":8000,"movingSec":"oops","sessions":1},
         "days":[{"date":"2026-12-07","distanceM":10000},{"nope":1}],
         "bySport":[{"sport":"run","current":{"distanceM":10000}},{"sport":42},{"sport":"kite","current":{}}]}
        """
        let p = try APIClient.decode(WeekProgress.self, from: Data(json.utf8))
        XCTAssertEqual(p.weekEnd, "2026-12-13")
        XCTAssertEqual(p.dayIndex, 6)
        XCTAssertEqual(p.current.sessions, 2)
        XCTAssertEqual(p.previousToDate.movingSec, 0)
        XCTAssertEqual(p.change.distancePct, 25)
        XCTAssertNil(p.change.movingPct)
        XCTAssertEqual(p.change.sessionsDelta, 1)
        XCTAssertEqual(p.days.count, 1)
        XCTAssertEqual(p.bySport.map(\.sport), [.run, .unknown])
        XCTAssertEqual(p.previousFull, .zero)
    }

    func testTodayAndSnapshotCarryItOptionallyAndLeniently() throws {
        // absent (older servers)
        XCTAssertNil(try Fixtures.decode(TodayResponse.self, "today").weekProgress)
        let snapshotData = try Fixtures.data("snapshot")
        var obj = try XCTUnwrap(try JSONSerialization.jsonObject(with: snapshotData) as? [String: Any])
        obj.removeValue(forKey: "weekProgress")
        XCTAssertNil(try APIClient.decode(MobileSnapshot.self, from: JSONSerialization.data(withJSONObject: obj)).weekProgress)
        // malformed → nil, the snapshot still decodes
        obj["weekProgress"] = "broken"
        XCTAssertNil(try APIClient.decode(MobileSnapshot.self, from: JSONSerialization.data(withJSONObject: obj)).weekProgress)
        obj["weekProgress"] = NSNull()
        XCTAssertNil(try APIClient.decode(MobileSnapshot.self, from: JSONSerialization.data(withJSONObject: obj)).weekProgress)
        // present
        obj["weekProgress"] = try JSONSerialization.jsonObject(with: Fixtures.data("week_progress"))
        let s = try APIClient.decode(MobileSnapshot.self, from: JSONSerialization.data(withJSONObject: obj))
        XCTAssertEqual(s.weekProgress?.current.distanceM, 129440)
        // and it survives the snapshot cache (encode → decode)
        let round = try JSONDecoder().decode(MobileSnapshot.self, from: JSONEncoder().encode(s))
        XCTAssertEqual(round.weekProgress, s.weekProgress)

        var today = try XCTUnwrap(try JSONSerialization.jsonObject(with: Fixtures.data("today")) as? [String: Any])
        today["weekProgress"] = ["weekStart": 3]
        XCTAssertNil(try APIClient.decode(TodayResponse.self, from: JSONSerialization.data(withJSONObject: today)).weekProgress)
        today["weekProgress"] = try JSONSerialization.jsonObject(with: Fixtures.data("week_progress"))
        XCTAssertEqual(try APIClient.decode(TodayResponse.self, from: JSONSerialization.data(withJSONObject: today)).weekProgress?.dayIndex, 5)
    }

    // MARK: Formatting

    func testDeltaText() {
        XCTAssertEqual(Format.deltaPercent(12), "\u{25B2} 12%")
        XCTAssertEqual(Format.deltaPercent(12.5), "\u{25B2} 13%")
        XCTAssertEqual(Format.deltaPercent(-8.2), "\u{25BC} 8%")
        XCTAssertEqual(Format.deltaPercent(0.4), "\u{00B1}0%")
        XCTAssertEqual(Format.deltaPercent(-0.4), "\u{00B1}0%")
        XCTAssertEqual(Format.deltaPercent(nil), "\u{2014}")
        XCTAssertEqual(Format.deltaPercent(.nan), "\u{2014}")
        XCTAssertEqual(Format.deltaPercent(2400), "\u{25B2} 999+%")
        XCTAssertEqual(Format.deltaMagnitude(-8.2), "8%")
        XCTAssertEqual(Format.deltaMagnitude(nil), "\u{2014}")
    }

    func testDeltaAccessibility() {
        XCTAssertEqual(SpokenText.deltaPercent(12), "up 12 percent versus this time last week")
        XCTAssertEqual(SpokenText.deltaPercent(-8.4), "down 8 percent versus this time last week")
        XCTAssertEqual(SpokenText.deltaPercent(0.2), "same as this time last week")
        XCTAssertEqual(SpokenText.deltaPercent(nil), "nothing to compare with this time last week")
        XCTAssertEqual(SpokenText.countDelta(2), "2 more than this time last week")
        XCTAssertEqual(SpokenText.countDelta(-1), "1 fewer than this time last week")
        XCTAssertEqual(SpokenText.countDelta(0), "same number as this time last week")
        XCTAssertEqual(SpokenText.distance(Format.Parts(value: "42.3", unit: "km")), "42.3 kilometres")
        XCTAssertEqual(SpokenText.distance(Format.Parts(value: "1", unit: "mi")), "1 mile")
    }

    func testWeekDeltaAndCountDelta() {
        let up = WeekDelta(percent: 12)
        XCTAssertEqual(up.direction, .up)
        XCTAssertEqual(up.symbol, "arrowtriangle.up.fill")
        XCTAssertEqual(up.magnitudeText, "12%")
        let none = WeekDelta(percent: nil)
        XCTAssertNil(none.direction)
        XCTAssertNil(none.symbol)
        XCTAssertEqual(WeekDelta(percent: -3).direction, .down)
        XCTAssertEqual(WeekDelta(percent: 0).symbol, "equal")
        XCTAssertEqual(CountDelta(2).text, "+2")
        XCTAssertEqual(CountDelta(-1).text, minus + "1")
        XCTAssertEqual(CountDelta(0).text, "\u{00B1}0")
    }

    // MARK: View-models

    func testSummary() {
        let m = WeekProgressSummary(.preview, units: .metric)
        XCTAssertEqual(m.title, "This week")
        XCTAssertEqual(m.rangeText, "16\u{2013}22 Nov")
        XCTAssertEqual(m.comparisonText, "vs same time last week")
        XCTAssertEqual(m.distance?.joined, "129\u{202F}km")
        XCTAssertEqual(m.distanceDelta.text, "\u{25BC} 7%")
        XCTAssertEqual(m.timeText, "7h\u{202F}48m")
        XCTAssertEqual(m.timeDelta.text, "\u{25B2} 5%")
        XCTAssertEqual(m.sessionsText, "5 sessions")
        XCTAssertEqual(m.sessionsDelta?.text, "\u{00B1}0")
        XCTAssertEqual(m.metric, .distance)
        XCTAssertTrue(m.hasComparison)
        XCTAssertEqual(m.leadText, "129\u{202F}km")
        XCTAssertEqual(m.bars.count, 7)
        XCTAssertEqual(m.bars.map(\.initial), ["M", "T", "W", "T", "F", "S", "S"])
        XCTAssertEqual(m.bars[5].isToday, true)
        XCTAssertEqual(m.bars[6].isFuture, true)
        // last week's Saturday (72 km) is the tallest day of both weeks
        XCTAssertEqual(m.bars[5].fraction, 57.84 / 72, accuracy: 0.001)
        XCTAssertEqual(m.bars[5].previousFraction, 1, accuracy: 0.001)
        XCTAssertEqual(m.bars[5].accessibilityLabel, "Saturday, today, 57.8 kilometres")
        XCTAssertEqual(m.bars[4].accessibilityLabel, "Friday, nothing")
        XCTAssertEqual(m.accessibilityLabel,
                       "This week. 129 kilometres, down 7 percent versus this time last week. "
                       + "7 hours 48 minutes, up 5 percent versus this time last week. "
                       + "5 sessions, same number as this time last week")
    }

    func testSummaryImperialAndTimeOnly() {
        XCTAssertEqual(WeekProgressSummary(.preview, units: .imperial).distance?.unit, "mi")
        var p = WeekProgress.preview
        p.current.distanceM = 0; p.previousToDate.distanceM = 0; p.previousFull.distanceM = 0
        p.days = p.days.map { var d = $0; d.distanceM = 0; return d }
        p.previousDays = p.previousDays.map { var d = $0; d.distanceM = 0; return d }
        let m = WeekProgressSummary(p, units: .metric)
        XCTAssertNil(m.distance)
        XCTAssertEqual(m.metric, .time)
        XCTAssertEqual(m.leadText, "7h\u{202F}48m")
        XCTAssertEqual(m.bars[5].accessibilityLabel, "Saturday, today, 2 hours 6 minutes")
    }

    func testNothingLastWeek() {
        let days = (0..<7).map { WeekProgressDay(date: Day("2026-12-07")!.adding(days: $0).string) }
        let p = WeekProgress(asOf: "2026-12-08T10:00:00", weekStart: "2026-12-07", weekEnd: "2026-12-13", dayIndex: 1,
                             current: WeekTotals(distanceM: 5000, movingSec: 1800, sessions: 1), previousToDate: .zero, previousFull: .zero,
                             days: days, previousDays: days)
        let m = WeekProgressSummary(p, units: .metric)
        XCTAssertEqual(m.comparisonText, "Nothing last week to compare with")
        XCTAssertEqual(m.distanceDelta.text, "\u{2014}")
        XCTAssertEqual(m.sessionsDelta?.text, "+1")
    }

    func testDetail() throws {
        let d = WeekProgressDetail(.preview, units: .metric)
        let c = try XCTUnwrap(d.comparison)
        XCTAssertEqual(c.reference, .sameTimeLastWeek)
        XCTAssertEqual(c.heading, "vs this time last week")
        XCTAssertEqual(c.rows.map(\.key), [.time, .distance, .elevation, .sessions, .load])
        let dist = c.rows[1]
        XCTAssertEqual(dist.from, "139")
        XCTAssertEqual(dist.to, "129\u{202F}km")
        XCTAssertEqual(dist.percent, minus + "7%")
        XCTAssertEqual(dist.badge.text, "\u{25BC} 7%")
        XCTAssertEqual(c.rows[3].badge.text, "\u{2014}")
        XCTAssertFalse(c.includesPlanned)

        XCTAssertEqual(d.sports.map(\.label), ["Ride", "Run", "Swim"])
        XCTAssertEqual(d.sports[2].valueText, "2,500\u{202F}m")
        XCTAssertEqual(d.sports[1].delta.text, "\u{25B2} 9%")
        XCTAssertEqual(d.sports[0].detailText, "2 sessions" + Format.dot + "3h\u{202F}51m")

        // cumulative lines: this week to today (6 points + origin), last week all 7 days
        XCTAssertEqual(d.current.count, 7)
        XCTAssertEqual(d.previous.count, 8)
        XCTAssertEqual(d.current.last?.value ?? 0, 129.44, accuracy: 0.001)
        XCTAssertEqual(d.previous.last?.value ?? 0, 155, accuracy: 0.001)
        XCTAssertEqual(d.chartUnit, "km")
        XCTAssertEqual(d.chartTicks.map(\.label), ["0", "50", "100", "150"])
        XCTAssertEqual(d.chartDomain.upperBound, 155 * 1.06, accuracy: 0.001)
        XCTAssertEqual(d.dailyCurrent.count, 7)
        XCTAssertEqual(d.dailyPrevious.max() ?? 0, 72, accuracy: 0.001)
        XCTAssertEqual(d.dailyTicks.map(\.value), [0, 20, 40, 60])
        XCTAssertEqual(d.chartCaption, "Last week by now 139\u{202F}km" + Format.dot + "all of last week 155\u{202F}km")
        XCTAssertEqual(d.remainingText, "1 session" + Format.dot + "1h\u{202F}30m still planned")
        XCTAssertEqual(d.asOfText, "Last week counted up to Sat 18:00")
    }

    // MARK: Widget

    func testRollOver() throws {
        let p = WeekProgress.preview
        // same week: dayIndex follows the day
        XCTAssertEqual(p.resolved(today: "2026-11-22")?.dayIndex, 6)
        XCTAssertEqual(p.resolved(today: "2026-11-21"), p)
        // next Tuesday: nothing yet this week, last week = the cached days to Tuesday
        let r = try XCTUnwrap(p.resolved(today: "2026-11-24"))
        XCTAssertEqual(r.weekStart, "2026-11-23")
        XCTAssertEqual(r.dayIndex, 1)
        XCTAssertEqual(r.current, .zero)
        XCTAssertEqual(r.previousToDate.distanceM, 14200 + 42100)
        XCTAssertEqual(r.previousFull, p.current)
        XCTAssertEqual(r.change.distancePct, -100)
        XCTAssertNil(r.change.loadPct)
        XCTAssertEqual(r.previousDays, p.days)
        // two weeks later: unusable
        XCTAssertNil(p.resolved(today: "2026-12-01"))
    }

    func testWidgetModel() {
        let noon = Day("2026-11-21")!.startDate().addingTimeInterval(12 * 3600)
        let s = MobileSnapshot.preview
        let m = WidgetModels.thisWeek(s, now: noon)
        XCTAssertTrue(m.hasComparison)
        XCTAssertEqual(m.distanceDelta.text, "\u{25BC} 7%")

        var old = s
        old.weekProgress = nil
        let f = WidgetModels.thisWeek(old, now: noon)
        XCTAssertFalse(f.hasComparison)
        XCTAssertEqual(f.metric, .time)
        XCTAssertEqual(f.timeText, "7h\u{202F}48m")
        XCTAssertNil(f.sessionsText)
        XCTAssertEqual(f.timeDelta.text, "\u{2014}")
        XCTAssertEqual(f.comparisonText, "Open Hermes to compare with last week")
        XCTAssertEqual(f.bars.count, 7)
        XCTAssertEqual(f.bars.first { $0.isToday }?.date, "2026-11-21")
    }
}
