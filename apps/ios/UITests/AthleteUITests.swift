import XCTest

/// Athlete space, Settings → Gear, Trends → Peaks race predictions and the week's load pattern,
/// against a real (local, seeded demo) Hermes server through the app's debug-only server override.
/// Skipped unless configured, like `HermesUITests`:
///
///   HERMES_UITEST_SERVER_URL   e.g. http://127.0.0.1:5302
///   HERMES_UITEST_PASSPHRASE   e.g. hermes-demo
///   HERMES_UITEST_SCREENSHOTS  optional: directory for PNG screenshots
///
/// With xcodebuild prefix each with TEST_RUNNER_ (e.g. TEST_RUNNER_HERMES_UITEST_SERVER_URL=…).
/// The demo athlete runs and rides, so both sport tabs exist.
final class AthleteUITests: XCTestCase {
    private var passphrase = ""
    private var shots: String?
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        let env = ProcessInfo.processInfo.environment
        guard let s = env["HERMES_UITEST_SERVER_URL"], !s.isEmpty, let p = env["HERMES_UITEST_PASSPHRASE"], !p.isEmpty else {
            throw XCTSkip("set HERMES_UITEST_SERVER_URL and HERMES_UITEST_PASSPHRASE")
        }
        passphrase = p
        shots = env["HERMES_UITEST_SCREENSHOTS"].flatMap { $0.isEmpty ? nil : $0 }
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-HermesDebugServerURL", s]
    }

    /// More → Athlete: All (year, gear in use, thresholds) → Run (profile, records, race calculator)
    /// → Ride (power profile, calculator).
    func testAthleteSportTabs() throws {
        app.launch()
        signInIfNeeded()
        openFromMore("more-athlete")

        XCTAssertTrue(element("athlete-header").waitForExistence(timeout: 20), "header")
        XCTAssertTrue(element("athlete-year").waitForExistence(timeout: 30), "this year")
        shot("athlete-all")
        XCTAssertTrue(scrollTo(element("athlete-gear")), "gear in use")
        XCTAssertTrue(app.buttons["gear-slot-run"].exists || app.buttons["gear-slot-bike"].exists, "a switchable gear slot")
        shot("athlete-all-gear")
        XCTAssertTrue(scrollTo(element("athlete-thresholds")), "thresholds")
        shot("athlete-all-thresholds")

        // Run
        app.buttons["athlete-tab-run"].tap()
        XCTAssertTrue(element("athlete-sport-summary").waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Run in \(year)"].waitForExistence(timeout: 5))
        XCTAssertTrue(element("athlete-run-profile").waitForExistence(timeout: 30), "running profile")
        shot("athlete-run")
        XCTAssertTrue(scrollTo(element("athlete-race-calculator")), "race calculator")
        shot("athlete-run-calculator")
        XCTAssertTrue(scrollTo(element("athlete-records")), "records")
        shot("athlete-run-records")
        XCTAssertTrue(scrollTo(element("athlete-over-time")), "pace over time")
        shot("athlete-run-over-time")
        XCTAssertTrue(scrollTo(element("athlete-volume")), "weekly volume")
        shot("athlete-run-volume")

        // Ride (the chips stay pinned at the top)
        let bike = app.buttons["athlete-tab-bike"]
        XCTAssertTrue(bike.waitForExistence(timeout: 5))
        bike.tap()
        sleep(1)
        shot("athlete-bike-tapped")
        XCTAssertTrue(app.staticTexts["Ride in \(year)"].waitForExistence(timeout: 10))
        XCTAssertTrue(element("athlete-power-profile").waitForExistence(timeout: 30), "power profile")
        shot("athlete-bike")
        XCTAssertTrue(scrollTo(element("athlete-power-calculator")), "power calculator")
        shot("athlete-bike-calculator")
        XCTAssertTrue(scrollTo(element("athlete-over-time")), "power over time")
        shot("athlete-bike-over-time")

        // back to All
        app.buttons["athlete-tab-all"].tap()
        XCTAssertTrue(element("athlete-year").waitForExistence(timeout: 10))
    }

    /// More → Gear: add an item, see it in the list.
    func testAddGear() throws {
        app.launch()
        signInIfNeeded()
        openFromMore("more-gear")
        XCTAssertTrue(app.navigationBars["Gear"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["In use"].waitForExistence(timeout: 30), "the demo gear loaded")
        shot("gear-list")

        app.buttons["gear-add"].tap()
        let name = app.textFields["gear-name"]
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        shot("gear-editor")
        let title = "UI test shoes \(Int(Date().timeIntervalSince1970) % 100_000)"
        name.tap()
        name.typeText(title)
        // leave the demo athlete's running shoes as they are: not a default for runs
        let run = app.buttons["gear-sport-run"]
        if run.exists && run.isSelected { run.tap() }
        app.buttons["gear-save"].tap()
        let row = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), "the new item is listed")
        shot("gear-added")
    }

    /// Trends → Peaks (runs): race predictions; the last complete week's monotony and strain.
    func testRacePredictionsAndWeekLoadPattern() throws {
        app.launch()
        signInIfNeeded()
        app.tabBars.buttons["Trends"].tap()
        let header = app.buttons["section-trends.peaks"]
        XCTAssertTrue(header.waitForExistence(timeout: 30))
        XCTAssertTrue(scrollTo(header, margin: 140))
        if (header.value as? String)?.hasPrefix("Collapsed") == true { header.tap() }
        let predictions = element("race-predictions")
        let found = predictions.waitForExistence(timeout: 30)
        if !found { shot("trends-peaks-missing") }
        XCTAssertTrue(found, "race predictions")
        XCTAssertTrue(app.staticTexts["Race predictions"].exists)
        _ = scrollTo(predictions, margin: 420)
        shot("trends-peaks")

        app.open(URL(string: "hermes://week/\(lastWeek)")!)
        let intensity = app.buttons["section-week.intensity"]
        XCTAssertTrue(intensity.waitForExistence(timeout: 30))
        XCTAssertTrue(scrollTo(intensity, margin: 140))
        if (intensity.value as? String)?.hasPrefix("Collapsed") == true { intensity.tap() }
        let pattern = element("week-load-pattern")
        XCTAssertTrue(pattern.waitForExistence(timeout: 10), "monotony and strain")
        XCTAssertTrue(labelled("Monotony").exists && labelled("Strain").exists)
        _ = scrollTo(pattern, margin: 300)
        shot("week-review-load-pattern")
    }

    // MARK: Helpers

    private var year: String { String(Calendar(identifier: .gregorian).component(.year, from: Date())) }

    /// The ISO week before this one, "2026-W48".
    private var lastWeek: String {
        var cal = Calendar(identifier: .iso8601)
        cal.timeZone = .current
        let d = cal.date(byAdding: .day, value: -7, to: Date())!
        let c = cal.dateComponents([.yearForWeekOfYear, .weekOfYear], from: d)
        return String(format: "%04d-W%02d", c.yearForWeekOfYear!, c.weekOfYear!)
    }

    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id] }

    private func labelled(_ prefix: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
    }

    private func openFromMore(_ id: String) {
        app.tabBars.buttons["More"].tap()
        let row = app.buttons[id]
        XCTAssertTrue(row.waitForExistence(timeout: 10), id)
        row.tap()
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

    /// Swipes up until `element` exists and sits in the upper part of the screen.
    @discardableResult
    private func scrollTo(_ element: XCUIElement, margin: CGFloat = 220) -> Bool {
        let window = app.windows.firstMatch.frame
        for _ in 0..<15 {
            if element.exists && element.isHittable && element.frame.minY < window.maxY - margin { return true }
            app.swipeUp(velocity: .slow)
        }
        return element.exists
    }

    private func shot(_ name: String) {
        sleep(1)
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
