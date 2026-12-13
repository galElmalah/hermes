import CadenceKit
import SwiftUI

/// "vs last week" — time, distance, sessions and load as last week → this week with the change
/// ("+1h 25m · +45%"). Rises above 15 % get a warn-coloured arrow and stronger text (no tints, no
/// stripes). Three columns when they fit; on narrow widths / large type each row stacks its change
/// under the values, and at accessibility sizes everything stacks.
@MainActor
struct WeekComparisonView: View {
    let comparison: WeekComparison
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        VStack(alignment: .leading, spacing: Theme.Space.xs) {
            Text(comparison.heading)
                .font(Theme.Typography.caption)
                .foregroundStyle(c.fg3)
            ViewThatFits(in: .horizontal) {
                Grid(alignment: .leading, horizontalSpacing: Theme.Space.m, verticalSpacing: 4) {
                    ForEach(comparison.rows) { r in
                        GridRow {
                            label(r, c)
                            values(r, c)
                            change(r, c)
                        }
                    }
                }
                VStack(alignment: .leading, spacing: Theme.Space.xs) {
                    ForEach(comparison.rows) { r in
                        VStack(alignment: .leading, spacing: 1) {
                            HStack(alignment: .firstTextBaseline, spacing: Theme.Space.s) {
                                label(r, c)
                                Spacer(minLength: Theme.Space.xs)
                                values(r, c)
                            }
                            change(r, c)
                        }
                    }
                }
                // accessibility sizes: label, values and change on their own lines, the values free
                // to wrap (the fixed-size line above was wider than the screen and pushed the whole
                // Calendar past its margins)
                VStack(alignment: .leading, spacing: Theme.Space.xs) {
                    ForEach(comparison.rows) { r in
                        VStack(alignment: .leading, spacing: 1) {
                            label(r, c)
                            values(r, c, wraps: true)
                            change(r, c)
                        }
                    }
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(comparison.spokenHeading + ": " + comparison.text)
    }

    private func label(_ r: WeekComparison.Row, _ c: ThemeColors) -> some View {
        Text(r.label)
            .font(Theme.Typography.bodySmall)
            .foregroundStyle(c.fg3)
            .lineLimit(1)
            .fixedSize()
    }

    private func values(_ r: WeekComparison.Row, _ c: ThemeColors, wraps: Bool = false) -> some View {
        (Text(r.from).foregroundStyle(c.fg3) + Text(" \u{2192} ").foregroundStyle(c.fg3) + Text(r.to).foregroundStyle(c.fg1).fontWeight(.semibold))
            .font(Theme.Typography.bodySmall.monospacedDigit())
            .lineLimit(wraps ? nil : 1)
            .fixedSize(horizontal: !wraps, vertical: true)
    }

    private func change(_ r: WeekComparison.Row, _ c: ThemeColors) -> some View {
        HStack(spacing: 3) {
            Image(systemName: r.direction == .up ? "arrow.up.right" : r.direction == .down ? "arrow.down.right" : "equal")
                .font(.caption2.weight(.bold))
                .foregroundStyle(r.isSteep ? DataColor.warn : c.fg3)
            Text(r.changeText)
                .font(Theme.Typography.bodySmall.monospacedDigit().weight(r.isSteep ? .semibold : .regular))
                .foregroundStyle(r.isSteep ? c.fg1 : c.fg2)
                .lineLimit(1)
                .fixedSize()
        }
    }
}
