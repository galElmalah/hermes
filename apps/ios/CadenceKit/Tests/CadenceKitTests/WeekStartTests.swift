import XCTest
@testable import CadenceKit

/// Settings.weekStart = sunday: Sun–Sat weeks identified by the ISO week of their Monday
/// (mirrors packages/core/test/time.test.ts).
final class WeekStartTests: XCTestCase {
    func testDayHelpers() throws {
        let tue = try XCTUnwrap(Day("2026-12-01"))
        XCTAssertEqual(tue.weekStart(.monday).string, "2026-11-30")
        XCTAssertEqual(tue.weekStart(.sunday).string, "2026-11-29")
        XCTAssertEqual(tue.weekEnd(.sunday).string, "2026-12-05")
        XCTAssertEqual(tue.weekEnd(.monday).string, "2026-12-06")
        let sun = try XCTUnwrap(Day("2026-12-06"))
        XCTAssertEqual(sun.weekdayIndex(.sunday), 1)
        XCTAssertEqual(sun.weekdayIndex(.monday), 7)
        XCTAssertEqual(sun.weekStart(.sunday).string, "2026-12-06")
        XCTAssertEqual(sun.isoWeek(.sunday), "2026-W50")
        XCTAssertEqual(sun.isoWeek(.monday), "2026-W49")
        XCTAssertEqual(Day.isoWeekStart("2026-W49", .sunday)?.string, "2026-11-29")
        // year boundary: Sun 2027-01-03 opens 2027-W01; Sat 2027-01-02 closes 2026-W53
        XCTAssertEqual(Day("2027-01-03")!.isoWeek(.sunday), "2027-W01")
        XCTAssertEqual(Day("2027-01-02")!.isoWeek(.sunday), "2026-W53")
        XCTAssertEqual(Day.isoWeekStart("2025-W01", .sunday)?.string, "2024-12-29")
        XCTAssertEqual(Format.weekRange("2026-W49", .sunday), "29 Nov \(Format.enDash) 5 Dec")
    }

    func testSundayMonthGrid() throws {
        let nov = try XCTUnwrap(MonthID("2026-11"))
        XCTAssertEqual(nov.gridStart(.sunday).string, "2026-11-01")
        XCTAssertEqual(nov.gridEnd(.sunday).string, "2026-12-05")
        let grid = CalendarModels.month(nov, calendar: nil, today: "2026-11-21", weekStart: .sunday)
        XCTAssertEqual(grid.weekdayInitials, ["S", "M", "T", "W", "T", "F", "S"])
        XCTAssertEqual(grid.from, "2026-11-01")
        XCTAssertEqual(grid.weeks.first?.cells.first?.date, "2026-11-01")
        XCTAssertEqual(grid.weeks.first?.isoWeek, "2026-W45")
        XCTAssertTrue(grid.weeks.allSatisfy { Day($0.cells[0].date)!.isoWeekday == 7 })
        let row = try XCTUnwrap(CalendarModels.week(containing: "2026-11-21", calendar: nil, today: "2026-11-21", weekStart: .sunday))
        XCTAssertEqual(row.cells.map(\.date).first, "2026-11-15")
        XCTAssertEqual(row.cells.map(\.date).last, "2026-11-21")
        XCTAssertEqual(row.isoWeek, "2026-W47")
        // default stays Monday
        XCTAssertEqual(CalendarModels.month(nov, calendar: nil, today: "2026-11-21").weeks.first?.cells.first?.date, "2026-10-26")
    }

    func testHeatmapRowLabels() {
        let trend = ConsistencyTrend(from: "2026-11-01", to: "2026-11-21", days: [], streaks: Streaks(currentDays: 0, longestDays: 0, currentWeeks: 0, longestWeeks: 0, currentWeeks3: 0, longestWeeks3: 0, daysSinceRest: 0))
        let m = ConsistencyModel(trend: trend, weekStart: .sunday)
        XCTAssertEqual(m.columns.first?.weekStart, "2026-11-01")
        XCTAssertEqual((1...7).map(m.rowLabel), ["", "Mon", "", "Wed", "", "Fri", ""])
        XCTAssertEqual((1...7).map(ConsistencyModel(trend: trend).rowLabel), ["Mon", "", "Wed", "", "Fri", "", ""])
    }
}
