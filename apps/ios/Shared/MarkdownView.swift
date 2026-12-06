import SwiftUI
import CadenceKit

/// Renders a note written in Markdown (by the athlete or an agent): headings, paragraphs, lists,
/// tables, quotes and rules, with inline bold / italic / code / links.
struct MarkdownView: View {
    let text: String
    var font: Font = Theme.Typography.body
    var color: Color? = nil
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        let fg = color ?? c.fg1
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            ForEach(Array(MarkdownBlocks.parse(text).enumerated()), id: \.offset) { _, block in
                blockView(block, fg: fg, c)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .tint(c.accentInk)
    }

    @ViewBuilder
    private func blockView(_ block: MarkdownBlock, fg: Color, _ c: ThemeColors) -> some View {
        switch block {
        case .heading(let level, let t):
            Text(Self.inline(t))
                .font(level <= 1 ? Theme.Typography.title3 : (level == 2 ? Theme.Typography.body.weight(.bold) : Theme.Typography.body.weight(.semibold)))
                .foregroundStyle(level >= 3 ? c.fg2 : fg)
                .padding(.top, level <= 2 ? Theme.Space.xxs : 0)
                .accessibilityAddTraits(.isHeader)
        case .paragraph(let t):
            Text(Self.inline(t)).font(font).foregroundStyle(fg).fixedSize(horizontal: false, vertical: true)
        case .bullets(let items), .numbered(let items):
            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                ForEach(Array(items.enumerated()), id: \.offset) { i, item in
                    listRow(item.number.map { "\($0)." } ?? "\u{2022}", item.text, fg: fg, c)
                    ForEach(Array(item.children.enumerated()), id: \.offset) { _, child in
                        listRow("\u{25E6}", child, fg: fg, c).padding(.leading, 18)
                    }
                    let _ = i
                }
            }
        case .table(let header, let rows):
            MarkdownTable(header: header, rows: rows, font: font, fg: fg)
        case .quote(let t):
            Text(Self.inline(t))
                .font(font)
                .foregroundStyle(c.fg2)
                .padding(.leading, Theme.Space.s)
                .overlay(alignment: .leading) { Capsule().fill(c.fg4).frame(width: 3) }
                .fixedSize(horizontal: false, vertical: true)
        case .rule:
            Divider().overlay(c.line1)
        }
    }

    private func listRow(_ marker: String, _ t: String, fg: Color, _ c: ThemeColors) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.Space.xs) {
            Text(marker).font(font).foregroundStyle(c.fg3).monospacedDigit()
            Text(Self.inline(t)).font(font).foregroundStyle(fg).fixedSize(horizontal: false, vertical: true)
        }
    }

    /// Inline Markdown (bold, italic, code, links); falls back to the raw text.
    static func inline(_ s: String) -> AttributedString {
        (try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(s)
    }
}

/// A Markdown table: a header row and body rows in a grid, scrolling sideways when wide.
private struct MarkdownTable: View {
    let header: [String]
    let rows: [[String]]
    let font: Font
    let fg: Color
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .leading, horizontalSpacing: Theme.Space.m, verticalSpacing: Theme.Space.xxs) {
                GridRow {
                    ForEach(Array(header.enumerated()), id: \.offset) { _, h in
                        Text(MarkdownView.inline(h)).font(Theme.Typography.label).foregroundStyle(c.fg3)
                    }
                }
                Divider().overlay(c.line1).gridCellUnsizedAxes(.horizontal)
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    GridRow {
                        ForEach(Array(row.enumerated()), id: \.offset) { i, cell in
                            Text(MarkdownView.inline(cell))
                                .font(i == 0 ? font.weight(.medium) : font)
                                .monospacedDigit()
                                .foregroundStyle(i == 0 ? c.fg2 : fg)
                        }
                    }
                }
            }
            .padding(.vertical, Theme.Space.xxs)
        }
    }
}

/// A note field that reads as rendered Markdown and turns into a text field when tapped.
struct MarkdownNoteField: View {
    let prompt: String
    @Binding var text: String
    var lineLimit: ClosedRange<Int> = 3...12
    var accessibilityLabel: String = "Note"
    @Environment(\.hermesAccent) private var accent
    @FocusState private var focused: Bool
    @State private var editing = false

    var body: some View {
        let c = Theme.colors(accent)
        Group {
            if editing || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                TextField(prompt, text: $text, axis: .vertical)
                    .font(Theme.Typography.body)
                    .foregroundStyle(c.fg1)
                    .lineLimit(lineLimit)
                    .focused($focused)
                    .accessibilityLabel(accessibilityLabel)
                    .toolbar {
                        if focused {
                            ToolbarItemGroup(placement: .keyboard) {
                                Spacer()
                                Button("Done") { focused = false }
                            }
                        }
                    }
            } else {
                Button {
                    editing = true
                    focused = true
                } label: {
                    MarkdownView(text: text)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .overlay(alignment: .topTrailing) {
                    Image(systemName: "pencil")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(c.fg3)
                        .accessibilityHidden(true)
                }
                .accessibilityLabel(accessibilityLabel)
                .accessibilityValue(text)
                .accessibilityHint("Double-tap to edit")
            }
        }
        .padding(Theme.Space.s)
        .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
        .onChange(of: focused) { _, now in if !now { editing = false } }
    }
}
