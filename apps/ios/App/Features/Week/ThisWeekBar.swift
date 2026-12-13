import SwiftUI
import CadenceKit

/// "This week" pinned under the navigation bar (Today): distance + change, time + change,
/// sessions, all against the same point last week. One tap opens the detail sheet.
///
/// Layout follows the text size: one line when it fits, then label above the figures, and at
/// accessibility sizes one figure per line. VoiceOver reads it as one button with a full sentence.
@MainActor
struct ThisWeekBar: View {
    let summary: WeekProgressSummary
    let action: () -> Void
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let c = Theme.colors(accent)
        Button(action: action) {
            HStack(spacing: Theme.Space.xs) {
                content(c)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(c.fg3)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, Theme.Space.s)
            .padding(.vertical, Theme.Space.xs)
            .frame(minHeight: 44)
            .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
        }
        .buttonStyle(ThisWeekBarButtonStyle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(summary.accessibilityLabel)
        .accessibilityHint("Shows this week against last week")
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("this-week-bar")
    }

    @ViewBuilder
    private func content(_ c: ThemeColors) -> some View {
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                title(c)
                figures(c, axis: .vertical)
            }
        } else {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: Theme.Space.s) {
                    title(c)
                    figures(c, axis: .horizontal)
                }
                VStack(alignment: .leading, spacing: 2) {
                    title(c)
                    figures(c, axis: .horizontal)
                }
                VStack(alignment: .leading, spacing: 2) {
                    title(c)
                    figures(c, axis: .vertical)
                }
            }
        }
    }

    private func title(_ c: ThemeColors) -> some View {
        Text(summary.title)
            .font(Theme.Typography.label)
            .foregroundStyle(c.fg3)
            .lineLimit(1)
            .fixedSize()
    }

    @ViewBuilder
    private func figures(_ c: ThemeColors, axis: Axis) -> some View {
        let layout = axis == .horizontal
            ? AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: Theme.Space.s))
            : AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
        layout {
            if let d = summary.distance {
                figure(value: d.value, unit: d.unit, delta: summary.distanceDelta, c)
            }
            figure(value: summary.timeText, unit: nil, delta: summary.timeDelta, c)
            if let sessions = summary.sessions {
                figure(value: "\(sessions)", unit: sessions == 1 ? "session" : "sessions", delta: nil, c)
            }
        }
    }

    private func figure(value: String, unit: String?, delta: WeekDelta?, _ c: ThemeColors) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            HStack(alignment: .firstTextBaseline, spacing: 2) {
                Text(value)
                    .font(Theme.Typography.statSmall)
                    .foregroundStyle(c.fg1)
                if let unit {
                    Text(unit)
                        .font(Theme.Typography.caption)
                        .foregroundStyle(c.fg3)
                }
            }
            if let delta { DeltaBadge(delta: delta) }
        }
        .lineLimit(1)
        .fixedSize()
    }
}

/// Pressed = surface step (no scale, so the pinned bar never jumps).
private struct ThisWeekBarButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

/// Pins the This week bar under the navigation bar and owns its sheet. Shows nothing until a
/// `WeekProgress` is known (older servers never send one).
@MainActor
struct ThisWeekBarModifier: ViewModifier {
    let progress: WeekProgress?
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showsDetail = false

    func body(content: Content) -> some View {
        let resolved = progress?.resolved(today: model.today)
        content
            .safeAreaInset(edge: .top, spacing: 0) {
                if let resolved {
                    ThisWeekBar(summary: WeekProgressSummary(resolved, units: model.units, today: model.today)) {
                        showsDetail = true
                    }
                    .padding(.horizontal, Theme.Space.gutter)
                    .padding(.top, Theme.Space.xxs)
                    .padding(.bottom, Theme.Space.xs)
                    .frame(maxWidth: 700)
                    .frame(maxWidth: .infinity)
                    .background(Theme.colors(accent).canvas)
                    .transition(.opacity)
                }
            }
            .animation(Theme.Motion.resolved(Theme.Motion.base, reduceMotion: reduceMotion), value: resolved == nil)
            .sheet(isPresented: $showsDetail) {
                if let resolved {
                    ThisWeekSheet(initial: resolved)
                        .presentationDetents([.medium, .large])
                        .presentationDragIndicator(.visible)
                }
            }
    }
}

extension View {
    /// The pinned "This week vs last week" bar (Today).
    func thisWeekBar(_ progress: WeekProgress?) -> some View {
        modifier(ThisWeekBarModifier(progress: progress))
    }
}
