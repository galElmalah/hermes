import XCTest
@testable import CadenceKit

final class TimeZoneCheckTests: XCTestCase {
    func testMismatch() {
        let jan = Date(timeIntervalSince1970: 1_767_225_600) // 2026-01-01
        XCTAssertTrue(TimeZoneCheck(account: "Asia/Bangkok", device: "Asia/Jerusalem").isMismatch(at: jan))
        XCTAssertFalse(TimeZoneCheck(account: "Asia/Jerusalem", device: "Asia/Jerusalem").isMismatch(at: jan))
        XCTAssertFalse(TimeZoneCheck(account: "Asia/Tel_Aviv", device: "Asia/Jerusalem").isMismatch(at: jan), "same zone, old name")
        XCTAssertFalse(TimeZoneCheck(account: "Not/AZone", device: "Asia/Jerusalem").isMismatch(at: jan))
    }

    func testCopy() {
        let c = TimeZoneCheck(account: "Asia/Bangkok", device: "America/New_York")
        XCTAssertEqual(c.message, "Your Hermes time zone is Bangkok, but this iPhone is in New York.")
        XCTAssertEqual(c.actionTitle, "Use New York time")
        XCTAssertEqual(TimeZoneCheck.city("UTC"), "UTC")
        XCTAssertEqual(TimeZoneCheck.city("America/Argentina/Buenos_Aires"), "Buenos Aires")
        XCTAssertNotEqual(c.dismissKey, TimeZoneCheck(account: "Asia/Bangkok", device: "Europe/Paris").dismissKey)
    }
}
