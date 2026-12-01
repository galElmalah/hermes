import XCTest

/// "Compared with last time" and Compare against a real (local) Hermes server, through the app's
/// debug-only server override. Skipped unless configured (same variables as HermesUITests):
///
///   HERMES_UITEST_SERVER_URL          e.g. http://localhost:5303 (what the app uses)
///   HERMES_UITEST_PASSPHRASE          e.g. hermes-demo
///   HERMES_UITEST_COMPARE_ACTIVITY_ID optional: an activity with streams and a previous similar
///                                     session; found through the API when not set
///   HERMES_UITEST_SCREENSHOTS         optional: directory for PNG screenshots
///
/// With xcodebuild prefix each with TEST_RUNNER_ (e.g. TEST_RUNNER_HERMES_UITEST_SERVER_URL=…).
final class CompareUITests: XCTestCase {
    private var server = ""
    private var passphrase = ""
    private var shots: String?
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        let env = ProcessInfo.processInfo.environment
        guard let s = env["HERMES_UITEST_SERVER_URL"], !s.isEmpty, let p = env["HERMES_UITEST_PASSPHRASE"], !p.isEmpty else {
            throw XCTSkip("set HERMES_UITEST_SERVER_URL and HERMES_UITEST_PASSPHRASE")
        }
        server = s; passphrase = p
        shots = env["HERMES_UITEST_SCREENSHOTS"].flatMap { $0.isEmpty ? nil : $0 }
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-HermesDebugServerURL", server]
    }

    /// Activity → "Compared with last time" (bars + deltas) → Full compare (overlay chart + table)
    /// → align by distance, scrub → change the second activity with the picker → the toolbar
    /// "Compare…" entry opens the same screen.
    func testVsLastTimeAndCompare() throws {
        let activity = try ProcessInfo.processInfo.environment["HERMES_UITEST_COMPARE_ACTIVITY_ID"]
            .flatMap { $0.isEmpty ? nil : $0 } ?? findActivityWithPreviousSimilar()

        app.launch()
        signInIfNeeded()
        app.open(URL(string: "hermes://activity/\(activity)")!)

        // vs last time: open by default, with figures and the link to Compare
        let header = app.buttons["section-activity.previous"]
        XCTAssertTrue(header.waitForExistence(timeout: 30), "Compared with last time section")
        if (header.value as? String)?.hasPrefix("Collapsed") == true { header.tap() }
        XCTAssertTrue((header.value as? String)?.hasPrefix("Expanded") ?? false)
        let duration = element("vs-last-time-duration")
        XCTAssertTrue(duration.waitForExistence(timeout: 5), "a duration row")
        XCTAssertTrue(duration.label.contains("this session"), "row reads this session vs last time")
        XCTAssertTrue(element("vs-last-time-load").exists)
        let full = app.buttons["vs-last-time-compare"]
        scrollTo(full, margin: 200)
        shot("vs-last-time")
        XCTAssertTrue(app.buttons["activity-more"].exists, "actions menu in the toolbar")

        // Full compare
        full.tap()
        XCTAssertTrue(app.navigationBars["Compare"].waitForExistence(timeout: 10))
        let chart = element("compare-overlay-chart")
        XCTAssertTrue(chart.waitForExistence(timeout: 30), "overlay chart")
        XCTAssertTrue(chart.label.contains("overlay of 2 activities"), chart.label)
        XCTAssertTrue(element("compare-activity-0").exists)
        XCTAssertTrue(element("compare-activity-1").exists)
        XCTAssertTrue(app.buttons["compare-change"].exists)
        shot("compare-top")

        let axis = app.segmentedControls["compare-axis"]
        if axis.exists {
            axis.buttons["Distance"].tap()
            XCTAssertTrue(chart.waitForLabel(containing: "aligned by distance", timeout: 5), chart.label)
            shot("compare-distance")
        }
        let metric = app.segmentedControls["compare-metric"]
        if metric.exists, metric.buttons["Heart rate"].exists {
            metric.buttons["Heart rate"].tap()
            XCTAssertTrue(chart.waitForLabel(containing: "Heart rate overlay", timeout: 5), chart.label)
        }
        let from = chart.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.6))
        let to = chart.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.6))
        from.press(forDuration: 0.05, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.5)

        // the figures table
        let table = element("compare-table")
        XCTAssertTrue(table.waitForExistence(timeout: 15), "figures table")
        let durationRow = element("compare-row-duration")
        XCTAssertTrue(durationRow.exists)
        XCTAssertTrue(element("compare-row-load").exists)
        XCTAssertTrue(durationRow.label.contains("percent") || durationRow.label.contains("no change"), "delta on the second column: \(durationRow.label)")
        scrollTo(durationRow, margin: 360)
        shot("compare-table")

        // change the second activity
        let change = app.buttons["compare-change"]
        for _ in 0..<8 where !(change.exists && change.isHittable) {
            app.swipeDown(velocity: .slow)
        }
        if !change.exists { shot("debug-no-change") }
        XCTAssertTrue(change.waitForExistence(timeout: 5), "Change button")
        let before = columnText(1)
        change.tap()
        let candidate = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'compare-candidate-'")).element(boundBy: 1)
        XCTAssertTrue(candidate.waitForExistence(timeout: 15), "picker candidates")
        shot("compare-picker")
        candidate.tap()
        XCTAssertTrue(chart.waitForExistence(timeout: 30))
        XCTAssertTrue(element("compare-table").waitForExistence(timeout: 30))
        XCTAssertFalse(before.isEmpty)
        XCTAssertNotEqual(columnText(1), before, "another activity (title and date)")
        shot("compare-changed")

        // back to the activity; the toolbar entry opens Compare too
        app.navigationBars.buttons.element(boundBy: 0).tap()
        let more = app.buttons["activity-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 10))
        more.tap()
        let toolbar = app.buttons["activity-compare"]
        XCTAssertTrue(toolbar.waitForExistence(timeout: 5), "Compare… in the menu")
        toolbar.tap()
        XCTAssertTrue(element("compare-overlay-chart").waitForExistence(timeout: 30))
        XCTAssertTrue(element("compare-table").waitForExistence(timeout: 30))
    }

    // MARK: Helpers

    /// Every text in a compare column (title + date): repeated sessions share a title.
    private func columnText(_ i: Int) -> String {
        element("compare-activity-\(i)").staticTexts.allElementsBoundByIndex.map(\.label).joined(separator: " | ")
    }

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

    /// Swipes the page until `element` sits in the upper part of the screen.
    private func scrollTo(_ element: XCUIElement, margin: CGFloat = 160) {
        let window = app.windows.firstMatch.frame
        for _ in 0..<12 where !element.exists || element.frame.maxY > window.maxY - margin || !element.isHittable {
            app.swipeUp(velocity: .slow)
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
            try? png.write(to: URL(fileURLWithPath: shots).appendingPathComponent("compare-\(name).png"))
        }
    }

    /// The most recent activity with streams whose detail names a previous similar session,
    /// read with a temporary device token (revoked afterwards).
    private func findActivityWithPreviousSimilar() throws -> String {
        let base = URL(string: server)!
        let body = try JSONSerialization.data(withJSONObject: ["passphrase": passphrase, "name": "UI test helper", "platform": "other"])
        let (created, _) = try request("POST", base.appendingPathComponent("api/auth/devices"), body: body)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: created) as? [String: Any])
        let token = try XCTUnwrap(json["token"] as? String)
        let auth = ["Authorization": "Bearer \(token)"]
        defer { _ = try? request("DELETE", base.appendingPathComponent("api/auth/devices/current"), headers: auth) }
        var list = URLComponents(url: base.appendingPathComponent("api/activities"), resolvingAgainstBaseURL: false)!
        list.queryItems = [URLQueryItem(name: "limit", value: "30")]
        let (page, _) = try request("GET", list.url!, headers: auth)
        let items = (try JSONSerialization.jsonObject(with: page) as? [String: Any])?["items"] as? [[String: Any]] ?? []
        for item in items where item["hasStreams"] as? Bool == true && ["run", "bike"].contains(item["sport"] as? String) {
            guard let id = item["id"] as? String else { continue }
            let (detail, _) = try request("GET", base.appendingPathComponent("api/activities/\(id)"), headers: auth)
            let d = try JSONSerialization.jsonObject(with: detail) as? [String: Any]
            if let prev = d?["previousSimilar"] as? [String: Any], prev["hasStreams"] as? Bool == true { return id }
        }
        throw XCTSkip("no activity with streams and a previous similar session on this server")
    }

    @discardableResult
    private func request(_ method: String, _ url: URL, body: Data? = nil, headers: [String: String] = [:]) throws -> (Data, Int) {
        var req = URLRequest(url: url, timeoutInterval: 20)
        req.httpMethod = method
        req.httpBody = body
        if body != nil { req.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
        var result: (Data, Int)?
        var failure: Error?
        let done = expectation(description: "\(method) \(url.path)")
        URLSession.shared.dataTask(with: req) { data, response, error in
            if let error { failure = error } else { result = (data ?? Data(), (response as? HTTPURLResponse)?.statusCode ?? 0) }
            done.fulfill()
        }.resume()
        wait(for: [done], timeout: 30)
        if let failure { throw failure }
        return try XCTUnwrap(result)
    }
}

private extension XCUIElement {
    /// Waits until the element's accessibility label contains `text`.
    func waitForLabel(containing text: String, timeout: TimeInterval) -> Bool {
        let predicate = NSPredicate(format: "label CONTAINS %@", text)
        let exp = XCTNSPredicateExpectation(predicate: predicate, object: self)
        return XCTWaiter().wait(for: [exp], timeout: timeout) == .completed
    }
}
