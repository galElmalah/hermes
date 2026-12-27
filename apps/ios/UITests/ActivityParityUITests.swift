import XCTest

/// The activity page's analysis on a phone, against a real (local) Hermes server through the app's
/// debug-only server override: the lap strip and lap bar over the charts, selecting a lap (lap bar
/// steppers, the strip, the laps table), a dragged range, a peak and an execution step, the chart options, the
/// Compare… action and the GPX share button. Skipped unless configured:
///
///   HERMES_UITEST_SERVER_URL         e.g. http://localhost:5301 (what the app uses)
///   HERMES_UITEST_PASSPHRASE         e.g. hermes-demo
///   HERMES_UITEST_LAPS_ACTIVITY_ID   an activity with streams, device laps, a GPS route and a plan
///                                    (demo data: the "Tempo 3×15′" ride)
///   HERMES_UITEST_SCREENSHOTS        optional: directory for PNG screenshots
///
/// With xcodebuild prefix each with TEST_RUNNER_ (e.g. TEST_RUNNER_HERMES_UITEST_SERVER_URL=…).
final class ActivityParityUITests: XCTestCase {
    private var passphrase = ""
    private var activity = ""
    private var shots: String?
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        let env = ProcessInfo.processInfo.environment
        guard let s = env["HERMES_UITEST_SERVER_URL"], !s.isEmpty, let p = env["HERMES_UITEST_PASSPHRASE"], !p.isEmpty else {
            throw XCTSkip("set HERMES_UITEST_SERVER_URL and HERMES_UITEST_PASSPHRASE")
        }
        guard let a = env["HERMES_UITEST_LAPS_ACTIVITY_ID"], !a.isEmpty else {
            throw XCTSkip("set HERMES_UITEST_LAPS_ACTIVITY_ID")
        }
        passphrase = p
        activity = a
        shots = env["HERMES_UITEST_SCREENSHOTS"].flatMap { $0.isEmpty ? nil : $0 }
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-HermesDebugServerURL", s]
    }

    func testLapAnnotationsSelectionCompareAndShare() throws {
        app.launch()
        signInIfNeeded()
        app.open(URL(string: "hermes://activity/\(activity)")!)

        // the lap strip, the lap bar and the charts render
        let strip = element("lap-strip")
        XCTAssertTrue(strip.waitForExistence(timeout: 40), "lap strip over the charts")
        let bar = element("lap-bar")
        XCTAssertTrue(bar.exists, "lap bar")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'chart-'")).firstMatch.exists)
        let title = element("range-title")
        XCTAssertTrue(title.exists)
        XCTAssertEqual(title.label, "Whole activity")
        scrollTo(strip, margin: 420)
        shot("1-charts-whole-activity")

        // the lap bar steps through laps and names the selection
        element("lap-next").tap()
        XCTAssertTrue(waitForLabel(title, "Lap 1"), "next selects the first lap")
        XCTAssertTrue(bar.label.hasPrefix("Lap 1 of"), "lap bar reads the lap: \(bar.label)")
        element("lap-next").tap()
        XCTAssertTrue(waitForLabel(title, "Lap 2"))
        XCTAssertTrue(bar.label.hasPrefix("Lap 2 of"))
        XCTAssertTrue(element("range-figures").exists, "range figures for the lap")
        shot("2-lap-2-selected")

        // tapping the strip near its end selects the last lap
        strip.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        XCTAssertTrue(waitForPredicate(title, "label BEGINSWITH 'Lap ' AND label != 'Lap 2'"), "tap on the strip selects a lap: \(title.label)")
        shot("3-strip-tap")

        // clear → whole activity again
        element("lap-clear").tap()
        XCTAssertTrue(waitForLabel(title, "Whole activity"))

        // hold, then drag across a chart: a free range
        let chart = element("chart-power")
        XCTAssertTrue(chart.exists)
        scrollTo(chart)
        chart.coordinate(withNormalizedOffset: CGVector(dx: 0.32, dy: 0.5))
            .press(forDuration: 0.6, thenDragTo: chart.coordinate(withNormalizedOffset: CGVector(dx: 0.71, dy: 0.5)))
        XCTAssertTrue(waitForLabel(title, "Selection"), "hold and drag selects a range: \(title.label)")
        shot("3b-dragged-range")
        element("range-clear").tap()
        XCTAssertTrue(waitForLabel(title, "Whole activity"))

        // Plan bands and zones toggle
        let zones = element("chart-zones")
        if zones.exists {
            zones.tap()
            shot("4-zones")
            zones.tap()
        }

        // the laps table: a row selects its lap and brings the chart back into view
        let lapsHeader = app.buttons["section-activity.laps"]
        scrollTo(lapsHeader)
        XCTAssertTrue(lapsHeader.waitForExistence(timeout: 10))
        if (lapsHeader.value as? String)?.hasPrefix("Collapsed") == true { lapsHeader.tap() }
        let row = element("lap-row-3")
        XCTAssertTrue(row.waitForExistence(timeout: 10), "laps table rows")
        scrollTo(row)
        shot("5-laps-table")
        row.tap()
        XCTAssertTrue(waitForLabel(title, "Lap 4"), "a table row selects its lap: \(title.label)")
        sleep(1)
        shot("6-row-selected-chart")

        // an execution step selects its span
        let step = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'execution-step-'")).element(boundBy: 1)
        if step.waitForExistence(timeout: 5) {
            scrollTo(step)
            step.tap()
            XCTAssertTrue(waitForPredicate(title, "label != 'Whole activity'"), "a step selects its span")
            sleep(1)
            shot("7-step-selected")
        }

        // a peak row selects its effort
        let peaksHeader = app.buttons["section-activity.peaks"]
        scrollTo(peaksHeader)
        if peaksHeader.waitForExistence(timeout: 5) {
            if (peaksHeader.value as? String)?.hasPrefix("Collapsed") == true { peaksHeader.tap() }
            let peak = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'peak-'")).element(boundBy: 2)
            if peak.waitForExistence(timeout: 5) {
                scrollTo(peak)
                peak.tap()
                XCTAssertTrue(waitForPredicate(title, "label == 'Selection' OR label BEGINSWITH 'Lap '"), "a peak selects its effort")
                sleep(1)
                shot("8-peak-selected")
            }
        }

        // Compare… opens the compare screen
        let more = app.buttons["activity-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 5), "actions menu")
        more.tap()
        let compare = app.buttons["activity-compare"]
        XCTAssertTrue(compare.waitForExistence(timeout: 5), "Compare… in the menu")
        compare.tap()
        XCTAssertTrue(app.navigationBars["Compare"].waitForExistence(timeout: 10), "compare screen")
        shot("9-compare")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // GPX: export, then the share sheet
        let share = app.buttons["activity-share-gpx"]
        XCTAssertTrue(share.waitForExistence(timeout: 10), "GPX share button")
        share.tap()
        // the first tap downloads the file; the button then becomes the share link
        sleep(2)
        let shareLink = app.buttons["activity-share-gpx"]
        XCTAssertTrue(shareLink.waitForExistence(timeout: 10))
        shareLink.tap()
        let sheet = app.otherElements["ActivityListView"]
        let sheetShown = sheet.waitForExistence(timeout: 10) || app.buttons["Copy"].waitForExistence(timeout: 3)
            || app.staticTexts.matching(NSPredicate(format: "label CONTAINS '.gpx'")).firstMatch.waitForExistence(timeout: 3)
        shot("10-share-sheet")
        XCTAssertTrue(sheetShown, "share sheet with the GPX file")
    }

    // MARK: Helpers

    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id]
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

    private func waitForLabel(_ e: XCUIElement, _ label: String, timeout: TimeInterval = 8) -> Bool {
        waitForPredicate(e, "label == '\(label)'", timeout: timeout)
    }

    private func waitForPredicate(_ e: XCUIElement, _ format: String, timeout: TimeInterval = 8) -> Bool {
        let p = expectation(for: NSPredicate(format: format), evaluatedWith: e)
        return XCTWaiter().wait(for: [p], timeout: timeout) == .completed
    }

    /// Swipes the page until `element` is on screen, clear of the bottom `margin` (up or down).
    private func scrollTo(_ element: XCUIElement, margin: CGFloat = 200) {
        let window = app.windows.firstMatch.frame
        for _ in 0..<16 {
            if element.exists && element.isHittable && element.frame.maxY <= window.maxY - margin && element.frame.minY >= window.minY + 100 {
                return
            }
            if element.exists && element.frame.minY < window.minY + 100 {
                app.swipeDown(velocity: .slow)
            } else {
                app.swipeUp(velocity: .slow)
            }
        }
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
