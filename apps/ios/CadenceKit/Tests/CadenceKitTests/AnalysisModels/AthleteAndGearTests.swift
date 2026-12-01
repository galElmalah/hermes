import XCTest
@testable import CadenceKit

private func totals(_ sport: Sport, sec: Double, count: Int, distanceM: Double = 0, elevationM: Double = 0) -> SportTotals {
    SportTotals(sport: sport, plannedSec: 0, doneSec: sec, plannedLoad: 0, doneLoad: 0, plannedDistanceM: 0, doneDistanceM: distanceM,
                plannedCount: 0, doneCount: count, elevationGainM: elevationM)
}

final class AthleteModelTests: XCTestCase {
    /// 30 weeks ending with the week of 2026-11-30 (today 2026-12-01).
    private func history() -> [WeekSummary] {
        let last = Day("2026-11-30")!
        return (0..<30).reversed().map { i -> WeekSummary in
            let start = last.adding(days: -7 * i)
            var sports: [SportTotals] = []
            if i < 20 { sports.append(totals(.run, sec: 3 * 3600, count: 3, distanceM: 36_000, elevationM: 200)) }
            sports.append(totals(.bike, sec: 5 * 3600, count: 2, distanceM: 150_000, elevationM: 1000))
            if i == 3 { sports.append(totals(.swim, sec: 3600, count: 1, distanceM: 2500)) }
            if i == 4 { sports.append(totals(.strength, sec: 1800, count: 0)) } // planned only: not a sport you do
            var w = makeWeek(start.string, fitness: 70 + Double(30 - i), form: -12, bySport: sports)
            w.fatigue = 80
            return w
        }
    }

    func testSportsAreTheOnesDoneMostTimeFirst() {
        let s = AthleteModels.sports(history())
        XCTAssertEqual(s, [.bike, .run, .swim])
        XCTAssertEqual(AthleteModels.sports([]), [])
        // only the last 52 weeks count
        let old = makeWeek("2024-01-01", bySport: [totals(.row, sec: 99 * 3600, count: 9)])
        let recent = (0..<52).map { makeWeek(Day("2025-12-01")!.adding(days: 7 * $0).string, bySport: [totals(.run, sec: 3600, count: 1)]) }
        XCTAssertEqual(AthleteModels.sports([old] + recent), [.run])
    }

    func testHeader() throws {
        let settings = try Fixtures.decode(AthleteSettings.self, "settings")
        var s = settings
        s.name = "Ada Lovelace"
        s.birthYear = 1988
        s.sex = .female
        let h = AthleteHeaderModel(settings: s, weightKg: 58.5, weeks: history(), today: "2026-12-01", units: .metric)
        XCTAssertEqual(h.initials, "AL")
        XCTAssertEqual(h.name, "Ada Lovelace")
        XCTAssertEqual(h.facts, "38 years · Female · 58.5\u{202F}kg · Training here since May 2026")
        s.name = " "
        s.birthYear = nil
        s.sex = .unspecified
        let anon = AthleteHeaderModel(settings: s, weightKg: nil, weeks: [], today: "2026-12-01", units: .imperial)
        XCTAssertEqual(anon.initials, "\u{00B7}")
        XCTAssertEqual(anon.name, "You")
        XCTAssertEqual(anon.facts, "")
    }

    func testWeightFromThresholds() throws {
        let th = try Fixtures.decode(CurrentThresholds.self, "thresholds_current")
        XCTAssertNotNil(AthleteHeaderModel.weight(th))
        XCTAssertNil(AthleteHeaderModel.weight(nil))
    }

    func testOverview() throws {
        let weeks = history()
        let m = AthleteOverviewModel(weeks: weeks, sports: AthleteModels.sports(weeks), today: "2026-12-01", units: .metric)
        XCTAssertEqual(m.title, "2026 so far")
        // weeks ending in 2026: all 30 (the first starts 2026-05-11) → 60 bike + 60 run + 1 swim sessions
        XCTAssertEqual(m.description, "121 sessions · last 4 weeks 8h\u{202F}15m a week on average.")
        XCTAssertEqual(m.tiles.map(\.label), ["Time", "Distance", "Sessions", "Elevation"])
        XCTAssertEqual(m.tiles[0].value, "212", "time counts every done second (the strength half hour too)")
        XCTAssertEqual(m.tiles[1].value, "5,223")
        XCTAssertEqual(m.tiles[1].unit, "km")
        XCTAssertEqual(m.tiles[3].value, "34,000")
        XCTAssertEqual(m.mix.map(\.sport), [.bike, .run, .swim])
        XCTAssertEqual(m.mix.reduce(0) { $0 + $1.fraction }, 1, accuracy: 1e-9)
        XCTAssertEqual(m.fitness.map(\.label), ["Fitness", "Fatigue", "Form"])
        XCTAssertEqual(m.fitness[0].value, "100")
        XCTAssertEqual(m.fitness[2].value, "\u{2212}12")
        XCTAssertEqual(m.fitness[2].hint, "Training")
        let imperial = AthleteOverviewModel(weeks: weeks, sports: [.run], today: "2026-12-01", units: .imperial)
        XCTAssertEqual(imperial.tiles[1].unit, "mi")
        XCTAssertEqual(imperial.tiles[3].unit, "ft")
        XCTAssertTrue(imperial.mix.isEmpty, "one sport: no mix bar")
    }

    func testSportView() {
        let weeks = history()
        let run = AthleteSportModel(sport: .run, weeks: weeks, today: "2026-12-01", units: .metric)
        XCTAssertEqual(run.title, "Run in 2026")
        XCTAssertEqual(run.description, "Last 4 weeks: 12 sessions · 12h · 144\u{202F}km")
        XCTAssertEqual(run.tiles.map(\.label), ["Sessions", "Time", "Distance", "Elevation"])
        XCTAssertEqual(run.tiles[2].value, "720")
        // runs began 20 weeks ago: the chart starts there
        XCTAssertEqual(run.volume.count, 20)
        XCTAssertEqual(run.volume.last?.value, 36)
        XCTAssertEqual(run.volume.last?.valueText, "36\u{202F}km")
        XCTAssertTrue(run.volume.last?.isCurrent ?? false)
        XCTAssertEqual(run.scrubLabel(week: run.volume.last?.isoWeek)?.position, "This week")
        XCTAssertEqual(run.scrubLabel(week: run.volume.first?.isoWeek)?.items.first?.value, "36\u{202F}km")
        XCTAssertNil(run.scrubLabel(week: "1999-W01"))
        XCTAssertEqual(run.labelledWeeks.last, run.volume.last?.isoWeek)
        XCTAssertLessThanOrEqual(run.labelledWeeks.count, 5)
        XCTAssertEqual(run.volumeTicks.first?.label, "0")
        let swim = AthleteSportModel(sport: .swim, weeks: weeks, today: "2026-12-01", units: .metric)
        XCTAssertEqual(swim.volume.count, 8, "at least 8 weeks")
        XCTAssertEqual(swim.tiles[2].unit, "m")
        let strength = AthleteSportModel(sport: .strength, weeks: weeks, today: "2026-12-01", units: .metric)
        XCTAssertEqual(strength.tiles.map(\.label), ["Sessions", "Time"])
        XCTAssertEqual(strength.volumeCaption, "Hours per week. Tap a week to review it.")
    }

    func testThresholds() throws {
        let th = try Fixtures.decode(CurrentThresholds.self, "thresholds_current")
        let all = ThresholdsModel(thresholds: th, sport: nil, units: .metric)
        XCTAssertEqual(all.tiles.map(\.label), ["FTP", "Threshold pace", "CSS", "Threshold power", "Threshold HR", "Max HR", "Resting HR"])
        XCTAssertNotNil(all.tiles[0].hint)
        XCTAssertTrue(all.description?.hasPrefix("Effective ") ?? false)
        let run = ThresholdsModel(thresholds: th, sport: .run, units: .metric)
        XCTAssertEqual(run.tiles.map(\.label), ["Threshold pace", "Threshold HR", "Max HR"])
        XCTAssertEqual(run.tiles[0].unit, "/km")
        let snap = ThresholdSnapshot(ftp: 280, runThresholdMps: nil, swimCssMps: nil, rowThresholdW: nil, lthr: nil, hrMax: nil, hrRest: nil, weightKg: 70)
        XCTAssertEqual(ThresholdsModel.tiles(snap, sport: .bike, units: .metric).first?.hint, "4.00 W/kg")
        XCTAssertTrue(ThresholdsModel(thresholds: nil, sport: nil, units: .metric).tiles.isEmpty)
    }

    func testRecordsFromFixtures() throws {
        let bike = try Fixtures.decode(PeaksTrend.self, "trends_peaks_bike")
        // the captured curve only has 1 s and 2 s: none of the record durations
        XCTAssertNil(RecordsModel(sport: .bike, range: bike.range("season"), other: nil, today: bike.today, units: .metric))
        func pt(_ d: Double, _ v: Double) -> SourcedPeakPoint { SourcedPeakPoint(durationSec: d, value: v, activityId: "act_\(Int(d))", date: "2026-03-02") }
        let all = PeakRange(key: "all", from: "2025-01-01", to: "2026-12-01", activities: 9, power: [pt(5, 1102.4), pt(60, 520), pt(1200, 301), pt(7200, 250)], speed: nil, hr: nil, efforts: nil)
        let recent = PeakRange(key: "90d", from: "2026-09-01", to: "2026-12-01", activities: 3, power: [pt(5, 980)], speed: nil, hr: nil, efforts: nil)
        let r = try XCTUnwrap(RecordsModel(sport: .bike, range: all, other: recent, today: "2026-12-01", units: .metric))
        XCTAssertTrue(r.isPower)
        XCTAssertEqual(r.firstColumn, "Duration")
        XCTAssertEqual(r.rows.map(\.label), ["5 s", "1 min", "20 min"])
        XCTAssertEqual(r.rows.map(\.best), ["1,102\u{202F}W", "520\u{202F}W", "301\u{202F}W"])
        XCTAssertEqual(r.rows.map(\.other), ["980\u{202F}W", "\u{2014}", "\u{2014}"])
        XCTAssertEqual(r.rows[0].detail, "2 Mar")
        XCTAssertEqual(r.rows[0].activityId, "act_5")
        let run = try Fixtures.decode(PeaksTrend.self, "trends_peaks_run")
        let e = try XCTUnwrap(RecordsModel(sport: .run, range: run.range("season"), other: nil, today: run.today, units: .metric))
        XCTAssertFalse(e.isPower)
        XCTAssertEqual(e.rows.map(\.label), ["400 m", "1\u{202F}km"])
        XCTAssertTrue(e.rows.allSatisfy { $0.other == "\u{2014}" && $0.activityId != nil })
        XCTAssertTrue(e.rows[0].detail.contains("/km"))
        XCTAssertNil(RecordsModel(sport: .run, range: nil, other: nil, today: run.today, units: .metric))
    }

    func testAthleteDeepLink() {
        XCTAssertEqual(DeepLink.athlete(sport: .run).url.absoluteString, "hermes://athlete/run")
        XCTAssertEqual(DeepLink.athlete(sport: nil).url.absoluteString, "hermes://athlete")
        XCTAssertEqual(DeepLink(url: URL(string: "hermes://athlete/bike")!), .athlete(sport: .bike))
        XCTAssertEqual(DeepLink(url: URL(string: "hermes://athlete")!), .athlete(sport: nil))
        XCTAssertEqual(DeepLink(url: URL(string: "hermes://athlete/kayak")!), .athlete(sport: nil))
        XCTAssertEqual(DeepLink(webPath: "/athlete?sport=run"), .athlete(sport: .run))
        XCTAssertEqual(DeepLink(webPath: "/athlete"), .athlete(sport: nil))
    }

    func testLabels() {
        XCTAssertEqual(RecordsModel.durationLabel(5), "5 s")
        XCTAssertEqual(RecordsModel.durationLabel(1200), "20 min")
        XCTAssertEqual(RecordsModel.durationLabel(3600), "1 h")
        XCTAssertEqual(RecordsModel.effortLabel(21097.5, sport: .run, units: .metric), "Half")
        XCTAssertEqual(RecordsModel.effortLabel(42195, sport: .run, units: .metric), "Marathon")
        XCTAssertEqual(RecordsModel.effortLabel(1609.344, sport: .run, units: .metric), "Mile")
        XCTAssertEqual(RecordsModel.effortLabel(1609.344, sport: .run, units: .metric, mileWord: "1 mile"), "1 mile")
        XCTAssertEqual(RecordsModel.effortLabel(10000, sport: .run, units: .metric), "10\u{202F}km")
        XCTAssertEqual(RecordsModel.effortLabel(1500, sport: .swim, units: .metric), "1,500 m")
        XCTAssertEqual(RecordsModel.effortLabel(5000, sport: .run, units: .imperial), "3\u{202F}mi")
        XCTAssertEqual(AthleteModels.dayText("2026-11-21", today: "2026-12-01"), "21 Nov")
        XCTAssertEqual(AthleteModels.dayText("2025-11-21", today: "2026-12-01"), "21 Nov 2025")
        XCTAssertEqual(PeakPeriod.keys, ["42d", "90d", "season", "all"])
    }
}

final class GearModelTests: XCTestCase {
    private func gear(_ id: String, _ kind: GearKind, sports: [Sport] = [], distance: Double = 100_000, retireAt: Double? = nil,
                      wear: GearWear = .ok, retired: Bool = false, retiredOn: LocalDate? = nil, count: Int = 10, lastUsed: LocalDate? = "2026-11-30") -> GearSummary {
        GearSummary(id: id, name: id.capitalized, kind: kind, brand: nil, model: nil, defaultSports: sports, startDistanceM: 0, startDate: nil,
                    retireAtM: retireAt, retired: retired, retiredOn: retiredOn, notes: nil, createdAt: "2026-01-01T00:00:00.000Z",
                    updatedAt: "2026-01-01T00:00:00.000Z",
                    totals: GearTotals(distanceM: distance, movingSec: 36_000, activityCount: count, lastUsed: lastUsed), wear: wear)
    }

    func testDecodesTheServerList() throws {
        let list = try Fixtures.decode([GearSummary].self, "gear_list")
        XCTAssertGreaterThanOrEqual(list.count, 2)
        let shoes = try XCTUnwrap(list.first { $0.kind == .shoes && !$0.retired })
        XCTAssertEqual(shoes.defaultSports, [.run])
        XCTAssertEqual(shoes.retireAtM, 700_000)
        XCTAssertGreaterThan(shoes.totals.activityCount, 0)
        XCTAssertNotEqual(shoes.wear, .unknown)
        let retired = try XCTUnwrap(list.first { $0.retired }, "the demo athlete's retired pair")
        XCTAssertNotNil(retired.retiredOn)
        XCTAssertEqual(retired.wear, .ok, "retired items are never due")
        // round-trips (restore after delete sends the stored item back)
        let again = try JSONDecoder().decode(GearSummary.self, from: JSONEncoder().encode(shoes))
        XCTAssertEqual(again, shoes)
        XCTAssertEqual(shoes.gear.id, shoes.id)
    }

    func testDecodesExplicitJSON() throws {
        let json = """
        {"gear":{"id":"gear_1","name":"Old pair","kind":"shoes","defaultSports":["run","walk"],"startDistanceM":12000,
         "retired":true,"retiredOn":"2026-11-01","createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-11-01T00:00:00.000Z"},
         "activityIds":["act_1","act_2"]}
        """
        let d = try APIClient.decode(DeletedGear.self, from: Data(json.utf8))
        XCTAssertEqual(d.gear.defaultSports, [.run, .walk])
        XCTAssertEqual(d.activityIds.count, 2)
        XCTAssertNil(d.gear.retireAtM)
        let tolerant = try APIClient.decode(GearSummary.self, from: Data("""
        {"id":"g","name":"Ski","kind":"skis","defaultSports":["ski","kayak"],"startDistanceM":0,"retired":false,
         "createdAt":"x","updatedAt":"x","totals":{"distanceM":0,"movingSec":0,"activityCount":0},"wear":"worn"}
        """.utf8))
        XCTAssertEqual(tolerant.kind, .unknown)
        XCTAssertEqual(tolerant.wear, .unknown)
        XCTAssertEqual(tolerant.defaultSports, [.ski, .unknown])
    }

    func testEndpoints() throws {
        XCTAssertEqual(Endpoints.gear().path, "/api/gear")
        XCTAssertEqual(Endpoints.gear().cacheKey, "/api/gear")
        let create = Endpoints.createGear(GearInput(name: "Pegasus", kind: .shoes, defaultSports: [.run], startDistanceM: 0, retireAtM: 700_000))
        XCTAssertEqual(create.method, .post)
        XCTAssertEqual(String(data: try XCTUnwrap(create.body), encoding: .utf8),
                       #"{"defaultSports":["run"],"kind":"shoes","name":"Pegasus","retireAtM":700000,"startDistanceM":0}"#)
        let patch = Endpoints.patchGear(id: "gear_1", GearPatch(brand: .null, defaultSports: [.bike], retired: true))
        XCTAssertEqual(patch.method, .patch)
        XCTAssertEqual(patch.path, "/api/gear/gear_1")
        XCTAssertEqual(String(data: try XCTUnwrap(patch.body), encoding: .utf8), #"{"brand":null,"defaultSports":["bike"],"retired":true}"#)
        XCTAssertEqual(Endpoints.deleteGear(id: "gear_1").method, .delete)
        XCTAssertEqual(Endpoints.restoreGear(DeletedGear(gear: gear("g", .bike).gear, activityIds: ["a"])).path, "/api/gear/restore")
        let back = Endpoints.backfillGear(id: "gear_1")
        XCTAssertEqual(back.path, "/api/gear/gear_1/backfill")
        XCTAssertEqual(String(data: try XCTUnwrap(back.body), encoding: .utf8), "{}")
        XCTAssertEqual(Endpoints.currentThresholds().path, "/api/thresholds/current")
    }

    func testListRowsAndOrder() {
        let items = [
            gear("bike", .bike, sports: [.bike], distance: 8_513_917),
            gear("worn", .shoes, sports: [.run], distance: 720_000, retireAt: 700_000, wear: .due),
            gear("soon", .shoes, sports: [.walk, .hike], distance: 650_000, retireAt: 700_000, wear: .soon),
            gear("old", .shoes, distance: 800_000, retireAt: 700_000, retired: true, retiredOn: "2026-10-03", count: 1, lastUsed: nil),
        ]
        let m = GearListModel(items, today: "2026-12-01", units: .metric)
        XCTAssertEqual(m.active.map(\.id), ["worn", "bike", "soon"], "due first, then server order")
        XCTAssertEqual(m.retired.map(\.id), ["old"])
        let bike = m.active[1]
        XCTAssertEqual(bike.distance.joined, "8,514\u{202F}km")
        XCTAssertEqual(bike.subtitle, "Default for rides")
        XCTAssertNil(bike.limitText)
        XCTAssertEqual(bike.context, "10 activities · 10h · last yesterday")
        let soon = m.active[2]
        XCTAssertEqual(soon.subtitle, "Default for walks, hikes")
        XCTAssertEqual(soon.limitText, "of 700\u{202F}km")
        XCTAssertEqual(soon.fraction ?? 0, 650.0 / 700, accuracy: 1e-9)
        XCTAssertTrue(soon.context.hasPrefix("50\u{202F}km to go · "))
        XCTAssertEqual(m.active[0].fraction, 1, "capped")
        let old = m.retired[0]
        XCTAssertEqual(old.subtitle, "Retired Sat 3 Oct 2026")
        XCTAssertNil(old.fraction)
        XCTAssertEqual(old.context, "1 activity · 10h")
        XCTAssertEqual(GearRowModel(gear("new", .other, count: 0, lastUsed: nil), today: "2026-12-01", units: .imperial).subtitle, "Other")
        XCTAssertEqual(GearText.sportsLabel([.run, .bike, .walk, .hike]), "4 sports")
        XCTAssertEqual(GearText.sportsLabel([]), "")
        XCTAssertEqual(GearText.sportChoices.prefix(4), [.bike, .run, .swim, .row])
        XCTAssertEqual(GearText.sportChoices.last, .other)
    }

    func testDraftNewAndKindSwitch() {
        var d = GearDraft(units: .metric)
        XCTAssertTrue(d.isNew)
        XCTAssertEqual(d.kind, .shoes)
        XCTAssertEqual(d.defaultSports, [.run])
        XCTAssertEqual(d.retireAt, 700)
        XCTAssertEqual(GearDraft.suggestedRetireAt(.imperial), 430)
        XCTAssertNotNil(d.validationError)
        d.setKind(.bike, units: .metric)
        XCTAssertEqual(d.defaultSports, [.bike])
        XCTAssertNil(d.retireAt, "the shoe limit goes with the kind")
        d.toggle(.run)
        d.setKind(.other, units: .metric)
        XCTAssertEqual(d.defaultSports, [.bike, .run], "edited sports stay")
        d.setKind(.shoes, units: .metric)
        XCTAssertEqual(d.retireAt, 700)
        d.name = "  Pegasus 41 "
        d.brand = " Nike "
        d.startDistance = 12.5
        XCTAssertNil(d.validationError)
        let input = d.input(units: .metric)
        XCTAssertEqual(input.name, "Pegasus 41")
        XCTAssertEqual(input.brand, "Nike")
        XCTAssertNil(input.model)
        XCTAssertEqual(input.startDistanceM, 12_500)
        XCTAssertEqual(input.retireAtM, 700_000)
        XCTAssertEqual(d.defaultsHint, "New activities of these sports get it automatically. One pair per sport: this takes over from the current default.")
        XCTAssertEqual(d.retireHint(.imperial), "Running shoes last about 370\u{2013}500 mi.")
    }

    func testDraftEditPatch() {
        var g = gear("bike", .bike, sports: [.bike], retireAt: 30_000_000)
        g.brand = "Canyon"
        g.startDistanceM = 4_200_000
        var d = GearDraft(g, units: .imperial)
        XCTAssertFalse(d.isNew)
        XCTAssertEqual(d.startDistance, 2609.8)
        XCTAssertEqual(d.retireAt, 18641.1)
        d.setKind(.other, units: .imperial)
        XCTAssertEqual(d.defaultSports, [.bike], "editing keeps the sports")
        d.brand = ""
        d.retireAt = nil
        let p = d.patch(units: .imperial)
        XCTAssertEqual(p.brand, .null)
        XCTAssertEqual(p.retireAtM, .null)
        XCTAssertEqual(p.startDistanceM ?? 0, 4_200_066, accuracy: 1, "2,609.8 mi back in metres")
        XCTAssertEqual(p.kind, .other)
    }

    func testGearInUse() throws {
        let list = [
            gear("pegasus", .shoes, sports: [.run], distance: 600_000, retireAt: 700_000),
            gear("trail", .shoes, distance: 200_000),
            gear("road", .bike, sports: [.bike]),
            gear("pedals", .other, sports: [.bike]),
            gear("strap", .other),
            gear("retired", .shoes, sports: [.walk], retired: true),
        ]
        let all = GearInUseModel(gear: list, sport: nil, today: "2026-12-01", units: .metric)
        XCTAssertEqual(all.slots.map(\.sport), [.run, .bike], "walk/hike only when an active item is their default")
        XCTAssertEqual(all.slots[0].current?.id, "pegasus")
        XCTAssertEqual(all.slots[0].options.map(\.id), ["pegasus", "trail"])
        XCTAssertEqual(all.slots[0].current?.caption, "Running shoes · 100\u{202F}km left · last used 30 Nov")
        XCTAssertEqual(all.slots[0].accessibilityLabel, "Running shoes: Pegasus. Switch")
        XCTAssertEqual(all.other.map(\.id), ["pedals", "strap"])
        XCTAssertEqual(all.other[0].caption.components(separatedBy: " · ").first, "With ride")
        XCTAssertEqual(all.other[1].caption.components(separatedBy: " · ").first, "Other kit")
        let walk = GearInUseModel(gear: list, sport: .walk, today: "2026-12-01", units: .metric)
        XCTAssertEqual(walk.slots.map(\.sport), [.walk], "the sport's own view always offers its slot")
        XCTAssertNil(walk.slots[0].current)
        XCTAssertEqual(GearInUseModel(gear: list, sport: .bike, today: "2026-12-01", units: .metric).other.map(\.id), ["pedals"])
        XCTAssertTrue(GearInUseModel(gear: [], sport: nil, today: "2026-12-01", units: .metric).isEmpty)
        XCTAssertTrue(GearInUseModel.showsGear(for: .swim))
        XCTAssertFalse(GearInUseModel.showsGear(for: .strength))
        let due = GearUseRow(gear("worn", .shoes, distance: 720_000, retireAt: 700_000, wear: .due), caption: "Running shoes", today: "2026-12-01", units: .metric)
        XCTAssertTrue(due.caption.hasPrefix("Due for retirement"))
        XCTAssertFalse(due.caption.contains("left"))
    }

    func testSwitchingTheCurrentPair() throws {
        let list = [gear("pegasus", .shoes, sports: [.run, .walk]), gear("trail", .shoes), gear("pedals", .other, sports: [.run]), gear("old", .shoes, sports: [.run], retired: true)]
        let trail = list[1]
        XCTAssertEqual(GearInUseModel.switchPatch(trail, to: .run)?.defaultSports, [.run])
        XCTAssertNil(GearInUseModel.switchPatch(list[0], to: .run), "already the current pair")
        let after = GearInUseModel.applySwitch(list, owner: "trail", sport: .run)
        XCTAssertEqual(after[0].defaultSports, [.walk], "the previous pair gives the sport up")
        XCTAssertEqual(after[1].defaultSports, [.run])
        XCTAssertEqual(after[2].defaultSports, [.run], "other kit stacks")
        XCTAssertEqual(after[3].defaultSports, [.run], "retired items keep theirs")
        let m = GearInUseModel(gear: after, sport: .run, today: "2026-12-01", units: .metric)
        XCTAssertEqual(m.slots.first?.current?.id, "trail")
    }
}

final class TrendsCopyTests: XCTestCase {
    func testSubtitleSaysSinceWhenHistoryIsShorter() {
        let today = Day("2026-11-22")!
        XCTAssertEqual(TrendRange.twelveWeeks.subtitle(today: today, historyStart: "2026-10-05"), "Since 5 Oct")
        XCTAssertEqual(TrendRange.twelveWeeks.subtitle(today: today, historyStart: "2026-01-05"), "Last 12 weeks · 31 Aug – 22 Nov")
        XCTAssertEqual(TrendRange.twelveWeeks.subtitle(today: today, historyStart: nil), "Last 12 weeks · 31 Aug – 22 Nov")
        let weeks = [makeWeek("2026-09-28"), makeWeek("2026-10-05", bySport: [totals(.run, sec: 3600, count: 1)])]
        XCTAssertEqual(TrendRange.historyStart(weeks), "2026-10-05")
        XCTAssertNil(TrendRange.historyStart([makeWeek("2026-09-28")]))
    }

    private func day(_ d: Day, load: Double, fitness: Double) -> FitnessDay {
        FitnessDay(date: d.string, load: load, plannedLoad: 0, fitness: fitness, fatigue: fitness, form: 0, formPct: nil, formZone: .neutral, ramp: nil, projected: false)
    }

    func testFitnessSentenceFromWhereHistoryBegins() {
        let today = Day("2026-11-22")!
        let start = TrendRange.twelveWeeks.startDay(today: today)
        // nothing until 5 Oct, then fitness builds from 0 to 30
        var days: [FitnessDay] = []
        var d = start
        var f = 0.0
        while d <= today {
            let trains = d >= Day("2026-10-05")!
            if trains { f += 0.6 }
            days.append(day(d, load: trains ? 50 : 0, fitness: f))
            d = d.adding(days: 1)
        }
        let s = FitnessChartModel.sentence(days: days, events: [], today: today, range: .twelveWeeks, history: days)
        XCTAssertEqual(s, "Fitness built to 29 since your history begins on 5 Oct.")
        // a seeded starting fitness: compare from it
        let seeded = days.map { var x = $0; x.fitness += 40; return x }
        XCTAssertEqual(FitnessChartModel.sentence(days: seeded, events: [], today: today, range: .twelveWeeks),
                       "Fitness rose 29 since your history begins on 5 Oct, to 69.")
        // history older than the range: unchanged wording
        let full = days.map { var x = $0; x.load = 10; return x }
        XCTAssertTrue(FitnessChartModel.sentence(days: full, events: [], today: today, range: .twelveWeeks).hasPrefix("Fitness rose 29 in 12 weeks"))
    }

    func testReadinessCopyNoLongerRepeatsToday() {
        XCTAssertEqual(TodayScreenModel.ready[.amber], "Go by feel.")
        XCTAssertEqual(TodayScreenModel.ready[.red], "Consider easing off.")
    }
}
