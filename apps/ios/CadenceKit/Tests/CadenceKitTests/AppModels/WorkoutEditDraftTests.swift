import XCTest
@testable import CadenceKit

final class WorkoutEditDraftTests: XCTestCase {
    private let text = "- wu 12m ramp 50-75%\n2x\n  - 20m 85-89%\n  - r 5m 50-55%\n- cd 10m 50%"

    private func structured() throws -> PlannedWorkout { try Fixtures.decode(PlannedWorkout.self, "workout_structured") }

    private func unstructured() throws -> PlannedWorkout {
        var w = try structured()
        w.structure = nil
        w.plannedDurationSec = 3600
        w.description = nil
        w.preNote = nil
        return w
    }

    private func parse(_ text: String, _ sport: Sport, steps: Int = 1, issues: [TextIssue] = []) -> StepsTextParse {
        let nodes = (0..<steps).map { StructureNode.step(id: "n\($0)", role: .active, measure: .time(600)) }
        return StepsTextParse(text: text, sport: sport, structure: WorkoutStructure(steps: nodes), issues: issues)
    }

    private func keys(_ p: WorkoutPatch) throws -> Set<String> {
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONCoding.encode(p)) as? [String: Any])
        return Set(json.keys)
    }

    func testStepsWaitForTheirTextAndUntouchedTextSendsNothing() throws {
        let w = try structured()
        var d = WorkoutEditDraft(w)
        XCTAssertFalse(d.stepsReady)
        XCTAssertFalse(d.needsParse)
        XCTAssertTrue(d.hasSteps(original: w))
        XCTAssertNil(d.patch(from: w))
        XCTAssertTrue(d.isValid(original: w))

        d.stepsLoaded(text)
        XCTAssertTrue(d.stepsReady)
        XCTAssertEqual(d.stepsText, text)
        d.stepsLoaded("ignored")
        XCTAssertEqual(d.stepsText, text, "the first formatted text wins")

        d.stepsText = text + "\n\n  "
        XCTAssertFalse(d.stepsChanged(from: w), "trailing blank lines are not an edit")
        XCTAssertNil(d.patch(from: w))
    }

    func testEditedStepsNeedAParseWithoutErrors() throws {
        let w = try structured()
        var d = WorkoutEditDraft(w, stepsText: text)
        d.stepsText = text.replacingOccurrences(of: "2x", with: "3x")
        XCTAssertTrue(d.stepsChanged(from: w))
        XCTAssertTrue(d.needsParse)
        XCTAssertNil(d.patch(from: w), "nothing to send until the text is parsed")
        XCTAssertFalse(d.isValid(original: w))

        d.parsed = parse(d.stepsText, .bike, issues: [TextIssue(line: 2, col: 1, message: "Bad", severity: "error")])
        XCTAssertFalse(d.needsParse)
        XCTAssertFalse(d.isValid(original: w), "errors block saving")

        d.parsed = parse(d.stepsText, .bike, steps: 3, issues: [TextIssue(line: 1, col: 1, message: "Hm", severity: "warning")])
        XCTAssertTrue(d.isValid(original: w), "warnings don't")
        let p = try XCTUnwrap(d.patch(from: w))
        XCTAssertEqual(try keys(p), ["structure"])
        guard case .value(let s) = p.structure else { return XCTFail("expected a structure") }
        XCTAssertEqual(s.steps.count, 3)

        d.stepsText += " "  // stale parse no longer matches
        XCTAssertTrue(d.needsParse)
        XCTAssertNil(d.currentParse)
    }

    func testClearingStepsSendsNullAndTheDuration() throws {
        let w = try structured()
        var d = WorkoutEditDraft(w, stepsText: text)
        d.stepsText = "  \n"
        XCTAssertFalse(d.needsParse, "empty text needs no server")
        XCTAssertFalse(d.hasSteps(original: w))
        let p = try XCTUnwrap(d.patch(from: w))
        XCTAssertEqual(p.structure, .null)
        XCTAssertEqual(p.plannedDurationSec, .value(72 * 60))
        XCTAssertTrue(d.isValid(original: w))
    }

    func testAddingStepsToAnUnstructuredWorkout() throws {
        let w = try unstructured()
        var d = WorkoutEditDraft(w)
        XCTAssertTrue(d.stepsReady)
        XCTAssertEqual(d.stepsText, "")
        XCTAssertFalse(d.hasSteps(original: w))
        d.durationMin = 50
        XCTAssertEqual(try d.patch(from: w).map(keys), ["plannedDurationSec"])

        d.stepsText = "- 50m z2"
        XCTAssertTrue(d.hasSteps(original: w), "pending text is assumed to be steps")
        d.parsed = parse(d.stepsText, .bike)
        let p = try XCTUnwrap(d.patch(from: w))
        XCTAssertEqual(try keys(p), ["structure"], "duration comes from the steps")
    }

    func testSportChangeReparsesTheSteps() throws {
        let w = try structured()
        var d = WorkoutEditDraft(w, stepsText: text)
        d.sport = .run
        XCTAssertTrue(d.stepsChanged(from: w))
        XCTAssertTrue(d.needsParse)
        d.parsed = parse(text, .bike)
        XCTAssertNil(d.currentParse, "a parse for the old sport doesn't count")
        d.parsed = parse(text, .run, steps: 4)
        let p = try XCTUnwrap(d.patch(from: w))
        XCTAssertEqual(p.sport, .run)
        XCTAssertEqual(try keys(p), ["sport", "structure"])
    }

    func testDetailsAndNotes() throws {
        let w = try structured()
        var d = WorkoutEditDraft(w, stepsText: text)
        XCTAssertEqual(d.description, w.description)
        d.isKey = false
        d.intensity = .threshold
        d.description = "  "
        d.preNote = "Fuel: 60 g/h\n"
        let p = try XCTUnwrap(d.patch(from: w))
        XCTAssertEqual(p.isKey, false)
        XCTAssertEqual(p.intensity, .threshold)
        XCTAssertEqual(p.description, .null)
        XCTAssertEqual(p.preNote, .value("Fuel: 60 g/h"))
        XCTAssertEqual(try keys(p), ["isKey", "intensity", "description", "preNote"])

        d = WorkoutEditDraft(w, stepsText: text)
        d.description = (w.description ?? "") + "  "
        XCTAssertNil(d.patch(from: w), "whitespace around a note is not a change")
    }

    func testParseAndFormatRequests() throws {
        let (client, _) = makeClient(MockTransport([]))
        let r = client.makeRequest(Endpoints.parseWorkoutText(sport: .run, text: "- 10m z2", date: "2026-12-07"), token: "t")
        XCTAssertEqual(r.httpMethod, "POST")
        XCTAssertEqual(r.url?.path, "/api/workouts/parse")
        XCTAssertEqual(r.jsonBody?["sport"] as? String, "run")
        XCTAssertEqual(r.jsonBody?["text"] as? String, "- 10m z2")
        XCTAssertEqual(r.jsonBody?["date"] as? String, "2026-12-07")

        let s = WorkoutStructure(steps: [.step(id: "a", role: .active, measure: .time(600))])
        let f = client.makeRequest(Endpoints.formatWorkoutText(sport: .run, structure: s, units: .imperial), token: "t")
        XCTAssertEqual(f.url?.path, "/api/workouts/format")
        XCTAssertEqual(f.jsonBody?["units"] as? String, "imperial")
        XCTAssertNotNil(f.jsonBody?["structure"])
        let f2 = client.makeRequest(Endpoints.formatWorkoutText(sport: .run, structure: s, units: .unknown), token: "t")
        XCTAssertNil(f2.jsonBody?["units"])
    }

    func testDecodesParseResponse() throws {
        let body = #"{"structure":{"steps":[{"kind":"step","id":"x1","role":"active","measure":{"type":"time","sec":600}}]},"issues":[{"line":2,"col":3,"message":"Unknown token","severity":"warning"}],"meta":{"tags":["hills"],"isKey":true}}"#
        let r = try JSONCoding.makeDecoder().decode(WorkoutTextParse.self, from: Data(body.utf8))
        XCTAssertEqual(r.structure.steps.count, 1)
        XCTAssertEqual(r.issues.first?.isError, false)
        XCTAssertEqual(r.meta?.isKey, true)
        XCTAssertNil(r.title)
    }

    func testPlainTextUndoesSmartQuotes() {
        XCTAssertEqual(WorkoutEditDraft.plainText("- \u{201C}Walk back\u{201D} 70s // don\u{2019}t"), "- \"Walk back\" 70s // don't")
        XCTAssertEqual(WorkoutEditDraft.plainText("- 10m z2"), "- 10m z2")
    }
}
