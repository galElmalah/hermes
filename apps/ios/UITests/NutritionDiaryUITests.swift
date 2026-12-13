import XCTest

/// The food diary against a real (local, seeded) Hermes server through the app's debug-only server
/// override: the Nutrition tab (ring, macros, meals, agent badges), the review flow, add food
/// (recent, search, serving picker, one-tap add, quick add), targets and the foods library.
/// Skipped unless configured, like `HermesUITests`:
///
///   HERMES_UITEST_SERVER_URL   e.g. http://localhost:5173
///   HERMES_UITEST_PASSPHRASE   e.g. hermes-demo
///   HERMES_UITEST_SCREENSHOTS  optional: directory for PNG screenshots
///
/// The server needs diary entries for today, some logged with an agent token (see docs/NUTRITION.md).
/// With xcodebuild prefix each with TEST_RUNNER_ (e.g. TEST_RUNNER_HERMES_UITEST_SERVER_URL=…).
final class NutritionDiaryUITests: XCTestCase {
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

    func testDiaryAddFoodAndTargets() throws {
        app.launch()
        signInIfNeeded()

        // Diary
        app.tabBars.buttons["Nutrition"].tap()
        XCTAssertTrue(element("nutrition-ring").waitForExistence(timeout: 20), "calories ring")
        shot("diary-1-top")
        app.swipeUp(velocity: .slow)
        shot("diary-2-meals")
        app.swipeUp(velocity: .slow)
        shot("diary-3-water")
        app.swipeDown(velocity: .fast)
        app.swipeDown(velocity: .fast)

        // Review flow
        if element("nutrition-review").waitForExistence(timeout: 5) {
            element("nutrition-review").tap()
            XCTAssertTrue(element("entry-reviewed").waitForExistence(timeout: 10), "review button")
            shot("review-1-editor")
            app.swipeUp(velocity: .slow)
            shot("review-2-editor-large")
            app.buttons["Done"].firstMatch.tap()
            sleep(1)
        }

        // Add food: recent → search → serving picker
        element("nutrition-add").tap()
        XCTAssertTrue(element("add-food-tabs").waitForExistence(timeout: 10), "add food tabs")
        sleep(2)
        shot("add-1-recent")
        app.searchFields.firstMatch.tap()
        app.searchFields.firstMatch.typeText("banana")
        sleep(4)
        shot("add-2-search")
        let firstResult = app.staticTexts["Bananas, raw"].firstMatch
        if firstResult.waitForExistence(timeout: 10) {
            firstResult.tap()
            XCTAssertTrue(element("serving-amount").waitForExistence(timeout: 10), "serving picker")
            shot("serving-1")
            element("serving-amount").tap()
            element("serving-amount").typeText("2")
            shot("serving-2-typing")
            app.toolbars.buttons["Done"].firstMatch.tap()
            element("serving-add").tap()
            sleep(2)
            shot("add-3-after-add")
        }
        app.buttons["Quick add"].firstMatch.tap()
        sleep(1)
        shot("quick-add")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        sleep(1)
        app.buttons["Done"].firstMatch.tap()
        sleep(2)

        // Targets
        XCTAssertTrue(scrollTo(element("nutrition-link-targets")))
        shot("diary-4-links")
        element("nutrition-link-targets").firstMatch.tap()
        _ = app.navigationBars["Targets"].waitForExistence(timeout: 10)
        sleep(2)
        shot("targets-1")
        app.swipeUp(velocity: .slow)
        shot("targets-2")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // Foods & meals
        XCTAssertTrue(scrollTo(element("nutrition-link-foods & meals")))
        element("nutrition-link-foods & meals").tap()
        sleep(2)
        shot("foods")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // Previous day
        app.swipeDown(velocity: .fast)
        app.swipeDown(velocity: .fast)
        app.buttons["Previous day"].tap()
        sleep(2)
        shot("diary-yesterday")
        app.buttons["Previous day"].tap()
        app.buttons["Previous day"].tap()
        app.buttons["Previous day"].tap()
        sleep(2)
        shot("diary-empty-day")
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
