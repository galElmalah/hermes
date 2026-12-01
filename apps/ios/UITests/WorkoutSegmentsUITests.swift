import XCTest

/// Workout step profile: a tap on a segment shows its details (the phone's version of the web's
/// hover), a sideways slide moves through segments, ✕ clears. Plus the time-zone notice on Today
/// when the account's zone is not the device's. Same env setup as `HermesUITests`; also needs
/// HERMES_UITEST_WORKOUT_ID (a planned workout with a repeat, e.g. the demo "Sweet spot 2×20′").
final class WorkoutSegmentsUITests: XCTestCase {
    private var app: XCUIApplication!
    private var passphrase = ""
    private var shots: String?
    private var workout = ""

    override func setUpWithError() throws {
        let env = ProcessInfo.processInfo.environment
        guard let s = env["HERMES_UITEST_SERVER_URL"], !s.isEmpty, let p = env["HERMES_UITEST_PASSPHRASE"], !p.isEmpty else {
            throw XCTSkip("set HERMES_UITEST_SERVER_URL and HERMES_UITEST_PASSPHRASE")
        }
        guard let w = env["HERMES_UITEST_WORKOUT_ID"], !w.isEmpty else { throw XCTSkip("set HERMES_UITEST_WORKOUT_ID") }
        passphrase = p; workout = w
        shots = env["HERMES_UITEST_SCREENSHOTS"].flatMap { $0.isEmpty ? nil : $0 }
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-HermesDebugServerURL", s]
    }

    func testSegmentDetails() throws {
        app.launch()
        signInIfNeeded()
        app.open(URL(string: "hermes://workout/\(workout)")!)
        let chart = element("step-profile")
        XCTAssertTrue(chart.waitForExistence(timeout: 30), "step profile")
        for _ in 0..<8 where !chart.isHittable || chart.frame.maxY > app.windows.firstMatch.frame.maxY - 140 {
            app.swipeUp(velocity: .slow)
        }
        let readout = element("step-profile-readout")
        XCTAssertTrue(readout.exists)
        XCTAssertTrue(readout.label.contains("Tap a segment"), "hint before a tap: \(readout.label)")

        // the middle of a 2×20′ session is inside a rep
        chart.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.7)).tap()
        XCTAssertTrue(waitFor(readout, contains: "Rep"), "a rep's details: \(readout.label)")
        let first = readout.label
        XCTAssertTrue(first.contains("–"), "time span shown")
        shot("segment-tapped")

        // slide sideways → another segment
        chart.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.7))
            .press(forDuration: 0.05, thenDragTo: chart.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.7)))
        XCTAssertTrue(waitFor(readout) { $0 != first }, "slide moved the selection")
        shot("segment-slid")

        app.buttons["step-profile-clear"].tap()
        XCTAssertTrue(waitFor(readout, contains: "Tap a segment"), "cleared")
    }

    /// The demo account is on Europe/Madrid; run the simulator in another zone (the host's) to see it.
    func testTimeZoneNotice() throws {
        app.launch()
        signInIfNeeded()
        let notice = element("tz-notice")
        guard notice.waitForExistence(timeout: 20) else {
            throw XCTSkip("the simulator is in the account's time zone")
        }
        shot("tz-notice")
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'Madrid'")).firstMatch.exists, "names the account's zone")
        app.buttons["tz-use-device"].tap()
        XCTAssertTrue(waitUntilGone(notice, timeout: 15), "fixed in one tap")
        // and it stays fixed after a relaunch (saved on the server)
        app.terminate()
        app.launch()
        XCTAssertTrue(app.tabBars.buttons["Today"].waitForExistence(timeout: 30))
        XCTAssertFalse(element("tz-notice").waitForExistence(timeout: 8))
    }

    // MARK: Helpers

    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id] }

    private func waitFor(_ e: XCUIElement, contains text: String, timeout: TimeInterval = 8) -> Bool {
        waitFor(e, timeout: timeout) { $0.contains(text) }
    }

    private func waitFor(_ e: XCUIElement, timeout: TimeInterval = 8, _ ok: (String) -> Bool) -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if e.exists, ok(e.label) { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        return false
    }

    private func waitUntilGone(_ e: XCUIElement, timeout: TimeInterval) -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if !e.exists { return true }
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
