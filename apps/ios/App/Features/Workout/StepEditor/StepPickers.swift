import SwiftUI
import CadenceKit

// Input controls of the step sheet: a time wheel (h · min · s), a pace wheel (min:sec per km/mi,
// /100 m, /500 m), a distance field with quick picks, a low–high range of steppers and the role
// chooser. Each one edits a plain value through a binding; the sheet turns values into the step.

/// Hours, minutes and seconds on wheels, the way the Clock app's timer picks a duration.
struct DurationWheel: View {
    @Binding var seconds: Double
    var showHours = true
    var accessibilityName = "Duration"

    var body: some View {
        let total = max(0, Int(seconds.rounded()))
        HStack(spacing: 0) {
            if showHours {
                wheel(value: total / 3600, range: 0...9, unit: "h") { set(h: $0, m: (total % 3600) / 60, s: total % 60) }
            }
            wheel(value: (total % 3600) / 60, range: 0...59, unit: "min") { set(h: total / 3600, m: $0, s: total % 60) }
            wheel(value: total % 60, range: 0...59, unit: "s") { set(h: total / 3600, m: (total % 3600) / 60, s: $0) }
        }
        .frame(height: 150)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(accessibilityName)
    }

    private func set(h: Int, m: Int, s: Int) { seconds = Double(h * 3600 + m * 60 + s) }

    private func wheel(value: Int, range: ClosedRange<Int>, unit: String, set: @escaping (Int) -> Void) -> some View {
        Picker(unit, selection: Binding(get: { value }, set: set)) {
            ForEach(Array(range), id: \.self) { v in
                Text("\(v) \(unit)").monospacedDigit().tag(v)
            }
        }
        .pickerStyle(.wheel)
        .frame(maxWidth: .infinity)
        .clipped()
        .contentShape(Rectangle())
        .accessibilityLabel(unit == "h" ? "Hours" : unit == "min" ? "Minutes" : "Seconds")
    }
}

/// A tappable row showing a value that opens an inline wheel underneath (like the compact date picker).
struct ExpandingRow<Value: View, Editor: View>: View {
    let title: String
    let isOpen: Bool
    let toggle: () -> Void
    @ViewBuilder var value: () -> Value
    @ViewBuilder var editor: () -> Editor
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        VStack(spacing: 0) {
            Button(action: toggle) {
                HStack {
                    Text(title).foregroundStyle(c.fg1)
                    Spacer()
                    value()
                        .font(Theme.Typography.body.monospacedDigit())
                        .foregroundStyle(isOpen ? c.accentInk : c.fg2)
                        .padding(.horizontal, Theme.Space.xs)
                        .padding(.vertical, Theme.Space.xxs)
                        .background(c.surface2, in: RoundedRectangle(cornerRadius: Theme.Radius.small, style: .continuous))
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if isOpen {
                editor()
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
    }
}

/// Minutes and seconds per pace unit on two wheels.
struct PaceWheel: View {
    /// seconds per basis
    @Binding var seconds: Int
    let unit: String

    var body: some View {
        HStack(spacing: 0) {
            Picker("Minutes", selection: Binding(get: { min(59, seconds / 60) }, set: { seconds = $0 * 60 + seconds % 60 })) {
                ForEach(0...59, id: \.self) { Text("\($0)").monospacedDigit().tag($0) }
            }
            .pickerStyle(.wheel).frame(maxWidth: .infinity).clipped().contentShape(Rectangle())
            Text(":").font(.title3.weight(.semibold))
            Picker("Seconds", selection: Binding(get: { seconds % 60 }, set: { seconds = (seconds / 60) * 60 + $0 })) {
                ForEach(0...59, id: \.self) { Text(zero2($0)).monospacedDigit().tag($0) }
            }
            .pickerStyle(.wheel).frame(maxWidth: .infinity).clipped().contentShape(Rectangle())
            Text(unit).font(Theme.Typography.bodySmall).frame(width: 64, alignment: .leading)
        }
        .frame(height: 150)
    }

    private func zero2(_ v: Int) -> String { v < 10 ? "0\(v)" : "\(v)" }
}

/// A distance in metres, typed in m or km (mi for imperial), with quick picks for the sport.
struct DistanceField: View {
    @Binding var metres: Double
    let sport: Sport
    let units: UnitSystem
    @Environment(\.hermesAccent) private var accent
    @State private var text = ""
    @State private var unit: Unit = .km
    @FocusState private var focused: Bool

    enum Unit: String, CaseIterable, Identifiable {
        case m, km, mi
        var id: String { rawValue }
        var metres: Double {
            switch self {
            case .m: return 1
            case .km: return 1000
            case .mi: return 1609.344
            }
        }
    }

    private var units_: [Unit] {
        if sport == .swim || sport == .row { return [.m] }
        return units == .imperial ? [.m, .mi] : [.m, .km]
    }

    private var picks: [Double] {
        switch sport {
        case .swim: return [25, 50, 100, 200, 400]
        case .row: return [250, 500, 1000, 2000]
        case .bike: return [1000, 5000, 10_000, 20_000]
        default: return units == .imperial ? [200, 400, 800, 1609.344] : [200, 400, 800, 1000, 5000]
        }
    }

    var body: some View {
        let c = Theme.colors(accent)
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            HStack(spacing: Theme.Space.s) {
                TextField("Distance", text: $text)
                    .keyboardType(.decimalPad)
                    .font(Theme.Typography.statMedium)
                    .focused($focused)
                    .accessibilityIdentifier("step-distance")
                    .onChange(of: text) { _, t in commit(t) }
                if units_.count > 1 {
                    Picker("Unit", selection: $unit) {
                        ForEach(units_) { Text($0.rawValue).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .frame(width: 110)
                    .onChange(of: unit) { _, _ in text = display(metres) }
                } else {
                    Text(units_[0].rawValue).foregroundStyle(c.fg3)
                }
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: Theme.Space.xs) {
                    ForEach(picks, id: \.self) { m in
                        Button { pick(m) } label: {
                            Text(label(m))
                                .font(Theme.Typography.bodySmall.monospacedDigit())
                                .foregroundStyle(abs(metres - m) < 0.5 ? c.fg1 : c.fg2)
                                .padding(.horizontal, Theme.Space.s)
                                .padding(.vertical, 6)
                                .background(abs(metres - m) < 0.5 ? c.surfaceActive : c.surface2, in: Capsule())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .onAppear {
            if units_.count == 1 { unit = .m } else { unit = metres > 0 && metres < (units == .imperial ? 1600 : 1000) ? .m : units_[1] }
            text = display(metres)
        }
        .toolbar {
            if focused {
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Done") { focused = false }
                }
            }
        }
    }

    private func pick(_ m: Double) {
        metres = m
        unit = (m < 1000 || units_.count == 1) ? .m : units_[1]
        if units == .imperial && abs(m - 1609.344) < 1 { unit = .mi }
        text = display(m)
    }

    private func commit(_ t: String) {
        let v = Double(t.replacingOccurrences(of: ",", with: ".")) ?? 0
        if v > 0 { metres = v * unit.metres }
    }

    private func display(_ m: Double) -> String {
        guard m > 0 else { return "" }
        let v = m / unit.metres
        return Format.number(v, decimals: unit == .m ? 0 : 2, trim: true).replacingOccurrences(of: ",", with: "")
    }

    private func label(_ m: Double) -> String {
        if abs(m - 1609.344) < 1 { return "1 mi" }
        if m >= 1000 && sport != .swim && sport != .row { return Format.number(m / 1000, decimals: 1, trim: true) + " km" }
        return Format.number(m) + " m"
    }
}

/// Low and high of a numeric target on two steppers (low never passes high).
struct RangeSteppers: View {
    @Binding var low: Double
    @Binding var high: Double
    let unit: String
    let step: Double
    let bounds: ClosedRange<Double>
    var lowTitle = "From"
    var highTitle = "To"
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        stepper(lowTitle, value: Binding(get: { low }, set: { v in low = v; if high < v { high = v } }))
        stepper(highTitle, value: Binding(get: { high }, set: { v in high = v; if low > v { low = v } }))
    }

    private func stepper(_ title: String, value: Binding<Double>) -> some View {
        let c = Theme.colors(accent)
        return Stepper(value: value, in: bounds, step: step) {
            HStack {
                Text(title)
                Spacer()
                Text(Format.number(value.wrappedValue) + (unit.isEmpty ? "" : Format.unitSpace + unit))
                    .monospacedDigit()
                    .foregroundStyle(c.fg2)
                    .contentTransition(.numericText(value: value.wrappedValue))
            }
        }
        .accessibilityValue(Format.number(value.wrappedValue) + " " + unit)
    }
}

/// The step's type as five equal buttons (icon over word); the selected one sits on a surface step.
struct RolePicker: View {
    @Binding var role: StepRole
    let sport: Sport
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        HStack(spacing: Theme.Space.xxs) {
            ForEach(StepLabels.roles, id: \.self) { r in
                let on = r == role
                Button { role = r } label: {
                    VStack(spacing: Theme.Space.xxs) {
                        Image(systemName: StepLabels.symbol(r))
                            .font(.body.weight(on ? .semibold : .regular))
                            .frame(height: 22)
                        Text(StepLabels.role(r, sport: sport))
                            .font(Theme.Typography.caption.weight(on ? .semibold : .regular))
                            .lineLimit(1)
                            .minimumScaleFactor(0.7)
                    }
                    .foregroundStyle(on ? c.fg1 : c.fg3)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, Theme.Space.xs)
                    .background(on ? c.surfaceActive : Color.clear, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(StepLabels.role(r, sport: sport))
                .accessibilityAddTraits(on ? .isSelected : [])
                .accessibilityIdentifier("step-role-\(r.rawValue)")
            }
        }
        .sensoryFeedback(.selection, trigger: role)
    }
}
