import XCTest
@testable import CadenceKit

final class MarkdownBlocksTests: XCTestCase {
    func testWeekNote() {
        let md = """
        ## Week plan W50

        ### Last week
        - **Done:** 4 runs, 28.8 km
        - Easy days ran hard:
          - Dec 1 too fast
          - Dec 4 too long

        | | Last | This |
        |---|---|---|
        | Runs | 4 | 5 |
        | Load | 273 |

        1. **+1 run**, easy.
        2. Load flat.

        > keep it easy

        ---
        Plain *text* here
        and more.
        """
        let b = MarkdownBlocks.parse(md)
        XCTAssertEqual(b[0], .heading(level: 2, text: "Week plan W50"))
        XCTAssertEqual(b[1], .heading(level: 3, text: "Last week"))
        XCTAssertEqual(b[2], .bullets([
            MarkdownListItem(text: "**Done:** 4 runs, 28.8 km"),
            MarkdownListItem(text: "Easy days ran hard:", children: ["Dec 1 too fast", "Dec 4 too long"]),
        ]))
        XCTAssertEqual(b[3], .table(header: ["", "Last", "This"], rows: [["Runs", "4", "5"], ["Load", "273", ""]]))
        XCTAssertEqual(b[4], .numbered([MarkdownListItem(text: "**+1 run**, easy.", number: 1), MarkdownListItem(text: "Load flat.", number: 2)]))
        XCTAssertEqual(b[5], .quote("keep it easy"))
        XCTAssertEqual(b[6], .rule)
        XCTAssertEqual(b[7], .paragraph("Plain *text* here\nand more."))
        XCTAssertEqual(b.count, 8)
    }

    func testPlainText() {
        XCTAssertEqual(MarkdownBlocks.parse("Jet lag\nWoke up at 02:30"), [.paragraph("Jet lag\nWoke up at 02:30")])
        XCTAssertFalse(MarkdownBlocks.hasBlocks("just a note"))
        XCTAssertTrue(MarkdownBlocks.hasBlocks("- a\n- b"))
        XCTAssertEqual(MarkdownBlocks.parse(""), [])
        XCTAssertEqual(MarkdownBlocks.parse("#hashtag not heading"), [.paragraph("#hashtag not heading")])
        XCTAssertEqual(MarkdownBlocks.parse("-5 kg"), [.paragraph("-5 kg")])
    }

    func testPlainLinePreview() {
        XCTAssertEqual(SectionSummary.firstLine("## Week plan W50\n\nmore", limit: 80), "Week plan W50")
        XCTAssertEqual(MarkdownBlocks.plainLine("- **Done:** 4 runs"), "Done: 4 runs")
        XCTAssertEqual(MarkdownBlocks.plainLine("|---|---|"), "")
        XCTAssertEqual(SectionSummary.firstLine("---\nJet lag", limit: 80), "Jet lag")
    }
}
