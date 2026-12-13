import SwiftUI
import CadenceKit

// "This week vs the same point last week": the delta badge and the seven-day bars, shared by the
// Today bar, its sheet and the This week widget. Direction is always arrow + text (and the spoken
// form); colour is only a third cue, on the arrow — the figure itself stays fg-1 (DESIGN_V2 §2:
// "warnings use an icon + fg-1 text").

extension DataColor {
    /// Arrow colour for a week-over-week change: up = green, down = orange, flat / nothing = nil (neutral).
    static func delta(_ direction: DeltaDirection?) -> Color? {
        switch direction {
        case .up?: return good
        case .down?: return serious
        case .flat?, nil: return nil
        }
    }
}

/// "▲ 12%" as a compact badge: coloured arrow glyph, fg-1 magnitude, a faint tint of the same hue.
/// `fullColor: false` (tinted / vibrant widgets) drops the colour; shape and text carry it.
struct DeltaBadge: View {
    let delta: WeekDelta
    var fullColor = true
    /// draws the tinted capsule behind (off for inline use next to small text)
    var filled = true
    var font: Font = Theme.Typography.caption
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        let tint = fullColor ? DataColor.delta(delta.direction) : nil
        HStack(spacing: 3) {
            if let symbol = delta.symbol {
                Image(systemName: symbol)
                    .font(font.weight(.bold))
                    .imageScale(.small)
                    .foregroundStyle(tint ?? (fullColor ? c.fg3 : Color.primary))
            }
            Text(delta.magnitudeText)
                .font(font.weight(.semibold).monospacedDigit())
                .foregroundStyle(fullColor ? (delta.direction == nil ? c.fg3 : c.fg1) : Color.primary)
        }
        .lineLimit(1)
        .fixedSize()
        .padding(.horizontal, filled ? 6 : 0)
        .padding(.vertical, filled ? 2 : 0)
        .background {
            if filled {
                Capsule().fill(tint.map { DataColor.tint($0, 0.14) } ?? (fullColor ? c.surface2 : Color.primary.opacity(0.12)))
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(delta.accessibilityText)
    }
}

/// Seven thin day bars: this week solid (today in the accent where allowed, past days fg-2,
/// future days only a baseline), last week's same day as a faint bar behind. Initials below.
struct WeekProgressBarsView: View {
    let bars: [WeekProgressBar]
    var showsPrevious = true
    var showsInitials = true
    var fullColor = true
    var barWidth: CGFloat = 8
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        HStack(alignment: .bottom, spacing: 0) {
            ForEach(bars) { bar in
                VStack(spacing: 3) {
                    GeometryReader { geo in
                        let h = geo.size.height
                        ZStack(alignment: .bottom) {
                            if showsPrevious && bar.previousFraction > 0 {
                                Capsule()
                                    .fill(fullColor ? c.fg4.opacity(0.35) : Color.primary.opacity(0.2))
                                    .frame(width: barWidth, height: max(barWidth, h * bar.previousFraction))
                            }
                            Capsule()
                                .fill(fill(bar, c))
                                .frame(width: barWidth, height: bar.fraction > 0 ? max(barWidth * 0.75, h * bar.fraction) : 2)
                                .opacity(bar.isFuture ? 0.5 : 1)
                        }
                        .frame(width: geo.size.width, height: h, alignment: .bottom)
                    }
                    if showsInitials {
                        Text(bar.initial)
                            .font(.caption2.weight(bar.isToday ? .bold : .regular))
                            .foregroundStyle(bar.isToday ? (fullColor ? c.accentInk : Color.primary) : (fullColor ? c.fg3 : Color.secondary))
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(bar.accessibilityLabel)
            }
        }
    }

    private func fill(_ bar: WeekProgressBar, _ c: ThemeColors) -> Color {
        guard fullColor else { return bar.isToday ? .primary : .primary.opacity(0.7) }
        if bar.fraction == 0 { return c.line2 }
        return bar.isToday ? c.accentColor : c.fg2
    }
}
