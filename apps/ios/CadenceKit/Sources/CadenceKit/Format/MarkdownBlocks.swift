import Foundation

/// Block-level Markdown for notes written by the athlete or an agent: headings, paragraphs, bullet
/// and numbered lists (one nesting level), GFM tables, quotes and rules. Inline styling (bold,
/// italic, code, links) stays in the strings and is rendered with `AttributedString(markdown:)`.
public enum MarkdownBlock: Hashable, Sendable {
    case heading(level: Int, text: String)
    case paragraph(String)
    case bullets([MarkdownListItem])
    case numbered([MarkdownListItem])
    case table(header: [String], rows: [[String]])
    case quote(String)
    case rule
}

public struct MarkdownListItem: Hashable, Sendable {
    public var text: String
    /// one level of nested items
    public var children: [String]
    /// numbered items keep their own number ("3."), bullets have nil
    public var number: Int?

    public init(text: String, children: [String] = [], number: Int? = nil) {
        self.text = text; self.children = children; self.number = number
    }
}

public enum MarkdownBlocks {
    public static func parse(_ source: String) -> [MarkdownBlock] {
        let lines = source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var out: [MarkdownBlock] = []
        var paragraph: [String] = []
        var i = 0

        func flush() {
            let text = paragraph.joined(separator: "\n").trimmingCharacters(in: .whitespaces)
            if !text.isEmpty { out.append(.paragraph(text)) }
            paragraph = []
        }

        while i < lines.count {
            let raw = lines[i]
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty { flush(); i += 1; continue }

            if let h = heading(line) { flush(); out.append(.heading(level: h.0, text: h.1)); i += 1; continue }
            if isRule(line) { flush(); out.append(.rule); i += 1; continue }

            // table: a pipe row followed by a separator row
            if line.hasPrefix("|"), i + 1 < lines.count, isTableSeparator(lines[i + 1]) {
                flush()
                let header = cells(line)
                var rows: [[String]] = []
                i += 2
                while i < lines.count {
                    let l = lines[i].trimmingCharacters(in: .whitespaces)
                    guard l.hasPrefix("|") else { break }
                    var r = cells(l)
                    if r.count < header.count { r += Array(repeating: "", count: header.count - r.count) }
                    rows.append(Array(r.prefix(header.count)))
                    i += 1
                }
                out.append(.table(header: header, rows: rows))
                continue
            }

            if line.hasPrefix(">") {
                flush()
                var quote: [String] = []
                while i < lines.count, lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(">") {
                    quote.append(String(lines[i].trimmingCharacters(in: .whitespaces).dropFirst()).trimmingCharacters(in: .whitespaces))
                    i += 1
                }
                out.append(.quote(quote.joined(separator: "\n")))
                continue
            }

            if listMarker(raw) != nil {
                flush()
                let numbered = listMarker(raw)!.number != nil
                var items: [MarkdownListItem] = []
                while i < lines.count {
                    let l = lines[i]
                    if l.trimmingCharacters(in: .whitespaces).isEmpty {
                        // a blank line ends the list unless the next line continues it
                        if i + 1 < lines.count, let next = listMarker(lines[i + 1]), (next.number != nil) == numbered || next.indent > 0 { i += 1; continue }
                        break
                    }
                    guard let m = listMarker(l) else {
                        // continuation of the previous item's text
                        if !items.isEmpty, indent(l) > 0 { items[items.count - 1].text += " " + l.trimmingCharacters(in: .whitespaces); i += 1; continue }
                        break
                    }
                    if m.indent >= 2, !items.isEmpty {
                        items[items.count - 1].children.append(m.text)
                    } else if (m.number != nil) == numbered {
                        items.append(MarkdownListItem(text: m.text, number: m.number))
                    } else {
                        break
                    }
                    i += 1
                }
                out.append(numbered ? .numbered(items) : .bullets(items))
                continue
            }

            paragraph.append(line)
            i += 1
        }
        flush()
        return out
    }

    /// True when the text uses any block syntax (otherwise it can be shown as one plain paragraph).
    public static func hasBlocks(_ source: String) -> Bool {
        parse(source).contains { if case .paragraph = $0 { return false } else { return true } }
    }

    /// One line without its Markdown syntax, for one-line previews: "## Week plan" → "Week plan".
    /// Table separator rows and rules come back empty.
    public static func plainLine(_ line: String) -> String {
        var l = line.trimmingCharacters(in: .whitespaces)
        if isRule(l) || isTableSeparator(l) { return "" }
        if let h = heading(l) { l = h.1 }
        if l.hasPrefix(">") { l = String(l.dropFirst()).trimmingCharacters(in: .whitespaces) }
        if let m = listMarker(l) { l = m.text }
        if l.hasPrefix("|") { l = cells(l).filter { !$0.isEmpty }.joined(separator: " \u{00B7} ") }
        for token in ["**", "__", "`"] { l = l.replacingOccurrences(of: token, with: "") }
        return l.trimmingCharacters(in: .whitespaces)
    }

    // MARK: Pieces

    static func heading(_ line: String) -> (Int, String)? {
        var level = 0
        for ch in line { if ch == "#" { level += 1 } else { break } }
        guard (1...6).contains(level), line.count > level, line[line.index(line.startIndex, offsetBy: level)] == " " else { return nil }
        let text = line.dropFirst(level).trimmingCharacters(in: .whitespaces)
        return (level, text.trimmingCharacters(in: CharacterSet(charactersIn: "#")).trimmingCharacters(in: .whitespaces))
    }

    static func isRule(_ line: String) -> Bool {
        let compact = line.replacingOccurrences(of: " ", with: "")
        guard compact.count >= 3, let first = compact.first, "-*_".contains(first) else { return false }
        return compact.allSatisfy { $0 == first }
    }

    static func isTableSeparator(_ line: String) -> Bool {
        let l = line.trimmingCharacters(in: .whitespaces)
        guard l.contains("-"), l.hasPrefix("|") || l.hasPrefix(":") || l.hasPrefix("-") else { return false }
        return l.allSatisfy { "|-: ".contains($0) }
    }

    static func cells(_ line: String) -> [String] {
        var l = line.trimmingCharacters(in: .whitespaces)
        if l.hasPrefix("|") { l.removeFirst() }
        if l.hasSuffix("|") { l.removeLast() }
        return l.components(separatedBy: "|").map { $0.trimmingCharacters(in: .whitespaces) }
    }

    static func indent(_ line: String) -> Int {
        var n = 0
        for ch in line { if ch == " " { n += 1 } else if ch == "\t" { n += 4 } else { break } }
        return n
    }

    struct Marker { var indent: Int; var number: Int?; var text: String }

    static func listMarker(_ line: String) -> Marker? {
        let ind = indent(line)
        let l = line.trimmingCharacters(in: .whitespaces)
        if let f = l.first, "-*+".contains(f), l.count >= 2, l[l.index(after: l.startIndex)] == " " {
            return Marker(indent: ind, number: nil, text: String(l.dropFirst(2)).trimmingCharacters(in: .whitespaces))
        }
        let digits = l.prefix { $0.isNumber }
        if !digits.isEmpty, digits.count <= 3 {
            let rest = l.dropFirst(digits.count)
            if rest.hasPrefix(". ") || rest.hasPrefix(") ") {
                return Marker(indent: ind, number: Int(digits), text: String(rest.dropFirst(2)).trimmingCharacters(in: .whitespaces))
            }
        }
        return nil
    }
}
