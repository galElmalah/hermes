import XCTest

/// Nutrition analytics against a real (local, seeded demo with diary data) Hermes server through the
/// app's debug-only server override: the Today nutrition + weight blocks, Weight → Nutrition trends
/// (intake vs target, macro split, energy balance vs weight, adherence, maintenance) → Nutrients →
/// one nutrient. Skipped unless configured, like `HermesUITests`:
///
///   HERMES_UITEST_SERVER_URL   e.g. http://localhost:5173
///   HERMES_UITEST_PASSPHRASE   e.g. hermes-demo
///   HERMES_UITEST_SCREENSHOTS  optional: directory for PNG screenshots
///
/// With xcodebuild prefix each with TEST_RUNNER_ (e.g. TEST_RUNNER_HERMES_UITEST_SERVER_URL=…).
final class NutritionTrendsUITests: XCTestCase {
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

    func testNutritionAnalytics() throws {
        app.launch()
        signInIfNeeded()

        // Today: nutrition + weight
        XCTAssertTrue(scrollTo(element("today-nutrition-open")), "today nutrition block")
        XCTAssertTrue(element("today-add-food").exists, "add food")
        shot("today-nutrition")
        XCTAssertTrue(scrollTo(element("today-weight-open")), "today weight block")
        shot("today-weight")

        // Weight (pushed in Today's stack)
        element("today-weight-open").tap()
        XCTAssertTrue(app.navigationBars["Weight"].waitForExistence(timeout: 10))
        XCTAssertTrue(element("chart-weight").waitForExistence(timeout: 20))
        XCTAssertTrue(element("weight-avg-intake").waitForExistence(timeout: 20), "avg intake line")
        shot("weight")

        // Nutrition trends
        element("weight-avg-intake").tap()
        XCTAssertTrue(app.navigationBars["Nutrition trends"].waitForExistence(timeout: 10))
        XCTAssertTrue(element("chart-nutrition-intake").waitForExistence(timeout: 20), "intake chart")
        shot("trends-1-intake")
        XCTAssertTrue(scrollTo(element("chart-nutrition-macros")), "macro split")
        shot("trends-2-macros")
        XCTAssertTrue(scrollTo(element("chart-nutrition-weight")), "energy balance")
        shot("trends-3-balance")
        XCTAssertTrue(scrollTo(element("nutrition-trends-nutrients"), margin: 120), "links")
        shot("trends-4-adherence")

        // Nutrients → Iron
        element("nutrition-trends-nutrients").tap()
        XCTAssertTrue(app.navigationBars["Nutrients"].waitForExistence(timeout: 10))
        XCTAssertTrue(element("nutrient-row-ironMg").waitForExistence(timeout: 20), "iron row")
        shot("nutrients-1")
        app.swipeUp(velocity: .slow)
        shot("nutrients-2")
        XCTAssertTrue(scrollTo(element("nutrient-row-ironMg")))
        element("nutrient-row-ironMg").tap()
        XCTAssertTrue(app.navigationBars["Iron"].waitForExistence(timeout: 10))
        XCTAssertTrue(element("chart-nutrient").waitForExistence(timeout: 20))
        shot("nutrient-iron-1")
        app.swipeUp(velocity: .slow)
        shot("nutrient-iron-2")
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
