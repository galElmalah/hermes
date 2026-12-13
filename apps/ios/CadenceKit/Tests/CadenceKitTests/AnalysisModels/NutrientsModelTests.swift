import XCTest
@testable import CadenceKit

final class NutrientsModelTests: XCTestCase {
    private func diary() throws -> NutritionDiary { try Fixtures.decode(NutritionDiary.self, "nutrition_diary_week") }

    func testRangeWindowsStayWithin31Days() {
        XCTAssertEqual(NutrientRange.day.windows(today: "2026-11-23").map(\.from), ["2026-11-23"])
        let w = NutrientRange.ninetyDays.windows(today: "2026-11-23")
        XCTAssertEqual(w.count, 3)
        XCTAssertEqual(w.first?.from, "2026-08-26")
        XCTAssertEqual(w.last?.to, "2026-11-23")
        for (a, b) in zip(w, w.dropFirst()) {
            XCTAssertEqual(Day(a.to)!.adding(days: 1).string, b.from)
        }
        for x in w { XCTAssertLessThanOrEqual(Day(x.from)!.days(until: Day(x.to)!), 30) }
    }

    func testAveragesCompleteDaysOnly() throws {
        let d = try diary()
        let m = NutrientsModel(days: d.days, today: "2026-11-23")
        // 7 days: one unlogged, today in progress → 5 complete days
        XCTAssertEqual(m.dayCount, 5)
        XCTAssertEqual(m.sections.map(\.title), ["Vitamins", "Minerals", "Other"])
        let iron = try XCTUnwrap(m.rows.first { $0.key == .ironMg })
        let expected = d.days.filter { $0.entryCount > 0 && $0.date < "2026-11-23" }.map { $0.totals.ironMg ?? 0 }.reduce(0, +) / 5
        XCTAssertEqual(iron.average, expected, accuracy: 1e-9)
        XCTAssertEqual(iron.target, 18)
        XCTAssertEqual(iron.max, 45)
        XCTAssertNotNil(m.coveragePct)
        XCTAssertFalse(m.summary.isEmpty)
    }

    func testTodayOnlyUsesTheDayInProgress() throws {
        let d = try diary()
        let m = NutrientsModel(days: d.days.filter { $0.date == "2026-11-23" }, today: "2026-11-23")
        XCTAssertEqual(m.dayCount, 1)
        XCTAssertEqual(m.basisText(range: .day), "So far today")
    }

    func testRowStatusAndText() {
        let low = NutrientRow(key: .vitaminDUg, average: 4.1, target: 20, max: 100)
        XCTAssertEqual(low.status, .low)
        XCTAssertEqual(low.percentText, "21%")
        XCTAssertEqual(low.amountText, "4.1 / 20\u{202F}µg")
        let sodium = NutrientRow(key: .sodiumMg, average: 2900, target: nil, max: 2300)
        XCTAssertTrue(sodium.isLimit)
        XCTAssertEqual(sodium.status, .high)
        XCTAssertEqual(sodium.goalText, "\u{2264} 2,300\u{202F}mg")
        XCTAssertEqual(sodium.percentText, "126%")
        let ok = NutrientRow(key: .ironMg, average: 15, target: 18, max: 45)
        XCTAssertEqual(ok.status, .none)
        XCTAssertTrue(ok.accessibilityText.contains("Iron"))
    }

    func testRowsSortBiggestGapFirst() throws {
        let m = NutrientsModel(days: try diary().days, today: "2026-11-23")
        for s in m.sections where s.title != "Other" {
            let fr = s.rows.filter { !$0.isLimit }.compactMap(\.fraction)
            XCTAssertEqual(fr, fr.sorted(), s.title)
        }
    }

    func testDetail() throws {
        let d = try diary()
        let m = NutrientDetailModel(key: .ironMg, days: d.days, today: "2026-11-23", from: "2026-11-17", range: .week)
        XCTAssertEqual(m.bars.count, 6)
        XCTAssertEqual(m.bars.last?.hollow, true)
        XCTAssertEqual(m.target, 18)
        XCTAssertEqual(m.eyebrow, "Target 18\u{202F}mg/day \u{00B7} upper limit 45\u{202F}mg")
        XCTAssertEqual(m.tiles.map(\.label), ["Avg/day", "Days at target", "Best day"])
        XCTAssertFalse(m.sources.isEmpty)
        XCTAssertEqual(m.sources.map(\.share).reduce(0, +), 1, accuracy: 0.2)
        XCTAssertEqual(m.sources.map(\.perDay), m.sources.map(\.perDay).sorted(by: >))
        XCTAssertLessThanOrEqual(m.richFoods.count, 5)
        XCTAssertGreaterThanOrEqual(m.yDomain.upperBound, 18)
        XCTAssertNotNil(m.scrubLabel(at: m.bars[0].x))
    }

    func testDetailForALimitNutrient() throws {
        let m = NutrientDetailModel(key: .sodiumMg, days: try diary().days, today: "2026-11-23", from: "2026-11-17", range: .week)
        XCTAssertNil(m.target)
        XCTAssertEqual(m.limit, 2300)
        XCTAssertEqual(m.tiles.map(\.label), ["Avg/day", "Days under limit", "Lowest day"])
    }
}

final class DayNutritionSummaryTests: XCTestCase {
    func testLineAndEmpty() throws {
        let d = try Fixtures.decode(NutritionDiary.self, "nutrition_diary_week")
        let logged = try XCTUnwrap(d.days.first { $0.entryCount > 0 })
        let m = DayNutritionSummaryModel(logged)
        XCTAssertFalse(m.isEmpty)
        let line = try XCTUnwrap(m.line)
        XCTAssertTrue(line.contains(" kcal \u{00B7} target 1,780 \u{00B7} P "), line)
        XCTAssertNotNil(m.progress)
        let empty = DayNutritionSummaryModel(try XCTUnwrap(d.days.first { $0.entryCount == 0 }))
        XCTAssertTrue(empty.isEmpty)
        XCTAssertNil(empty.line)
    }
}
