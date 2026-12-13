import XCTest
@testable import CadenceKit
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

final class NutritionTrendTests: XCTestCase {
    // MARK: Decoding

    func testTrendFixtureDecodes() throws {
        let t = try Fixtures.decode(NutritionTrend.self, "nutrition_trend")
        XCTAssertEqual(t.days.count, 42)
        XCTAssertEqual(t.days.last?.date, t.today)
        XCTAssertEqual(t.days.last?.counted, false) // today is in progress
        XCTAssertNotNil(t.average)
        XCTAssertEqual(t.adherence.totalDays, 42)
        XCTAssertTrue(t.energyBalance.sufficiency.ok)
        XCTAssertNotNil(t.energyBalance.observedTdeeKcal)
        XCTAssertNotNil(t.days.first?.predictedTrendKg)
    }

    func testSnapshotFixtureDecodes() throws {
        let s = try Fixtures.decode(NutritionSnapshot.self, "nutrition_snapshot")
        XCTAssertGreaterThan(s.entryCount, 0)
        XCTAssertNotNil(s.targetKcal)
        XCTAssertNotNil(s.last7)
    }

    func testTodayCarriesNutrition() throws {
        let t = try Fixtures.decode(TodayResponse.self, "today")
        XCTAssertNotNil(t.nutrition)
    }

    /// Today never fails because of nutrition: null, absent and malformed all decode as nil.
    func testTodayNutritionIsLenient() throws {
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Fixtures.data("today")) as? [String: Any])
        json["nutrition"] = NSNull()
        XCTAssertNil(try APIClient.decode(TodayResponse.self, from: JSONSerialization.data(withJSONObject: json)).nutrition)
        json.removeValue(forKey: "nutrition")
        XCTAssertNil(try APIClient.decode(TodayResponse.self, from: JSONSerialization.data(withJSONObject: json)).nutrition)
        json["nutrition"] = ["date": 5]
        let t = try APIClient.decode(TodayResponse.self, from: JSONSerialization.data(withJSONObject: json))
        XCTAssertNil(t.nutrition)
        XCTAssertFalse(t.weekStrip.isEmpty)
    }

    func testMinimalSnapshotDecodesWithOmittedOptionals() throws {
        let json = #"{"date":"2026-11-23","entryCount":0,"unreviewedCount":0,"kcal":0,"proteinG":0,"carbsG":0,"fatG":0,"exerciseKcal":0,"waterMl":0,"last7":null}"#
        let s = try APIClient.decode(NutritionSnapshot.self, from: Data(json.utf8))
        XCTAssertNil(s.targetKcal)
        XCTAssertNil(s.last7)
        let m = TodayNutritionModel(s)
        XCTAssertEqual(m.headline, "Nothing logged yet")
        XCTAssertNil(m.progress)
        XCTAssertTrue(m.isEmpty)
    }

    func testEndpoints() throws {
        let (client, _) = makeClient(MockTransport([]))
        let r = client.makeRequest(Endpoints.nutritionTrend(from: "2026-10-13", to: "2026-11-23"), token: nil)
        XCTAssertEqual(r.url?.path, "/api/nutrition/trend")
        XCTAssertEqual(r.url?.query, "from=2026-10-13&to=2026-11-23")
        let d = client.makeRequest(Endpoints.nutritionTrend(), token: nil)
        XCTAssertEqual(d.url?.query ?? "", "")
        XCTAssertEqual(client.makeRequest(Endpoints.nutritionSnapshot(), token: nil).url?.path, "/api/nutrition/snapshot")
    }

    func testClientFetchesTrend() async throws {
        let t = MockTransport([try .fixture("nutrition_trend")])
        let (client, _) = makeClient(t)
        let trend = try await client.nutritionTrend(from: "2026-10-13")
        XCTAssertEqual(trend.from, "2026-10-13")
        XCTAssertEqual(t.lastRequest?.httpMethod, "GET")
    }

    // MARK: View-models

    private func trend() throws -> NutritionTrend { try Fixtures.decode(NutritionTrend.self, "nutrition_trend") }

    func testHeadline() throws {
        let f = NutritionTrendsText.headline(try trend(), units: .metric)
        XCTAssertEqual(f.map(\.id), ["intake", "deficit", "logged", "weight"])
        XCTAssertEqual(f[0].value, "1,766")
        XCTAssertEqual(f[0].context, "7-day \u{00B7} target 1,780")
        // 1,731 avg intake vs 1,663 observed TDEE → a small surplus
        XCTAssertEqual(f[1].label, "Surplus")
        XCTAssertEqual(f[1].value, "+68")
        XCTAssertEqual(f[2].value, "39 of 42")
        XCTAssertEqual(f[3].value, "+0.1\u{202F}kg/wk")
    }

    func testHeadlineWithoutEnoughData() throws {
        var t = try trend()
        t.energyBalance.sufficiency.ok = false
        t.energyBalance.observedTdeeKcal = nil
        let f = NutritionTrendsText.headline(t, units: .metric)
        XCTAssertEqual(f[1].value, Format.placeholder)
        XCTAssertEqual(f[1].context, "Needs 2 weeks of logs and weigh-ins")
        XCTAssertNil(NutritionTrendsText.maintenance(t.energyBalance).value)
    }

    func testIntakeChart() throws {
        let t = try trend()
        let m = IntakeChartModel(trend: t, range: .sixWeeks)
        XCTAssertEqual(m.bars.count, t.days.filter(\.logged).count)
        XCTAssertEqual(m.bars.last?.hollow, true) // today
        XCTAssertEqual(m.bars.filter(\.hollow).count, 1)
        // unlogged days break the average line
        XCTAssertEqual(m.average.count, 1 + gaps(t))
        XCTAssertEqual(m.lastTarget, 1780)
        XCTAssertGreaterThanOrEqual(m.yDomain.upperBound, m.bars.map(\.kcal).max() ?? 0)
        let label = try XCTUnwrap(m.scrubLabel(at: m.bars[0].x))
        XCTAssertEqual(label.items.first?.unit, "kcal")
        XCTAssertTrue(label.position.contains("P "))
        XCTAssertEqual(m.day(at: m.bars[3].x + 0.1), m.bars[3].date)
    }

    private func gaps(_ t: NutritionTrend) -> Int {
        var n = 0, prevLogged = true
        for d in t.days {
            if !d.logged && prevLogged { n += 1 }
            prevLogged = d.logged
        }
        return t.days.last?.logged == false ? n - 1 : n
    }

    func testMacroSplit() throws {
        let t = try trend()
        let m = MacroSplitModel(trend: t, proteinTargetG: 145)
        XCTAssertFalse(m.isEmpty)
        for w in m.weeks {
            let total = Macro.allCases.reduce(0) { $0 + w.share($1) }
            XCTAssertEqual(total, 1, accuracy: 1e-9)
        }
        XCTAssertEqual(m.segments(.percent).count, m.weeks.count * 3)
        XCTAssertEqual(m.yDomain(.percent), 0...1)
        XCTAssertGreaterThanOrEqual(m.yDomain(.grams).upperBound, 145)
        XCTAssertTrue(m.labelledWeeks.contains(m.weeks.last!.id))
        let s = try XCTUnwrap(m.proteinSentence(weightKg: 72.4))
        XCTAssertTrue(s.hasPrefix("Protein averaged "), s)
        XCTAssertTrue(s.contains("(target 2.0)"), s)
    }

    func testEnergyBalanceChart() throws {
        let t = try trend()
        let m = EnergyBalanceChartModel(trend: t, range: .sixWeeks, units: .metric)
        XCTAssertTrue(m.hasWeight)
        XCTAssertFalse(m.bars.isEmpty)
        XCTAssertTrue(m.balanceDomain.contains(0))
        for b in m.bars { XCTAssertTrue(m.balanceDomain.contains(b.balanceKcal)) }
        for p in m.trend + m.predicted { XCTAssertTrue(m.weightDomain.contains(p.y)) }
        // the domain ends on labelled ticks, so the top of both lines has a label above it
        XCTAssertEqual(m.weightTicks.first?.value ?? .nan, m.weightDomain.lowerBound, accuracy: 1e-9)
        XCTAssertEqual(m.weightTicks.last?.value ?? .nan, m.weightDomain.upperBound, accuracy: 1e-9)
        XCTAssertLessThanOrEqual(m.weightTicks.count, 4)
        // logged deficit of 6.6 kg vs a flat scale
        XCTAssertTrue(m.sentence.hasPrefix("Your weight is not falling"), m.sentence)
        XCTAssertNotNil(m.scrubLabel(at: m.trend[10].x))
    }

    func testEnergyBalanceSentences() throws {
        var eb = try trend().energyBalance
        eb.expectedChangeKg = -2.0
        eb.actualChangeKg = -1.8
        XCTAssertTrue(EnergyBalanceChartModel.sentence(eb, units: .metric).hasPrefix("Your weight is falling about as fast"))
        eb.actualChangeKg = -0.8
        XCTAssertTrue(EnergyBalanceChartModel.sentence(eb, units: .metric).hasPrefix("Your weight is falling slower"))
        eb.actualChangeKg = -3.2
        XCTAssertTrue(EnergyBalanceChartModel.sentence(eb, units: .metric).hasPrefix("Your weight is falling faster"))
        eb.sufficiency.ok = false
        XCTAssertTrue(EnergyBalanceChartModel.sentence(eb, units: .metric).hasPrefix("Needs 2 weeks"))
    }

    func testAdherenceAndMaintenance() throws {
        let t = try trend()
        let tiles = NutritionTrendsText.adherenceTiles(t.adherence)
        XCTAssertEqual(tiles.map(\.label), ["On target", "Under budget", "Over budget", "Protein hit"])
        XCTAssertEqual(tiles[0].value, "7")
        XCTAssertEqual(NutritionTrendsText.adherenceSummary(t.adherence), "7 of 39 on target")
        let m = NutritionTrendsText.maintenance(t.energyBalance)
        XCTAssertEqual(m.value, "1,663")
        XCTAssertTrue(m.sentence.contains("2,282"), m.sentence)
    }

    func testTodayNutritionModel() throws {
        var s = try Fixtures.decode(NutritionSnapshot.self, "nutrition_snapshot")
        var m = TodayNutritionModel(s)
        XCTAssertEqual(m.headline, "907 kcal left")
        XCTAssertEqual(m.detail, "Protein 48 of 145 g")
        XCTAssertEqual(m.progress ?? 0, 873.0 / 1780.0, accuracy: 1e-9)
        XCTAssertNil(m.reviewText)
        s.remainingKcal = -180
        s.unreviewedCount = 3
        m = TodayNutritionModel(s)
        XCTAssertEqual(m.headline, "180 kcal over")
        XCTAssertTrue(m.isOver)
        XCTAssertEqual(m.reviewText, "3 to review")
        XCTAssertTrue(m.accessibilityText.hasPrefix("180 calories over."))
        s.targetKcal = nil; s.budgetKcal = nil; s.remainingKcal = nil
        m = TodayNutritionModel(s)
        XCTAssertEqual(m.headline, "873 kcal eaten")
        XCTAssertNil(m.progress)
    }
}
