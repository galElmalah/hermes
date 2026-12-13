import XCTest

/// The structured step editor on "New workout" and "Edit workout": templates, the inline repeat
/// count, undo, the step and repeat sheets, drag to reorder, a sport change that leaves targets the
/// new sport cannot use, and Save writing the new structure. Same env setup as `HermesUITests`; also
/// needs HERMES_UITEST_EDIT_WORKOUT_ID (a planned run with a repeat, e.g. the demo "Track 12×400 m")
/// and optionally HERMES_UITEST_STRENGTH_WORKOUT_ID (a strength session, for a screenshot).
/// Writes to the server (a new workout; the edited one is changed and changed back): point it at a
/// local demo server.
final class EditWorkoutUITests: XCTestCase {
    private var app: XCUIApplication!
    private var passphrase = ""
    private var shots: String?
    private var workout = ""
    private var strength: String?

    override func setUpWithError() throws {
        let env = ProcessInfo.processInfo.environment
        guard let s = env["HERMES_UITEST_SERVER_URL"], !s.isEmpty, let p = env["HERMES_UITEST_PASSPHRASE"], !p.isEmpty else {
            throw XCTSkip("set HERMES_UITEST_SERVER_URL and HERMES_UITEST_PASSPHRASE")
        }
        guard let w = env["HERMES_UITEST_EDIT_WORKOUT_ID"], !w.isEmpty else { throw XCTSkip("set HERMES_UITEST_EDIT_WORKOUT_ID") }
        passphrase = p; workout = w
        strength = env["HERMES_UITEST_STRENGTH_WORKOUT_ID"].flatMap { $0.isEmpty ? nil : $0 }
        shots = env["HERMES_UITEST_SCREENSHOTS"].flatMap { $0.isEmpty ? nil : $0 }
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-HermesDebugServerURL", s]
    }

    /// Build an interval run from a template, edit it, reorder it, switch it to a ride, add it.
    func testNewWorkoutWithSteps() throws {
        app.launch()
        signInIfNeeded()
        app.open(URL(string: "hermes://new/2027-02-14")!)
        let add = element("steps-add")
        XCTAssertTrue(add.waitForExistence(timeout: 20), "new workout with the step editor")
        XCTAssertFalse(element("steps-undo").exists, "nothing to undo yet")
        pause(1)
        shot("new-empty")

        // a template fills the steps: wu, 6×(400 m, 90 s), cd → rows 0 wu · 1 repeat · 2, 3 · 4 add-to-repeat · 5 cd
        let template = element("template-run-400")
        XCTAssertTrue(template.waitForExistence(timeout: 5), "templates offered while empty")
        template.tap()
        let count = element("repeat-count")
        XCTAssertTrue(count.waitForExistence(timeout: 5), "the repeat and its count")
        XCTAssertEqual(count.value as? String, "6 times")
        XCTAssertTrue(element("step-row-0").exists && element("repeat-row-1").exists && element("step-row-2").exists,
                      "warm-up, then the repeat and its steps")

        // inline count: + then undo
        count.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
        XCTAssertTrue(waitFor { (count.value as? String) == "7 times" }, "count went up")
        element("steps-undo").tap()
        XCTAssertTrue(waitFor { (count.value as? String) == "6 times" }, "undo")
        pause(0.5)
        shot("new-intervals")

        // the step sheet: tap the 400 m rep
        element("step-row-2").tap()
        XCTAssertTrue(app.navigationBars["Edit step"].waitForExistence(timeout: 5), "step sheet")
        pause(0.8)
        shot("step-sheet")
        app.navigationBars["Edit step"].buttons["Cancel"].tap()
        XCTAssertTrue(waitFor { !self.app.navigationBars["Edit step"].exists })

        // the repeat sheet
        element("repeat-row-1").tap()
        XCTAssertTrue(app.navigationBars["Repeat"].waitForExistence(timeout: 5), "repeat sheet")
        pause(0.8)
        shot("repeat-sheet")
        app.navigationBars["Repeat"].buttons["Cancel"].tap()
        XCTAssertTrue(waitFor { !self.app.navigationBars["Repeat"].exists })

        // drag to reorder with the handles: the recovery out of the repeat to the top, then undo
        let first = element("step-row-0")
        let firstLabel = first.label
        element("steps-reorder").tap()
        pause(0.8)
        shot("new-reorder")
        let handles = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Reorder '"))
        XCTAssertTrue(handles.firstMatch.waitForExistence(timeout: 5), "reorder handles")
        let recoveryHandle = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Reorder Recovery'")).firstMatch
        let topHandle = handles.element(boundBy: 0)
        recoveryHandle.press(forDuration: 0.4, thenDragTo: topHandle, withVelocity: 300, thenHoldForDuration: 0.4)
        pause(0.8)
        shot("new-reordered")
        XCTAssertTrue(waitFor { handles.element(boundBy: 0).label.hasPrefix("Reorder Recovery") }, "the recovery moved to the top")
        for _ in 0..<4 where !element("steps-reorder").exists { app.swipeDown() }
        element("steps-reorder").tap()
        element("steps-undo").tap()
        XCTAssertTrue(waitFor { self.element("step-row-0").label == firstLabel }, "undo the move")

        // switch to a ride: the pace targets do not fit, clear them
        app.buttons["workout-sport"].tap()
        app.buttons["Ride"].firstMatch.tap()
        let clear = element("steps-clear-misfits")
        if clear.waitForExistence(timeout: 5) {
            pause(0.5)
            shot("new-sport-change")
            clear.tap()
            XCTAssertTrue(waitFor { !clear.exists }, "targets cleared")
        }

        let addWorkout = element("new-workout-add")
        for _ in 0..<8 where !(addWorkout.exists && addWorkout.isHittable) { app.swipeUp() }
        addWorkout.tap()
        XCTAssertTrue(waitFor(timeout: 20) { !add.exists }, "added and closed")
    }

    /// Edit a planned interval session: change the repeat count, save, and change it back.
    func testEditWorkoutSteps() throws {
        app.launch()
        signInIfNeeded()
        openEditor(workout)
        let count = element("repeat-count").firstMatch
        XCTAssertTrue(count.waitForExistence(timeout: 20), "steps with a repeat")
        let before = (count.value as? String) ?? ""
        pause(1)
        shot("edit-open")

        let save = app.navigationBars.buttons["Save"]
        XCTAssertFalse(save.isEnabled, "nothing changed yet")
        count.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
        XCTAssertTrue(waitFor { (count.value as? String) != before }, "count changed")
        XCTAssertTrue(waitFor { save.isEnabled }, "saveable")
        save.tap()
        XCTAssertTrue(app.buttons["Workout actions"].waitForExistence(timeout: 20), "back on the workout page")
        shot("edit-saved")

        // and back
        openEditor(workout, fromWorkoutPage: true)
        XCTAssertTrue(count.waitForExistence(timeout: 20))
        XCTAssertTrue(waitFor { (count.value as? String) != before }, "the saved count came back from the server")
        count.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.5)).tap()
        XCTAssertTrue(waitFor { (count.value as? String) == before })
        save.tap()
        XCTAssertTrue(app.buttons["Workout actions"].waitForExistence(timeout: 20))

        if let strength {
            openEditor(strength)
            XCTAssertTrue(element("step-row-0").waitForExistence(timeout: 20), "strength editor")
            pause(1)
            shot("edit-strength")
        }
    }

    // MARK: Helpers

    private func openEditor(_ id: String, fromWorkoutPage: Bool = false) {
        if !fromWorkoutPage { app.open(URL(string: "hermes://workout/\(id)")!) }
        let actions = app.buttons["Workout actions"]
        XCTAssertTrue(actions.waitForExistence(timeout: 30), "workout page")
        actions.tap()
        app.buttons["Edit"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Edit workout"].waitForExistence(timeout: 10), "edit screen")
    }

    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id] }

    private func pause(_ s: TimeInterval) { RunLoop.current.run(until: Date().addingTimeInterval(s)) }

    private func waitFor(timeout: TimeInterval = 10, _ ok: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if ok() { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        return false
    }

    private func signInIfNeeded() {
        let field = app.secureTextFields["passphrase"]
        let todayTab = app.tabBars.buttons["Today"]
        if field.waitForExistence(timeout: 8) {
            field.tap()
            field.typeText(passphrase)
            app.buttons["sign-in"].tap()
        }
        XCTAssertTrue(todayTab.waitForExistence(timeout: 30), "signed in")
    }

    private func shot(_ name: String) {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let shots {
            try? FileManager.default.createDirectory(atPath: shots, withIntermediateDirectories: true)
            try? png.write(to: URL(fileURLWithPath: shots).appendingPathComponent("\(name).png"))
        }
    }
}
