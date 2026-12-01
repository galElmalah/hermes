import SwiftUI
import CadenceKit

// "Compared with last time" on the activity page (web: Context.tsx `PreviousSection`) and the
// toolbar entry into Compare. Lays out `VsLastTimeModel` (CadenceKit) only.

/// This session against the most alike earlier one (`previousSimilar`): paired thin bars per
/// figure (this session fg2, last time a surface step), values and a delta, and "Full compare".
/// Renders nothing when the server found no similar session.
@MainActor
struct VsLastTimeSection: View {
    let detail: ActivityDetail
    @Environment(AppModel.self) private var model

    var body: some View {
        if let vm = VsLastTimeModel(detail: detail, units: model.units), !vm.items.isEmpty {
            CollapsibleSection(.activityPrevious, title: vm.title, summary: vm.summary) {
                VsLastTimeContent(vm: vm)
            }
        }
    }
}

@MainActor
private struct VsLastTimeContent: View {
    let vm: VsLastTimeModel
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        VStack(alignment: .leading, spacing: Theme.Space.m) {
            Text(vm.subtitle)
                .font(Theme.Typography.bodySmall)
                .foregroundStyle(c.fg2)
                .lineLimit(2)
            HStack(spacing: Theme.Space.m) {
                CompareLegendSwatch(color: c.fg2, text: vm.currentLabel)
                CompareLegendSwatch(color: c.surfaceActive, text: vm.previousLabel)
            }
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Theme.Space.m) {
                ForEach(vm.items) { item in
                    VsLastTimeRow(item: item)
                }
            }
            NavigationLink(value: Route.compare(a: vm.currentId, b: vm.previousId)) {
                HStack(spacing: Theme.Space.xxs) {
                    Text("Full compare")
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.semibold))
                        .accessibilityHidden(true)
                }
                .font(Theme.Typography.bodySmall.weight(.medium))
                .foregroundStyle(c.fg2)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("vs-last-time-compare")
            .accessibilityHint("Opens both sessions side by side")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("vs-last-time")
    }
}

@MainActor
private struct VsLastTimeRow: View {
    let item: VsLastTimeItem
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        HStack(alignment: .center, spacing: Theme.Space.s) {
            Text(item.label)
                .font(Theme.Typography.bodySmall)
                .foregroundStyle(c.fg2)
                .lineLimit(1)
                .frame(width: 76, alignment: .leading)
            VStack(spacing: 4) {
                PairBar(fraction: item.currentFraction, color: c.fg2)
                PairBar(fraction: item.previousFraction, color: c.surfaceActive)
            }
            .frame(maxWidth: .infinity)
            VStack(alignment: .trailing, spacing: 2) {
                (Text(item.currentText).foregroundStyle(c.fg1)
                    + Text(item.unit.isEmpty ? "" : Format.unitSpace + item.unit).foregroundStyle(c.fg3)
                    + Text(" / " + item.previousText).foregroundStyle(c.fg3))
                    .font(Theme.Typography.bodySmall.monospacedDigit())
                    .lineLimit(1)
                CompareDeltaBadge(delta: item.delta)
            }
            .frame(minWidth: 112, alignment: .trailing)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(item.accessibilityText))
        .accessibilityIdentifier("vs-last-time-\(item.id)")
    }
}

/// One thin bar of a pair (length = share of the larger value).
@MainActor
private struct PairBar: View {
    let fraction: Double
    let color: Color

    var body: some View {
        GeometryReader { geo in
            Capsule()
                .fill(color)
                .frame(width: max(3, geo.size.width * min(1, max(0, fraction))))
        }
        .frame(height: 6)
    }
}

/// A short line in a series colour + its label (legends of the section and of Compare).
@MainActor
struct CompareLegendSwatch: View {
    let color: Color
    let text: String
    var dashed: Bool = false
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        HStack(spacing: 6) {
            Capsule()
                .fill(color)
                .frame(width: 14, height: 4)
            Text(text)
                .font(Theme.Typography.caption)
                .foregroundStyle(Theme.colors(accent).fg3)
                .lineLimit(1)
        }
    }
}

/// "↗ +8%" — arrow + signed percent. The arrow turns `good` for an improvement (a status colour
/// on a small mark); the text stays neutral (rising fg1, falling fg2, flat fg3, as on the web).
@MainActor
struct CompareDeltaBadge: View {
    let delta: DeltaModel
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        HStack(spacing: 2) {
            Image(systemName: symbol)
                .font(.caption2.weight(.bold))
                .foregroundStyle(delta.isImprovement == true ? DataColor.good : textColor(c))
            Text(delta.text)
                .font(Theme.Typography.caption.monospacedDigit().weight(delta.direction == .up ? .medium : .regular))
                .foregroundStyle(textColor(c))
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(delta.accessibilityText))
    }

    private var symbol: String {
        switch delta.direction {
        case .up: return "arrow.up.right"
        case .down: return "arrow.down.right"
        case .flat: return "arrow.right"
        }
    }

    private func textColor(_ c: ThemeColors) -> Color {
        switch delta.direction {
        case .up: return c.fg1
        case .down: return c.fg2
        case .flat: return c.fg3
        }
    }
}

// MARK: - Toolbar entry

extension View {
    /// A "Compare…" toolbar button that opens Compare for this activity (preselected with the most
    /// alike earlier session). Hidden when there is nothing to compare (no streams, no similar session).
    func compareToolbar(activityId: String, available: Bool) -> some View {
        toolbar {
            if available {
                ToolbarItem(placement: .topBarTrailing) {
                    NavigationLink(value: Route.compare(a: activityId, b: nil)) {
                        Label("Compare\u{2026}", systemImage: "arrow.left.arrow.right")
                    }
                    .accessibilityIdentifier("activity-compare")
                }
            }
        }
    }
}
