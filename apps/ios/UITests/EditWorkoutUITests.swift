import XCTest

/// Edit a whole workout: the steps open as workout text, edits parse into a live preview, and Save
/// writes the new structure. Same env setup as `HermesUITests`; also needs
/// HERMES_UITEST_EDIT_WORKOUT_ID (a planned workout with steps, e.g. the demo "Sweet spot 2×20′").
/// Saves to that workout: point it at a local demo server.
final class EditWorkoutUITests: XCTestCase {
    private var app: XCUIApplication!
    private var passphrase = ""
    private var shots: String?
    private var workout = ""

    override func setUpWithError() throws {
        let env = ProcessInfo.processInfo.environment
        guard let s = env["HERMES_UITEST_SERVER_URL"], !s.isEmpty, let p = env["HERMES_UITEST_PASSPHRASE"], !p.isEmpty else {
            throw XCTSkip("set HERMES_UITEST_SERVER_URL and HERMES_UITEST_PASSPHRASE")
        }
        guard let w = env["HERMES_UITEST_EDIT_WORKOUT_ID"], !w.isEmpty else { throw XCTSkip("set HERMES_UITEST_EDIT_WORKOUT_ID") }
        passphrase = p; workout = w
        shots = env["HERMES_UITEST_SCREENSHOTS"].flatMap { $0.isEmpty ? nil : $0 }
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-HermesDebugServerURL", s]
    }

    func testEditStepsAsText() throws {
        app.launch()
        signInIfNeeded()
        app.open(URL(string: "hermes://workout/\(workout)")!)
        let actions = app.buttons["Workout actions"]
        XCTAssertTrue(actions.waitForExistence(timeout: 30), "workout page")
        actions.tap()
        app.buttons["Edit"].firstMatch.tap()

        let editor = app.textViews["edit-steps-text"]
        XCTAssertTrue(editor.waitForExistence(timeout: 20), "steps load as text")
        XCTAssertTrue(waitFor(editor) { !$0.isEmpty }, "the structure formatted to text")
        XCTAssertTrue(app.staticTexts["Preview"].waitForExistence(timeout: 10), "preview of the current steps")
        shot("edit-open")

        // add a step at the end: the preview follows, Save becomes possible
        editor.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.35)).tap()
        editor.typeText("\n- 5m z1")
        let save = app.navigationBars.buttons["Save"]
        XCTAssertTrue(waitFor { save.isEnabled }, "parsed and saveable")
        shot("edit-typed")

        // a broken line shows the parser's issue and blocks saving
        editor.typeText("\n- 5x banana")
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH 'Line '")).firstMatch.waitForExistence(timeout: 10), "issue shown")
        shot("edit-issue")
        for _ in 0..<"\n- 5x banana".count { editor.typeText(XCUIKeyboardKey.delete.rawValue) }
        XCTAssertTrue(waitFor { save.isEnabled }, "valid again")

        app.buttons["Syntax"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Workout text"].waitForExistence(timeout: 5), "syntax help")
        shot("edit-syntax")
        app.navigationBars["Workout text"].buttons["Done"].tap()

        app.swipeUp()
        app.swipeUp()
        shot("edit-lower")

        save.tap()
        XCTAssertTrue(actions.waitForExistence(timeout: 20), "back on the workout page")
        shot("edit-saved")
    }

    // MARK: Helpers

    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id] }

    private func waitFor(timeout: TimeInterval = 10, _ ok: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if ok() { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        return false
    }

    private func waitFor(_ e: XCUIElement, timeout: TimeInterval = 10, _ ok: (String) -> Bool) -> Bool {
        waitFor(timeout: timeout) { e.exists && ok((e.value as? String) ?? "") }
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
