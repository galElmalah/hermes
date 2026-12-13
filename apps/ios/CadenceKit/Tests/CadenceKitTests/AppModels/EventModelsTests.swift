import XCTest
@testable import CadenceKit

/// event_detail.json: the demo half marathon 41 days out (goal 1:30:00, taper period, projected
/// form). event_detail_past.json: the demo 10K, raced in 41:09 against a 40:00 goal.
final class EventModelsTests: XCTestCase {
    func testUpcomingEventPage() throws {
        let d = try Fixtures.decode(EventDetail.self, "event_detail")
        XCTAssertEqual(d.today, "2026-11-23", "fixture changed: update the expectations below")
        let m = EventScreenModel.build(event: d.event, detail: d, today: "2000-01-01", units: .metric)
        XCTAssertEqual(m.name, "Riu Ter Half Marathon")
        XCTAssertEqual(m.priorityText, "B race \u{00B7} Important")
        XCTAssertEqual(m.dateLine, "Sunday 3 January 2027 \u{00B7} 09:00")
        XCTAssertEqual(m.daysTo, 41)
        XCTAssertEqual(m.countdownValue, "41")
        XCTAssertEqual(m.countdownUnit, "days to go")
        XCTAssertEqual(m.weeksText, "5 weeks 6 days")
        XCTAssertFalse(m.isPast)
        XCTAssertEqual(m.status, .planned)
        XCTAssertEqual(m.sportText, "Run \u{00B7} 21.1\u{2009}km".replacingOccurrences(of: "\u{2009}", with: Format.unitSpace))
        XCTAssertEqual(m.stats.map(\.label), ["Distance", "Goal time", "Target pace"])
        XCTAssertEqual(m.stats[1].value, "1:30:00")
        XCTAssertEqual(m.stats[2].value, "4:16")
        XCTAssertEqual(m.stats[2].unit, "/km")
        XCTAssertEqual(m.goalText, "Even pace, strong last 5 km")
        XCTAssertEqual(m.url?.absoluteString, "https://example.com/riu-ter-half")
        XCTAssertNotNil(m.description)
        XCTAssertEqual(m.phaseTitle, "HM taper")
        XCTAssertEqual(m.phaseDetail, "Taper \u{00B7} week 1 of 1")
        XCTAssertEqual(m.fitnessNow.map(\.label), ["Form", "Fitness", "Fatigue"])
        XCTAssertEqual(m.eventDayTitle, "Projected for race day")
        XCTAssertEqual(m.formZone, .transition)
        XCTAssertNil(m.result)
        XCTAssertTrue(m.resultStats.isEmpty)
    }

    func testPastEventResultAgainstGoal() throws {
        let d = try Fixtures.decode(EventDetail.self, "event_detail_past")
        let m = EventScreenModel.build(event: d.event, detail: d, today: d.today, units: .metric)
        XCTAssertTrue(m.isPast)
        XCTAssertEqual(m.countdownUnit, "days ago")
        XCTAssertEqual(m.status, .completed)
        XCTAssertEqual(m.eventDayTitle, "On race day")
        XCTAssertTrue(m.fitnessNow.isEmpty, "today's fitness is noise once the race is over")
        XCTAssertEqual(m.result?.id, "act_3lr8t0sy2o")
        XCTAssertEqual(m.resultStats.map(\.label), ["Time", "Goal", "Over goal", "Average"])
        XCTAssertEqual(m.resultStats[0].value, "41:09")
        XCTAssertEqual(m.resultStats[2].value, "+1:09")
        XCTAssertEqual(m.beatGoal, false)
        XCTAssertTrue(m.candidates.isEmpty, "the linked activity is not offered again")
    }

    func testWorksWithoutDetail() {
        let e = Event(id: "evt_1", date: "2027-03-07", name: "Spring 10K", priority: .a, sport: .run, distanceM: 10000,
                      goalTimeSec: 2370, resultTimeSec: nil)
        let m = EventScreenModel.build(event: e, detail: nil, today: "2027-03-06", units: .metric)
        XCTAssertEqual(m.countdownValue, "1")
        XCTAssertEqual(m.countdownUnit, "day to go")
        XCTAssertNil(m.weeksText)
        XCTAssertEqual(m.stats.last?.value, "3:57")
        XCTAssertNil(m.phaseTitle)
        XCTAssertTrue(m.eventDay.isEmpty)
        let raceDay = EventScreenModel.build(event: e, detail: nil, today: "2027-03-07", units: .metric)
        XCTAssertEqual(raceDay.countdownValue, "Today")
        // a bike event shows a target speed instead of a pace
        let bike = Event(id: "evt_2", date: "2027-06-01", name: "Gran fondo", priority: .b, sport: .bike, distanceM: 120_000, goalTimeSec: 14_400)
        let b = EventScreenModel.build(event: bike, detail: nil, today: "2027-03-06", units: .metric)
        XCTAssertEqual(b.stats.last?.label, "Target speed")
        XCTAssertEqual(b.stats.last?.value, "30.0")
    }

    func testOfficialTimeBeatsGoal() {
        let e = Event(id: "evt_1", date: "2026-01-04", name: "5K", priority: .c, sport: .run, distanceM: 5000, goalTimeSec: 1200,
                      status: .completed, resultTimeSec: 1185)
        let m = EventScreenModel.build(event: e, detail: nil, today: "2026-02-01", units: .metric)
        XCTAssertEqual(m.resultStats.first?.label, "Official time")
        XCTAssertEqual(m.resultStats[2].label, "Under goal")
        XCTAssertEqual(m.resultStats[2].value, "\u{2212}0:15")
        XCTAssertEqual(m.beatGoal, true)
    }

    func testDraftSendsOnlyWhatChanged() throws {
        let d = try Fixtures.decode(EventDetail.self, "event_detail")
        let e = d.event
        var draft = EventEditDraft(e)
        XCTAssertNil(draft.patch(from: e), "an untouched form changes nothing")
        XCTAssertTrue(draft.isValid)
        XCTAssertEqual(draft.targetText(units: .metric), "4:16\(Format.unitSpace)/km")

        draft.goalTimeSec = 5280
        draft.status = .completed
        draft.location = "  "
        draft.url = "example.org/race"
        draft.startTime = nil
        let p = try XCTUnwrap(draft.patch(from: e))
        XCTAssertEqual(p.goalTimeSec, .value(5280))
        XCTAssertEqual(p.status, .value(.completed))
        XCTAssertEqual(p.location, .null)
        XCTAssertEqual(p.url, .value("https://example.org/race"))
        XCTAssertEqual(p.startTime, .null)
        XCTAssertNil(p.name)
        XCTAssertNil(p.description)

        let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(p)) as? [String: Any]
        XCTAssertEqual(Set(json?.keys.map { $0 } ?? []), ["goalTimeSec", "status", "location", "url", "startTime"])
        XCTAssertTrue(json?["location"] is NSNull)

        // back to planned clears the status
        var back = EventEditDraft(Event(id: "x", date: "2027-01-01", name: "R", priority: .b, status: .dns))
        back.status = .planned
        XCTAssertEqual(back.patch(from: Event(id: "x", date: "2027-01-01", name: "R", priority: .b, status: .dns))?.status, .null)
    }

    func testDraftValidation() {
        var d = EventEditDraft(Event(id: "x", date: "2027-01-01", name: "Race", priority: .a))
        d.name = "   "
        XCTAssertFalse(d.isValid)
        d.name = "Race"
        d.url = "not a url"
        XCTAssertFalse(d.isValid)
        d.url = "https://example.com"
        XCTAssertTrue(d.isValid)
        XCTAssertNil(EventEditDraft.normalizedURL("ftp://example.com"))
        XCTAssertNil(EventEditDraft.normalizedURL("localhost"))
    }

    func testOldEventJsonStillDecodes() throws {
        let events = try Fixtures.decode([Event].self, "events")
        XCTAssertFalse(events.isEmpty)
        XCTAssertNil(events[0].status)
        XCTAssertEqual(events[0].effectiveStatus, .planned)
        let tolerant = #"{"id":"e","date":"2027-01-01","name":"R","priority":"A","status":"postponed"}"#
        XCTAssertEqual(try APIClient.decode(Event.self, from: Data(tolerant.utf8)).status, .unknown)
    }
}
