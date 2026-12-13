import XCTest
@testable import CadenceKit

final class WeightModelsTests: XCTestCase {
    private func summary(goal: Bool = true) throws -> WeightSummary {
        let json = """
        {"today":"2026-11-21","from":"2026-11-15","to":"2026-11-21",
         "latest":{"date":"2026-11-21","weightKg":72.2},"trendKg":72.4,"change7dKg":-0.6,"ratePerWeekKg":-0.45,"entries":3,
         "series":[{"date":"2026-11-14","weightKg":73.5,"trendKg":73.0},
                   {"date":"2026-11-15","weightKg":73.1,"trendKg":73.0},{"date":"2026-11-16","trendKg":72.9},
                   {"date":"2026-11-18","weightKg":72.6,"trendKg":72.7},{"date":"2026-11-21","weightKg":72.2,"trendKg":72.4}]
         \(goal ? #","goal":{"targetKg":70,"targetDate":"2027-03-01","startKg":74,"startDate":"2026-09-01","remainingKg":2.4,"progressPct":40,"requiredRatePerWeekKg":-0.17,"projectedDate":"2027-01-12","status":"on_track"}"# : "")}
        """
        return try JSONDecoder().decode(WeightSummary.self, from: Data(json.utf8))
    }

    func testDecodeAndTiles() throws {
        let s = try summary()
        XCTAssertEqual(s.goal?.status, .onTrack)
        let tiles = WeightText.tiles(s, units: .metric)
        XCTAssertEqual(tiles.map(\.label), ["Trend", "Last 7 days", "Rate", "To goal"])
        XCTAssertEqual(tiles[0].value, "72.4")
        XCTAssertEqual(tiles[1].value, "\u{2212}0.6\u{202F}kg")
        XCTAssertEqual(tiles[3].value, "2.4")
        XCTAssertTrue(tiles[3].hint!.hasPrefix("On track"))
        XCTAssertEqual(WeightText.headline(s, units: .metric), "72.4\u{202F}kg \u{00B7} \u{2212}0.6\u{202F}kg in 7 days")
        XCTAssertTrue(WeightText.goalSentence(s.goal!, units: .metric).contains("40% of the way"))
    }

    func testChartKeepsRangeAndScrubs() throws {
        let s = try summary(goal: false)
        let chart = WeightChartModel(summary: s, range: .sixWeeks, units: .metric)
        XCTAssertEqual(chart.readings.count, 3, "warm-up day before `from` is not drawn")
        XCTAssertEqual(chart.trend.count, 4)
        XCTAssertTrue(chart.yDomain.contains(72.2) && chart.yDomain.contains(73.1))
        XCTAssertEqual(chart.yTicks.first?.value, chart.yDomain.lowerBound, "axis starts on a labelled tick")
        XCTAssertEqual(chart.yTicks.last?.value, chart.yDomain.upperBound, "and ends on one")
        XCTAssertGreaterThanOrEqual(chart.yTicks.count, 2)
        let x = Day("2026-11-16")!.chartX
        let label = chart.scrubLabel(at: x + 0.2)
        XCTAssertEqual(label?.items.map(\.label), ["Trend"], "no reading that day")
        XCTAssertEqual(chart.scrubLabel(at: Day("2026-11-21")!.chartX)?.items.first?.value, "72.2")
    }

    func testUnitsAndInput() {
        let lb = WeightUnits(.imperial)
        XCTAssertEqual(lb.number(72.6), "160.1")
        XCTAssertEqual(lb.parse("160")!, 72.57, accuracy: 0.01)
        XCTAssertNil(WeightUnits(.metric).parse("20"))
        XCTAssertEqual(WeightUnits(.metric).delta(0.01), "\u{00B1}0\u{202F}kg")
        let body = String(data: JSONCoding.encode(WeightLogInput(weightKg: nil)), encoding: .utf8)
        XCTAssertEqual(body, #"{"weightKg":null}"#)
        XCTAssertEqual(Endpoints.logWeight(date: "2026-11-21", kg: 72).path, "/api/weight/2026-11-21")
        XCTAssertEqual(Endpoints.weight(from: "2026-10-01", to: nil).query.count, 1)
        let r = WeightText.impliedRate(targetKg: 70, by: "2026-12-19", today: "2026-11-21", trendKg: 72.4)!
        XCTAssertEqual(r.perWeekKg, -0.6, accuracy: 0.001)
        XCTAssertFalse(r.aggressive)
        XCTAssertTrue(WeightText.impliedRate(targetKg: 65, by: "2026-12-05", today: "2026-11-21", trendKg: 72.4)!.aggressive)
    }
}
