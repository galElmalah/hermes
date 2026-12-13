import XCTest
@testable import CadenceKit

/// "Edit workout": the steps are edited as structure and sent as `structure` (what the server stores
/// and returns), alongside only the other fields that changed.
final class WorkoutEditDraftTests: XCTestCase {
    private func structured() throws -> PlannedWorkout { try Fixtures.decode(PlannedWorkout.self, "workout_structured") }

    private func unstructured() throws -> PlannedWorkout {
        var w = try structured()
        w.structure = nil
        w.plannedDurationSec = 3600
        w.description = nil
        w.preNote = nil
        return w
    }

    private func keys(_ p: WorkoutPatch) throws -> Set<String> {
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONCoding.encode(p)) as? [String: Any])
        return Set(json.keys)
    }

    func testUntouchedDraftSendsNothing() throws {
        let w = try structured()
        let d = WorkoutEditDraft(w)
        XCTAssertEqual(d.steps.nodes, w.structure?.steps)
        XCTAssertTrue(d.hasSteps)
        XCTAssertFalse(d.stepsChanged(from: w))
        XCTAssertNil(d.patch(from: w))
        XCTAssertTrue(d.isValid(original: w))
    }

    func testEditedStepsSendTheWholeStructure() throws {
        let w = try structured()
        var d = WorkoutEditDraft(w)
        XCTAssertTrue(d.steps.setCount(at: [1], 3))
        XCTAssertTrue(d.stepsChanged(from: w))
        let p = try XCTUnwrap(d.patch(from: w))
        XCTAssertEqual(try keys(p), ["structure"])
        guard case .value(let s) = p.structure else { return XCTFail("expected a structure") }
        XCTAssertEqual(s.steps.map(\.id), ["s1", "s4", "s5"], "ids are kept")
        XCTAssertEqual(s.steps[1].count, 3)

        // undo back to the original: nothing to send again
        XCTAssertTrue(d.steps.undo())
        XCTAssertNil(d.patch(from: w))
    }

    func testStepsWithAZeroDurationBlockSaving() throws {
        let w = try structured()
        var d = WorkoutEditDraft(w)
        d.steps.replace(at: [0], with: .step(id: "x", role: .warmup, measure: .time(0)))
        XCTAssertFalse(d.isValid(original: w))
        XCTAssertEqual(d.steps.errors, ["A step has no duration"])
    }

    func testClearingStepsSendsNullAndTheDuration() throws {
        let w = try structured()
        var d = WorkoutEditDraft(w)
        d.steps.replaceAll([])
        XCTAssertFalse(d.hasSteps)
        let p = try XCTUnwrap(d.patch(from: w))
        XCTAssertEqual(p.structure, .null)
        XCTAssertEqual(p.plannedDurationSec, .value(72 * 60))
        XCTAssertTrue(d.isValid(original: w))
    }

    func testAddingStepsToAnUnstructuredWorkout() throws {
        let w = try unstructured()
        var d = WorkoutEditDraft(w)
        XCTAssertFalse(d.hasSteps)
        d.durationMin = 50
        XCTAssertEqual(try d.patch(from: w).map(keys), ["plannedDurationSec"])

        d.steps.add(StepPresets.node(.active, context: StepContext(sport: .bike)))
        XCTAssertTrue(d.hasSteps)
        let p = try XCTUnwrap(d.patch(from: w))
        XCTAssertEqual(try keys(p), ["structure"], "duration comes from the steps")
    }

    func testSportChangeKeepsTheSteps() throws {
        let w = try structured()
        var d = WorkoutEditDraft(w)
        d.sport = .run
        let p = try XCTUnwrap(d.patch(from: w))
        XCTAssertEqual(try keys(p), ["sport"])
    }

    func testDetailsAndNotes() throws {
        let w = try structured()
        var d = WorkoutEditDraft(w)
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

        d = WorkoutEditDraft(w)
        d.description = (w.description ?? "") + "  "
        XCTAssertNil(d.patch(from: w), "whitespace around a note is not a change")
    }

    func testStructureRoundTripsThroughJSONUnchanged() throws {
        // what the editor sends is exactly what the server returned (no lossy text step in between)
        let w = try structured()
        var d = WorkoutEditDraft(w)
        d.steps.duplicate(at: [1, 0])
        let data = try JSONCoding.encode(try XCTUnwrap(d.steps.structure))
        let back = try JSONCoding.makeDecoder().decode(WorkoutStructure.self, from: data)
        XCTAssertEqual(back, d.steps.structure)
        // and it has the server's shape: kind/id on every node, no nulls for absent fields
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let steps = try XCTUnwrap(json["steps"] as? [[String: Any]])
        XCTAssertEqual(steps[1]["kind"] as? String, "repeat")
        XCTAssertNil(steps[1]["role"], "repeats carry no role")
        let inner = try XCTUnwrap(steps[1]["steps"] as? [[String: Any]])
        XCTAssertEqual(inner.count, 3)
        XCTAssertNotEqual(inner[0]["id"] as? String, inner[1]["id"] as? String, "the copy has a fresh id")
        XCTAssertEqual((inner[1]["measure"] as? [String: Any])?["type"] as? String, "time")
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
        XCTAssertEqual(WorkoutTextHelp.plainText("- \u{201C}Walk back\u{201D} 70s // don\u{2019}t"), "- \"Walk back\" 70s // don't")
        XCTAssertEqual(WorkoutTextHelp.plainText("- 10m z2"), "- 10m z2")
    }
}
