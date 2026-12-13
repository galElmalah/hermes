import XCTest

/// Races / goals and the week view. The event page shows the countdown, goal time + target pace,
/// period and notes and opens the edit form; in week mode the chosen day's race and sessions sit
/// right under the strip, before the week summary. Same env setup as `HermesUITests`; also needs
/// HERMES_UITEST_EVENT_ID and HERMES_UITEST_EVENT_DATE (an upcoming race with a goal time, e.g.
/// the demo half marathon).
final class CalendarEventUITests: XCTestCase {
    private var app: XCUIApplication!
    private var passphrase = ""
    private var shots: String?
    private var eventId = ""
    private var eventDate = ""

    override func setUpWithError() throws {
        let env = ProcessInfo.processInfo.environment
        guard let s = env["HERMES_UITEST_SERVER_URL"], !s.isEmpty, let p = env["HERMES_UITEST_PASSPHRASE"], !p.isEmpty else {
            throw XCTSkip("set HERMES_UITEST_SERVER_URL and HERMES_UITEST_PASSPHRASE")
        }
        guard let e = env["HERMES_UITEST_EVENT_ID"], !e.isEmpty, let d = env["HERMES_UITEST_EVENT_DATE"], !d.isEmpty else {
            throw XCTSkip("set HERMES_UITEST_EVENT_ID and HERMES_UITEST_EVENT_DATE")
        }
        passphrase = p; eventId = e; eventDate = d
        shots = env["HERMES_UITEST_SCREENSHOTS"].flatMap { $0.isEmpty ? nil : $0 }
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-HermesDebugServerURL", s]
    }

    func testEventPageAndEdit() throws {
        app.launch()
        signInIfNeeded()
        app.open(URL(string: "hermes://event/\(eventId)")!)
        XCTAssertTrue(app.staticTexts["Goal time"].waitForExistence(timeout: 30), "goal time stat")
        XCTAssertTrue(app.staticTexts["Target pace"].exists || app.staticTexts["Target speed"].exists, "target pace from goal time + distance")
        RunLoop.current.run(until: Date().addingTimeInterval(1.5))
        shot("event-top")
        app.swipeUp(velocity: .slow)
        RunLoop.current.run(until: Date().addingTimeInterval(1))
        shot("event-scrolled")

        app.buttons["Race actions"].tap()
        app.buttons["Edit"].tap()
        XCTAssertTrue(element("event-edit-name").waitForExistence(timeout: 15), "edit form")
        RunLoop.current.run(until: Date().addingTimeInterval(1))
        shot("event-edit")
        app.swipeUp(velocity: .slow)
        shot("event-edit-scrolled")
    }

    func testWeekViewPutsTheDayFirst() throws {
        app.launch()
        signInIfNeeded()
        // focus the calendar on the race day, then come back from the day page
        app.open(URL(string: "hermes://calendar/\(eventDate)")!)
        RunLoop.current.run(until: Date().addingTimeInterval(2))
        app.navigationBars.buttons.element(boundBy: 0).tap()
        app.buttons["Week"].tap()
        let cell = element("day-\(eventDate)")
        XCTAssertTrue(cell.waitForExistence(timeout: 20), "race day in the strip")
        RunLoop.current.run(until: Date().addingTimeInterval(1.5))
        shot("week-race-day")
        // the race row sits above the week summary and opens the event page
        let race = app.buttons.containing(NSPredicate(format: "label CONTAINS 'race,'")).firstMatch
        XCTAssertTrue(race.waitForExistence(timeout: 10), "race row in the selected day")
        let summary = element("week-set-period")
        if summary.exists { XCTAssertLessThan(race.frame.minY, summary.frame.minY, "day first, week summary after") }
        // another day of the week: its sessions right under the strip
        let ws = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'day-'"))
        ws.element(boundBy: 2).tap()
        RunLoop.current.run(until: Date().addingTimeInterval(1.5))
        shot("week-other-day")
        XCTAssertFalse(race.exists, "the other day shows its own sessions, not the race")
        // back on the race day, the race row opens the event page
        cell.tap()
        XCTAssertTrue(race.waitForExistence(timeout: 10), "race row again")
        race.tap()
        XCTAssertTrue(app.staticTexts["Goal time"].waitForExistence(timeout: 15), "event page from the week view")
    }

    // MARK: Helpers

    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id] }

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
