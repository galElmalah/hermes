import XCTest
@testable import CadenceKit

/// Ports of packages/core/test/metrics/profile.test.ts and pace.test.ts (predictRaces), plus the
/// view-models built on them (Athlete → Ride / Run, Trends → Peaks, week load pattern).
final class PerformanceMathTests: XCTestCase {
    private func curve(_ p5: Double, _ p60: Double, _ p300: Double, _ p1200: Double, _ p3600: Double) -> [DurationValue] {
        [DurationValue(durationSec: 5, value: p5), DurationValue(durationSec: 60, value: p60), DurationValue(durationSec: 300, value: p300),
         DurationValue(durationSec: 1200, value: p1200), DurationValue(durationSec: 3600, value: p3600)]
    }

    // MARK: powerProfile

    func testPowerProfileScoresEachDurationWithAClass() throws {
        let p = try XCTUnwrap(PerformanceMath.powerProfile(curve(1100, 520, 360, 300, 280), weightKg: 72, sex: .male))
        XCTAssertEqual(p.axes.map(\.key), [.sprint, .anaerobic, .vo2, .threshold])
        for a in p.axes {
            XCTAssertGreaterThanOrEqual(a.score, 0)
            XCTAssertLessThanOrEqual(a.score, 100)
            XCTAssertFalse(a.klass.isEmpty)
        }
        // threshold = max(0.95 × 20 min, 60 min)
        XCTAssertEqual(p.axes[3].watts, 285, accuracy: 0.5)
        // sprint 1100/72 = 15.28 W/kg → (15.28 − 10.17) / (24.04 − 10.17) = 36.8 → "Moderate"
        XCTAssertEqual(p.axes[0].wkg, 15.278, accuracy: 0.001)
        XCTAssertEqual(p.axes[0].score, 36.83, accuracy: 0.01)
        XCTAssertEqual(p.axes[0].klass, "Moderate")
    }

    func testRiderTypes() {
        XCTAssertEqual(PerformanceMath.powerProfile(curve(1500, 600, 330, 270, 250), weightKg: 75, sex: .male)?.type, .sprinter)
        XCTAssertEqual(PerformanceMath.powerProfile(curve(800, 420, 380, 360, 345), weightKg: 70, sex: .male)?.type, .timeTrialist)
        XCTAssertEqual(PerformanceMath.riderType([40, 45, 42, 44]), .allRounder)
        XCTAssertEqual(PerformanceMath.riderType([30, 60, 40, 40]), .puncheur)
        XCTAssertEqual(PerformanceMath.riderType([30, 40, 60, 40]), .climber)
        XCTAssertEqual(PerformanceMath.riderType([60, 55, 52, 49]), .puncheur, "sprint on top but not 10 over the long end")
        XCTAssertEqual(PerformanceMath.riderType([60, 50, 45, 45]), .sprinter)
        XCTAssertEqual(PerformanceMath.riderType([60, 55, 52, 52]), .allRounder, "within 10")
    }

    func testPowerProfileNeedsWeightAndEveryDuration() {
        XCTAssertNil(PerformanceMath.powerProfile(curve(1000, 500, 350, 300, 280), weightKg: 0))
        XCTAssertNil(PerformanceMath.powerProfile([DurationValue(durationSec: 5, value: 900)], weightKg: 70))
    }

    func testPowerClassesAndFemaleTable() throws {
        XCTAssertEqual(PerformanceMath.powerClass(0), "Untrained")
        XCTAssertEqual(PerformanceMath.powerClass(12.5), "Fair")
        XCTAssertEqual(PerformanceMath.powerClass(99.9), "World class")
        XCTAssertEqual(PerformanceMath.powerClass(150), "World class")
        let f = try XCTUnwrap(PerformanceMath.powerProfile(curve(800, 400, 280, 230, 210), weightKg: 60, sex: .female))
        // 800/60 = 13.33 → (13.33 − 8.4) / (19.42 − 8.4) = 44.8
        XCTAssertEqual(f.axes[0].score, 44.77, accuracy: 0.01)
    }

    // MARK: runProfile

    func testRunProfileSpeedLeaning() throws {
        let r = try XCTUnwrap(PerformanceMath.runProfile([
            DistanceTime(distanceM: 400, timeSec: 62), DistanceTime(distanceM: 1609.344, timeSec: 290),
            DistanceTime(distanceM: 5000, timeSec: 1260), DistanceTime(distanceM: 10000, timeSec: 2700),
        ]))
        XCTAssertGreaterThan(r.axes[0].vdot, r.axes[3].vdot)
        XCTAssertEqual(r.type, .speed)
    }

    func testRunProfileBalancedAndTooFew() {
        let efforts = [1609.344, 5000, 10000, 21097.5].map { DistanceTime(distanceM: $0, timeSec: PerformanceMath.riegelTime(1260, 5000, $0, exponent: 1.06)) }
        XCTAssertEqual(PerformanceMath.runProfile(efforts)?.type, .balanced)
        XCTAssertNil(PerformanceMath.runProfile(Array(efforts.prefix(2))))
    }

    func testVdotMatchesDaniels() throws {
        // a 20:00 5 km is VDOT ≈ 49.8 in Daniels' tables
        XCTAssertEqual(try XCTUnwrap(PerformanceMath.vdot(distanceM: 5000, timeSec: 1200)), 49.8, accuracy: 0.1)
        XCTAssertNil(PerformanceMath.vdot(distanceM: 0, timeSec: 100))
    }

    // MARK: fatigueFit

    func testFatigueFitRecoversTheExponent() throws {
        let efforts = [1000, 5000, 10000, 21097.5].map { DistanceTime(distanceM: $0, timeSec: PerformanceMath.riegelTime(1200, 5000, $0, exponent: 1.08)) }
        let f = try XCTUnwrap(PerformanceMath.fatigueFit(efforts))
        XCTAssertEqual(f.exponent, 1.08, accuracy: 0.001)
        XCTAssertEqual(f.n, 4)
        XCTAssertEqual(PerformanceMath.fatiguePredict(f, distanceM: 42195), PerformanceMath.riegelTime(1200, 5000, 42195, exponent: 1.08), accuracy: 5)
        XCTAssertEqual(PerformanceMath.slowdownPerDoubling(1.08), 0.057, accuracy: 0.001)
    }

    func testFatigueFitClampsAndNeedsTwoDistances() {
        XCTAssertNil(PerformanceMath.fatigueFit([DistanceTime(distanceM: 5000, timeSec: 1200)]))
        XCTAssertEqual(PerformanceMath.fatigueFit([DistanceTime(distanceM: 5000, timeSec: 1200), DistanceTime(distanceM: 10000, timeSec: 2300)])?.exponent, 1.0)
    }

    // MARK: CP

    func testCriticalPowerCalculators() {
        let p = PerformanceMath.cpPower(cp: 280, wPrime: 20000, durationSec: 600)
        XCTAssertEqual(p, 313.3, accuracy: 0.1)
        XCTAssertEqual(PerformanceMath.timeToExhaustion(cp: 280, wPrime: 20000, watts: p), 600, accuracy: 1e-6)
        XCTAssertEqual(PerformanceMath.timeToExhaustion(cp: 280, wPrime: 20000, watts: 250), .infinity)
    }

    // MARK: predictRaces (pace.test.ts)

    private struct E: DistanceTimed, Hashable, Sendable {
        var distanceM: Double
        var timeSec: Double
        var id: String
    }

    func testRacePredictionsFromBestEfforts() throws {
        let efforts = [E(distanceM: 1000, timeSec: 200, id: "a"), E(distanceM: PerformanceMath.mileM, timeSec: 380, id: "b"),
                       E(distanceM: 5000, timeSec: 1200, id: "c"), E(distanceM: 10000, timeSec: 2700, id: "d")]
        let r = try XCTUnwrap(PerformanceMath.predictRaces(efforts))
        XCTAssertEqual(r.vdot, max(PerformanceMath.vdot(distanceM: 5000, timeSec: 1200)!, PerformanceMath.vdot(distanceM: 10000, timeSec: 2700)!), accuracy: 1e-9)
        XCTAssertEqual(r.vdotBasis.id, "c")
        XCTAssertEqual(r.predictions.map(\.distanceM), [5000, 10000, 21097.5, 42195])
        XCTAssertEqual(r.predictions.map(\.basis.id), ["c", "d", "d", "d"])
        XCTAssertEqual(r.predictions[0].timeSec, 1200, accuracy: 1e-6)
        XCTAssertEqual(r.predictions[2].timeSec, PerformanceMath.riegelTime(2700, 10000, 21097.5), accuracy: 1e-6)
        XCTAssertEqual(r.predictions[3].timeSec, PerformanceMath.riegelTime(2700, 10000, 42195), accuracy: 1e-6)
        let no10 = try XCTUnwrap(PerformanceMath.predictRaces(efforts.filter { $0.id != "d" }))
        XCTAssertEqual(no10.predictions.map(\.basis.id), ["c", "c", "c", "c"])
        XCTAssertNil(PerformanceMath.predictRaces([E(distanceM: PerformanceMath.mileM, timeSec: 380, id: "x")]))
        XCTAssertNil(PerformanceMath.predictRaces([E]()))
        XCTAssertNil(PerformanceMath.predictRaces([E(distanceM: 5000, timeSec: 500, id: "fast")]), "implausible speed")
        XCTAssertEqual(PerformanceMath.predictRaces([E(distanceM: 3000, timeSec: 700, id: "y")])?.predictions.map(\.distanceM), [5000, 10000, 21097.5])
    }

    // MARK: monotony / strain

    func testMonotonyAndStrain() throws {
        let loads: [Double] = [10, 20, 30, 40, 50, 60, 70] // mean 40, sd 20
        XCTAssertEqual(try XCTUnwrap(PerformanceMath.monotony(loads)), 2, accuracy: 1e-9)
        XCTAssertEqual(try XCTUnwrap(PerformanceMath.strain(loads)), 560, accuracy: 1e-9)
        XCTAssertNil(PerformanceMath.monotony([50, 50, 50]), "no spread")
        XCTAssertNil(PerformanceMath.monotony([]))
        XCTAssertNil(PerformanceMath.strain([0, 0, 0, 0, 0, 0, 0]))
    }

    // MARK: parseDuration (web lib/format)

    func testParseDuration() {
        XCTAssertEqual(PerformanceMath.parseDuration("20:00", minutesSeconds: true), 1200)
        XCTAssertEqual(PerformanceMath.parseDuration("1:30"), 5400, "h:mm by default")
        XCTAssertEqual(PerformanceMath.parseDuration("1:05:00", minutesSeconds: true), 3900)
        XCTAssertEqual(PerformanceMath.parseDuration("45"), 2700, "a bare number is minutes")
        XCTAssertEqual(PerformanceMath.parseDuration("1h30"), 5400)
        XCTAssertEqual(PerformanceMath.parseDuration("4m30s"), 270)
        XCTAssertEqual(PerformanceMath.parseDuration("4'30\""), 270)
        XCTAssertEqual(PerformanceMath.parseDuration("90 s"), 90)
        XCTAssertNil(PerformanceMath.parseDuration("20:75", minutesSeconds: true))
        XCTAssertNil(PerformanceMath.parseDuration("abc"))
        XCTAssertNil(PerformanceMath.parseDuration(""))
        XCTAssertNil(PerformanceMath.parseDuration("5x"))
    }
}

final class PerformanceModelTests: XCTestCase {
    private func point(_ d: Double, _ v: Double, _ id: String? = nil) -> SourcedPeakPoint {
        SourcedPeakPoint(durationSec: d, value: v, activityId: id, date: "2026-11-10")
    }

    private func range(_ key: String, power: [SourcedPeakPoint]? = nil, efforts: [SourcedBestEffort]? = nil) -> PeakRange {
        PeakRange(key: key, from: "2026-01-01", to: "2026-12-01", activities: 3, power: power, speed: nil, hr: nil, efforts: efforts)
    }

    private func effort(_ m: Double, _ t: Double, _ id: String = "act_1", date: LocalDate = "2026-11-21") -> SourcedBestEffort {
        SourcedBestEffort(distanceM: m, timeSec: t, activityId: id, date: date)
    }

    private func bikeCurve(_ scale: Double, id: String) -> [SourcedPeakPoint] {
        [point(5, 1100 * scale, id), point(15, 900 * scale, id), point(60, 520 * scale, id), point(300, 360 * scale, id),
         point(1200, 300 * scale, id), point(3600, 280 * scale, id)]
    }

    func testPowerProfileModelZoomsAndComparesWithAllTime() throws {
        let peaks = PeaksTrend(sport: .bike, today: "2026-12-01",
                               ranges: [range("90d", power: bikeCurve(0.95, id: "a")), range("all", power: bikeCurve(1, id: "b"))],
                               estimate: PeakEstimate(ftp: nil, criticalPower: nil, thresholds: nil))
        let m = try XCTUnwrap(PowerProfileModel(peaks: peaks, period: .ninetyDays, weightKg: 72, sex: .male))
        XCTAssertEqual(m.radar.axes.map(\.label), ["5 s", "1 min", "5 min", "FTP"])
        XCTAssertNotNil(m.radar.comparison)
        XCTAssertTrue(m.showsComparisonKey)
        XCTAssertNil(m.fallbackNote)
        XCTAssertEqual(m.radar.ringLabels.count, 4)
        XCTAssertTrue(m.radar.primary.allSatisfy { $0 > 0 && $0 <= 1 })
        XCTAssertEqual(m.rows.first?.value, "1,045\u{202F}W")
        // a period without rides falls back to all-time
        let fb = try XCTUnwrap(PowerProfileModel(peaks: peaks, period: .sixWeeks, weightKg: 72, sex: .male))
        XCTAssertNotNil(fb.fallbackNote)
        XCTAssertNil(fb.radar.comparison)
        XCTAssertNil(PowerProfileModel(peaks: PeaksTrend(sport: .bike, today: "2026-12-01", ranges: [], estimate: PeakEstimate(ftp: nil, criticalPower: nil, thresholds: nil)),
                                       period: .all, weightKg: 72, sex: .male))
    }

    func testPowerCalculator() throws {
        let cp = CriticalPowerEstimate(cp: 280, wPrime: 20000, r2: 0.99, valid: true, reason: nil)
        let m = try XCTUnwrap(PowerCalculatorModel(estimate: cp, curve90: [DurationValue(durationSec: 1200, value: 300)], weightKg: 70))
        XCTAssertEqual(m.power(forDuration: "10:00").value, "313\u{202F}W")
        XCTAssertEqual(m.power(forDuration: "10:00").note, "4.48 W/kg")
        XCTAssertEqual(m.power(forDuration: "0:30").note, "Sprints are outside the model.")
        XCTAssertEqual(m.duration(forWatts: "313.33"), "For about 10:00")
        XCTAssertTrue(m.duration(forWatts: "250").hasPrefix("At or below CP"))
        XCTAssertEqual(m.duration(forWatts: ""), "Type a power to see how long you can hold it.")
        XCTAssertEqual(m.decay.map(\.label), ["3 min", "5 min", "10 min", "20 min", "30 min", "1 h"])
        XCTAssertEqual(m.decay[3].model, "297")
        XCTAssertEqual(m.decay[3].best, "300")
        XCTAssertEqual(m.decay[0].best, "\u{2014}")
        XCTAssertEqual(m.decay[5].percentOfCP, "102%")
        XCTAssertTrue(m.description.contains("CP 280 W, W\u{2032} 20.0 kJ"))
        XCTAssertNil(PowerCalculatorModel(estimate: CriticalPowerEstimate(cp: 280, wPrime: 4000, r2: nil, valid: true, reason: nil), curve90: [], weightKg: nil))
        XCTAssertNil(PowerCalculatorModel(estimate: CriticalPowerEstimate(cp: 280, wPrime: 20000, r2: nil, valid: false, reason: "r2"), curve90: [], weightKg: nil))
    }

    func testRaceCalculator() throws {
        let efforts = [1000, 5000, 10000, 21097.5].map { effort($0, PerformanceMath.riegelTime(1200, 5000, $0, exponent: 1.08)) }
        let m = try XCTUnwrap(RaceCalculatorModel(efforts: efforts, units: .metric))
        XCTAssertTrue(m.description.contains("fitted on 4 best efforts: exponent 1.080"), m.description)
        XCTAssertTrue(m.description.hasSuffix("You fade more than most: longer runs and tempo work pay off."))
        let rows = m.rows(custom: "15")
        XCTAssertEqual(rows.map(\.label), ["5 km", "10 km", "Half", "Marathon", "15 km"])
        XCTAssertEqual(rows[0].time, "20:00")
        XCTAssertEqual(rows[0].fade, "5 km pace")
        XCTAssertEqual(rows[0].pace, "4:00\u{202F}/km")
        XCTAssertEqual(rows[1].fade, "+5.7%")
        XCTAssertEqual(m.rows(custom: "0.2").count, 4, "under 400 m is ignored")
        XCTAssertNil(RaceCalculatorModel(efforts: [effort(5000, 1200)], units: .metric))
    }

    func testRunProfileModel() throws {
        let all = [effort(400, 62), effort(1609.344, 290), effort(5000, 1260), effort(10000, 2700)]
        let peaks = PeaksTrend(sport: .run, today: "2026-12-01", ranges: [range("all", efforts: all)],
                               estimate: PeakEstimate(ftp: nil, criticalPower: nil, thresholds: nil))
        let m = try XCTUnwrap(RunProfileModel(peaks: peaks, period: .all, units: .metric))
        XCTAssertEqual(m.typeLabel, "Speed-leaning")
        XCTAssertEqual(m.radar.axes.map(\.label), ["400 m", "Mile", "5\u{202F}km", "10\u{202F}km"])
        XCTAssertNil(m.radar.comparison)
        XCTAssertEqual(m.rows[2].value, "21:00")
    }

    func testOverTimeTables() throws {
        let months = lastMonths("2026-12-01", 12)
        XCTAssertEqual(months.prefix(3), ["2026-12", "2026-11", "2026-10"])
        XCTAssertEqual(months.last, "2026-01")
        XCTAssertEqual(lastMonths("2026-02-10", 3), ["2026-02", "2026-01", "2025-12"])
        XCTAssertEqual(OverTimeModel.monthLabel("2026-01"), "Jan 26")
        XCTAssertEqual(OverTimeModel.monthLabel("2026-11"), "Nov")

        let peaks = PeaksTrend(sport: .bike, today: "2026-12-01", ranges: [
            range("2026-12", power: nil),
            range("2026-11", power: [point(5, 1000, "a"), point(60, 500, "a")]),
            range("2026-10", power: [point(5, 900, "b"), point(60, 470, "b")]),
            range("2026-09", power: nil),
            range("all", power: [point(5, 1000, "a"), point(60, 520, "c")]),
        ], estimate: PeakEstimate(ftp: nil, criticalPower: nil, thresholds: nil))
        let m = try XCTUnwrap(OverTimeModel.power(peaks: peaks, months: ["2026-12", "2026-11", "2026-10", "2026-09"], weightKg: 80, perKg: false))
        XCTAssertEqual(m.columns, ["Dec", "Nov", "Oct", "All-time"], "months before riding started are dropped")
        let five = try XCTUnwrap(m.rows.first { $0.label == "5 s" })
        XCTAssertEqual(five.cells.map(\.text), ["\u{2014}", "1,000", "900", "1,000"])
        XCTAssertEqual(five.cells.map(\.tone), [0, 1, 2, 1])
        XCTAssertEqual(five.cells.map(\.isBest), [false, true, false, false])
        XCTAssertEqual(five.cells[1].activityId, "a")
        let oneMin = try XCTUnwrap(m.rows.first { $0.label == "1 min" })
        XCTAssertEqual(oneMin.cells[2].tone, 2, "470 / 520 = 90%")
        let wkg = try XCTUnwrap(OverTimeModel.power(peaks: peaks, months: ["2026-12", "2026-11"], weightKg: 80, perKg: true))
        XCTAssertEqual(wkg.rows.first?.cells[1].text, "12.50")
        XCTAssertNil(OverTimeModel.power(peaks: peaks, months: ["2026-12", "2026-09"], weightKg: nil, perKg: false))
        XCTAssertEqual(OverTimeModel.tone(0.97), 1)
        XCTAssertEqual(OverTimeModel.tone(0.89), 3)
    }

    func testPaceOverTimeFromFixture() throws {
        let peaks = try Fixtures.decode(PeaksTrend.self, "trends_peaks_run_months")
        let m = try XCTUnwrap(OverTimeModel.pace(peaks: peaks, months: ["2026-11"], units: .metric))
        XCTAssertEqual(m.columns, ["Nov", "All-time"])
        XCTAssertFalse(m.rows.isEmpty)
        XCTAssertTrue(m.rows.allSatisfy { $0.cells.count == 2 })
        XCTAssertTrue(m.rows.allSatisfy { $0.cells[1].tone == 1 }, "all-time is the best")
    }

    func testRacePredictionsModel() throws {
        let efforts = [effort(1609.344, 380, "m"), effort(5000, 1200, "f", date: "2026-11-21"), effort(10000, 2700, "t", date: "2026-10-04")]
        let m = try XCTUnwrap(RacePredictionsModel(efforts: efforts, rangeLabel: "90 d", units: .metric))
        XCTAssertEqual(m.tiles.map(\.label), ["5\u{202F}km", "10\u{202F}km", "Half", "Marathon"])
        XCTAssertEqual(m.tiles[0].time, "20:00")
        XCTAssertEqual(m.tiles[0].basis, "from 5\u{202F}km, 21 Nov")
        XCTAssertEqual(m.tiles[2].activityId, "t")
        XCTAssertTrue(m.vdotText.hasPrefix("VDOT 49.8 from 5\u{202F}km in 20:00"), m.vdotText)
        XCTAssertTrue(m.description.hasPrefix("Riegel from your 90 d best efforts"))
        // a mile alone is not enough; a 3 km-only history covers three distances
        XCTAssertNil(RacePredictionsModel(efforts: [effort(1609.344, 380)], rangeLabel: "90 d", units: .metric))
        XCTAssertEqual(RacePredictionsModel(efforts: [effort(3000, 700)], rangeLabel: "All-time", units: .metric)?.tiles.count, 3)
        // fewer than two distances in range → hidden
        // a 200 km effort reaches only the marathon (4.7×): fewer than two distances → hidden
        XCTAssertNil(RacePredictionsModel(efforts: [effort(200_000, 72_000)], rangeLabel: "All-time", units: .metric))
    }

    func testWeekLoadPattern() throws {
        let p = try XCTUnwrap(WeekLoadPattern(dailyLoad: [10, 20, 30, 40, 50, 60, 70]))
        XCTAssertEqual(p.monotony, "2.0")
        XCTAssertEqual(p.strain, "560")
        XCTAssertFalse(p.isHigh)
        XCTAssertTrue(p.sentence.hasPrefix("Monotony is the average daily Load"))
        let high = try XCTUnwrap(WeekLoadPattern(dailyLoad: [60, 62, 58, 61, 59, 60, 60]))
        XCTAssertTrue(high.isHigh)
        XCTAssertTrue(high.sentence.hasPrefix("Monotony above 2"))
        XCTAssertNil(WeekLoadPattern(dailyLoad: [0, 0, 0, 0, 0, 0, 0]))
    }

    func testWeekReviewShowsLoadPatternForPastWeeksOnly() throws {
        let r = try Fixtures.decode(WeekReview.self, "week_review")
        let past = WeekReviewModel(review: r, today: "2027-01-10", units: .metric)
        XCTAssertNotNil(past.loadPattern)
        let current = WeekReviewModel(review: r, today: r.summary.startDate, units: .metric)
        XCTAssertNil(current.loadPattern)
    }
}
