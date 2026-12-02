import XCTest
@testable import CadenceKit

final class ProfileEditTests: XCTestCase {
    func testWeightUnits() {
        let f = ProfileField.weight
        XCTAssertEqual(f.display(72.6, units: .metric), "72.6")
        XCTAssertEqual(f.display(72.6, units: .imperial), "160.1")
        XCTAssertEqual(f.parse("72,4", units: .metric), 72.4)
        XCTAssertEqual(f.parse("160", units: .imperial)!, 72.57, accuracy: 0.01)
        XCTAssertNil(f.parse("12", units: .metric), "below the server's 20 kg")
        XCTAssertNil(f.parse("abc", units: .metric))
        XCTAssertEqual(f.rangeHint(.metric), "Between 20 and 300 kg")
    }

    func testHeartRates() {
        XCTAssertEqual(ProfileField.hrRest.parse("47.6", units: .metric), 48)
        XCTAssertNil(ProfileField.hrMax.parse("60", units: .metric))
        XCTAssertEqual(ProfileField.hrMax.display(187, units: .imperial), "187")
        XCTAssertTrue(ProfileField.changed(nil, 70))
        XCTAssertFalse(ProfileField.changed(70, 70.001))
    }

    func testPatchEncodesOnlyChangedFields() throws {
        let data = try JSONEncoder().encode(SettingsPatch(sex: .female, birthYear: 1990))
        let obj = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        XCTAssertEqual(obj.count, 2)
        XCTAssertEqual(obj["sex"] as? String, "female")
        XCTAssertEqual(obj["birthYear"] as? Int, 1990)
        let t = try JSONSerialization.jsonObject(with: JSONEncoder().encode(ThresholdInput(kind: .hrRest, value: 48, effectiveFrom: "2026-11-21"))) as! [String: Any]
        XCTAssertEqual(t["kind"] as? String, "hr_rest")
        XCTAssertEqual(t["sport"] as? String, "all")
        XCTAssertEqual(t["source"] as? String, "manual")
    }

    func testTimeZoneList() {
        let jan = Date(timeIntervalSince1970: 1_767_225_600)
        let all = TimeZoneList.all(identifiers: ["Europe/Madrid", "Asia/Kolkata", "Etc/GMT+3", "America/Argentina/Buenos_Aires"], at: jan)
        XCTAssertEqual(all.map(\.identifier), ["America/Argentina/Buenos_Aires", "UTC", "Europe/Madrid", "Asia/Kolkata"])
        XCTAssertEqual(all.first?.region, "America · Argentina")
        XCTAssertEqual(TimeZoneList.offset(19_800), "GMT+5:30")
        XCTAssertEqual(TimeZoneList.offset(-10_800), "GMT\u{2212}3")
        XCTAssertEqual(TimeZoneList.filter(all, query: "buenos").map(\.city), ["Buenos Aires"])
        XCTAssertEqual(TimeZoneList.filter(all, query: "gmt+5").map(\.city), ["Kolkata"])
        XCTAssertEqual(TimeZoneList.filter(all, query: "europe").map(\.city), ["Madrid"])
    }
}
