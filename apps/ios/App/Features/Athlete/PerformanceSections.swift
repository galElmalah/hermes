import SwiftUI
import CadenceKit

// Athlete → Ride / Run: power and running profiles (radar), the power and race calculators and the
// month-by-month bests (web features/athlete/Performance.tsx).

// MARK: - Profiles

@MainActor
struct PowerProfileSection: View {
    let peaks: PeaksTrend
    let weightKg: Double?
    let sex: Sex
    @State private var period: PeakPeriod = .ninetyDays
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        if let w = weightKg {
            if let vm = PowerProfileModel(peaks: peaks, period: period, weightKg: w, sex: sex) {
                AthleteSection("Power profile", note: PowerProfileModel.description, id: "athlete-power-profile") {
                    ProfileBody(period: $period, radar: vm.radar, typeTitle: "Rider type", typeLabel: vm.typeLabel, typeBlurb: vm.typeBlurb,
                                fallbackNote: vm.fallbackNote, rows: vm.rows, showsComparisonKey: vm.showsComparisonKey)
                }
            }
        } else {
            AthleteSection("Power profile", id: "athlete-power-profile") {
                Text(PowerProfileModel.needsWeight)
                    .font(Theme.Typography.body)
                    .foregroundStyle(Theme.colors(accent).fg3)
            }
        }
    }
}

@MainActor
struct RunProfileSection: View {
    let peaks: PeaksTrend
    @State private var period: PeakPeriod = .ninetyDays
    @Environment(AppModel.self) private var model

    var body: some View {
        if let vm = RunProfileModel(peaks: peaks, period: period, units: model.units) {
            AthleteSection("Running profile", note: RunProfileModel.description, id: "athlete-run-profile") {
                ProfileBody(period: $period, radar: vm.radar, typeTitle: "Profile", typeLabel: vm.typeLabel, typeBlurb: vm.typeBlurb,
                            fallbackNote: vm.fallbackNote, rows: vm.rows, showsComparisonKey: vm.showsComparisonKey)
            }
        }
    }
}

@MainActor
private struct ProfileBody: View {
    @Binding var period: PeakPeriod
    let radar: RadarModel
    let typeTitle: String
    let typeLabel: String
    let typeBlurb: String
    let fallbackNote: String?
    let rows: [ProfileRow]
    let showsComparisonKey: Bool
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        VStack(alignment: .leading, spacing: Theme.Space.l) {
            Picker("Period", selection: $period) {
                ForEach(PeakPeriod.allCases) { p in Text(p.label).tag(p) }
            }
            .pickerStyle(.segmented)
            RadarView(model: radar)
                .frame(height: 280)
                .frame(maxWidth: .infinity)
            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                Text(typeTitle).font(Theme.Typography.label).foregroundStyle(c.fg3)
                Text(typeLabel).font(Theme.Typography.title2).foregroundStyle(c.fg1)
                Text(typeBlurb).font(Theme.Typography.body).foregroundStyle(c.fg2).fixedSize(horizontal: false, vertical: true)
                if let fallbackNote {
                    Text(fallbackNote).font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
                }
            }
            VStack(spacing: 0) {
                ForEach(rows) { r in
                    HStack(spacing: Theme.Space.s) {
                        Text(r.label).font(Theme.Typography.bodySmall).foregroundStyle(c.fg2)
                        Spacer(minLength: Theme.Space.xs)
                        Text(r.value).font(Theme.Typography.body.monospacedDigit()).foregroundStyle(c.fg1)
                        Text(r.detail).font(Theme.Typography.bodySmall.monospacedDigit()).foregroundStyle(c.fg2)
                            .frame(minWidth: 76, alignment: .trailing)
                        Text(r.trailing).font(Theme.Typography.bodySmall.monospacedDigit()).foregroundStyle(c.fg3)
                            .frame(minWidth: 44, alignment: .trailing)
                    }
                    .frame(minHeight: 44)
                    .accessibilityElement(children: .combine)
                    if r.id != rows.last?.id { Divider().overlay(c.line1) }
                }
            }
            if showsComparisonKey {
                ChartKey(color: c.fg3, label: "Dashed: all-time best", dashed: true)
            }
        }
    }
}

/// A radar: rings at 25/50/75/100 % (labelled), one spoke per axis, the all-time shape dashed and the
/// period's shape filled in the accent.
@MainActor
struct RadarView: View {
    let model: RadarModel
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        GeometryReader { geo in
            let size = geo.size
            let center = CGPoint(x: size.width / 2, y: size.height / 2)
            let radius = max(10, min(size.width, size.height) / 2 - 40)
            let n = max(3, model.axes.count)
            ZStack {
                ForEach(Array([0.25, 0.5, 0.75, 1.0].enumerated()), id: \.offset) { i, f in
                    polygon(Array(repeating: f, count: n), center: center, radius: radius)
                        .stroke(i == 3 ? c.line3 : c.line2, lineWidth: 0.75)
                    // ring labels sit between the first two spokes, clear of the axis labels
                    let lp = point(1, n * 2, f, center, radius)
                    Text(model.ringLabels.indices.contains(i) ? model.ringLabels[i] : "")
                        .font(.system(size: 9))
                        .foregroundStyle(c.fg4)
                        .fixedSize()
                        .position(x: lp.x + 16, y: lp.y)
                }
                ForEach(0..<n, id: \.self) { i in
                    Path { p in
                        p.move(to: center)
                        p.addLine(to: point(i, n, 1, center, radius))
                    }
                    .stroke(c.line2, lineWidth: 0.75)
                }
                if let cmp = model.comparison {
                    polygon(cmp, center: center, radius: radius)
                        .stroke(c.fg3, style: StrokeStyle(lineWidth: 1.25, dash: [4, 3]))
                }
                polygon(model.primary, center: center, radius: radius)
                    .fill(c.accentColor.opacity(0.16))
                polygon(model.primary, center: center, radius: radius)
                    .stroke(c.accentColor, lineWidth: 2)
                ForEach(model.axes) { a in
                    let p = point(a.id, n, 1, center, radius)
                    let dx = p.x - center.x, dy = p.y - center.y
                    VStack(spacing: 0) {
                        Text(a.label).font(Theme.Typography.caption.weight(.semibold)).foregroundStyle(c.fg1)
                        Text(a.value).font(.caption2.monospacedDigit()).foregroundStyle(c.fg3)
                    }
                    .fixedSize()
                    .position(x: p.x + (abs(dx) < 1 ? 0 : (dx > 0 ? 30 : -30)), y: p.y + (abs(dy) < 1 ? 0 : (dy > 0 ? 18 : -18)))
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(model.accessibilitySummary))
        .accessibilityIdentifier("athlete-radar")
    }

    private func point(_ i: Int, _ n: Int, _ f: Double, _ center: CGPoint, _ radius: CGFloat) -> CGPoint {
        let angle = -Double.pi / 2 + 2 * Double.pi * Double(i) / Double(n)
        return CGPoint(x: center.x + CGFloat(cos(angle) * f) * radius, y: center.y + CGFloat(sin(angle) * f) * radius)
    }

    private func polygon(_ values: [Double], center: CGPoint, radius: CGFloat) -> Path {
        Path { p in
            for (i, v) in values.enumerated() {
                let pt = point(i, values.count, v, center, radius)
                if i == 0 { p.move(to: pt) } else { p.addLine(to: pt) }
            }
            p.closeSubpath()
        }
    }
}

// MARK: - Calculators

@MainActor
struct PowerCalculatorSection: View {
    let model: PowerCalculatorModel
    @State private var duration = "20:00"
    @State private var watts = ""
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        let hold = model.power(forDuration: duration)
        AthleteSection("Power calculator", note: model.description, id: "athlete-power-calculator") {
            VStack(alignment: .leading, spacing: Theme.Space.m) {
                card(c) {
                    Text("I want to ride for").font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
                    field("m:ss or h:mm:ss", text: $duration, c: c)
                        .accessibilityLabel("Duration (m:ss or h:mm:ss)")
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("You can hold about").font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
                        Text(hold.value).font(Theme.Typography.statSmall).foregroundStyle(c.fg1)
                        if let note = hold.note { Text(note).font(Theme.Typography.bodySmall).foregroundStyle(c.fg3) }
                    }
                }
                card(c) {
                    Text("I want to hold (W)").font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
                    field(model.wattsPlaceholder, text: $watts, c: c)
                        .accessibilityLabel("Power in watts")
                    Text(model.duration(forWatts: watts))
                        .font(watts.isEmpty ? Theme.Typography.bodySmall : Theme.Typography.statSmall)
                        .foregroundStyle(watts.isEmpty ? c.fg3 : c.fg1)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Text("How your power decays with duration").font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
                ScrollView(.horizontal, showsIndicators: false) {
                    Grid(alignment: .trailing, horizontalSpacing: Theme.Space.m, verticalSpacing: Theme.Space.xs) {
                        GridRow {
                            Text("Duration").gridColumnAlignment(.leading)
                            ForEach(model.decay) { Text($0.label) }
                        }
                        .font(Theme.Typography.caption)
                        .foregroundStyle(c.fg3)
                        GridRow {
                            Text("Model").foregroundStyle(c.fg3)
                            ForEach(model.decay) { Text($0.model).foregroundStyle(c.fg1) }
                        }
                        GridRow {
                            Text("Your 90 d best").foregroundStyle(c.fg3)
                            ForEach(model.decay) { Text($0.best).foregroundStyle(c.fg2) }
                        }
                        GridRow {
                            Text("% of CP").foregroundStyle(c.fg3)
                            ForEach(model.decay) { Text($0.percentOfCP).foregroundStyle(c.fg3) }
                        }
                    }
                    .font(Theme.Typography.numeric)
                }
            }
        }
    }

    private func card<Content: View>(_ c: ThemeColors, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: Theme.Space.xs) { content() }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Theme.Space.m)
            .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
    }

    private func field(_ placeholder: String, text: Binding<String>, c: ThemeColors) -> some View {
        TextField(placeholder, text: text)
            .keyboardType(.numbersAndPunctuation)
            .font(.title3.monospacedDigit())
            .padding(.horizontal, Theme.Space.s)
            .frame(height: 44)
            .background(c.surface2, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
    }
}

@MainActor
struct RaceCalculatorSection: View {
    let model: RaceCalculatorModel
    @State private var custom = ""
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        AthleteSection("Race calculator", note: model.description, id: "athlete-race-calculator") {
            VStack(alignment: .leading, spacing: Theme.Space.s) {
                HStack(spacing: Theme.Space.s) {
                    Text("Any distance").font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
                    TextField(model.customPlaceholder, text: $custom)
                        .keyboardType(.decimalPad)
                        .font(Theme.Typography.body.monospacedDigit())
                        .padding(.horizontal, Theme.Space.s)
                        .frame(width: 150, height: 40)
                        .background(c.surface2, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
                        .accessibilityLabel(model.units == .imperial ? "Distance in miles" : "Distance in kilometres")
                }
                Grid(alignment: .trailing, horizontalSpacing: Theme.Space.s, verticalSpacing: Theme.Space.xs) {
                    GridRow {
                        Text("Distance").gridColumnAlignment(.leading)
                        Text("Predicted")
                        Text("Pace")
                        Text("Fade")
                    }
                    .font(Theme.Typography.caption)
                    .foregroundStyle(c.fg3)
                    ForEach(model.rows(custom: custom)) { r in
                        Divider().overlay(c.line1).gridCellUnsizedAxes(.horizontal)
                        GridRow {
                            Text(r.label).font(Theme.Typography.body).foregroundStyle(c.fg2)
                            Text(r.time).font(Theme.Typography.statSmall).foregroundStyle(c.fg1)
                            Text(r.pace).font(Theme.Typography.numeric).foregroundStyle(c.fg2)
                            Text(r.fade).font(Theme.Typography.numeric).foregroundStyle(c.fg3)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            }
        }
    }
}

// MARK: - Bests over time

@MainActor
struct OverTimeSection: View {
    let sport: Sport
    let peaks: PeaksTrend
    let monthKeys: [String]
    let weightKg: Double?
    @State private var perKg = false
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let vm = sport == .bike
            ? OverTimeModel.power(peaks: peaks, months: monthKeys, weightKg: weightKg, perKg: perKg)
            : OverTimeModel.pace(peaks: peaks, months: monthKeys, units: model.units)
        if let vm {
            AthleteSection(vm.title, note: vm.description, id: "athlete-over-time") {
                VStack(alignment: .leading, spacing: Theme.Space.s) {
                    if sport == .bike && weightKg != nil {
                        Picker("Unit", selection: $perKg) {
                            Text("W").tag(false)
                            Text("W/kg").tag(true)
                        }
                        .pickerStyle(.segmented)
                        .frame(maxWidth: 160)
                    }
                    OverTimeTable(model: vm)
                    legend
                }
            }
        }
    }

    private var legend: some View {
        let c = Theme.colors(accent)
        return VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Capsule().fill(c.accentColor.opacity(0.22)).frame(width: 20, height: 12)
                Text("Month you set your best")
            }
            Text("Brighter = closer to your best \u{00B7} tap a value to open it")
        }
        .font(Theme.Typography.caption)
        .foregroundStyle(c.fg3)
    }
}

/// Row labels pinned on the left; the months scroll sideways (newest first, all-time last).
@MainActor
private struct OverTimeTable: View {
    let model: OverTimeModel
    @Environment(\.hermesAccent) private var accent

    private let rowHeight: CGFloat = 40

    var body: some View {
        let c = Theme.colors(accent)
        HStack(alignment: .top, spacing: 0) {
            VStack(alignment: .leading, spacing: 0) {
                Text(" ").font(Theme.Typography.caption).frame(height: 28)
                ForEach(model.rows) { r in
                    Text(r.label)
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg2)
                        .frame(height: rowHeight, alignment: .leading)
                }
            }
            .frame(width: 64, alignment: .leading)
            ScrollView(.horizontal, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 0) {
                        ForEach(Array(model.columns.enumerated()), id: \.offset) { i, col in
                            Text(col)
                                .font(Theme.Typography.caption.weight(i == model.columns.count - 1 ? .semibold : .regular))
                                .foregroundStyle(i == model.columns.count - 1 ? c.fg2 : c.fg3)
                                .frame(width: 76, height: 28)
                        }
                    }
                    ForEach(model.rows) { r in
                        HStack(spacing: 0) {
                            ForEach(r.cells) { cell in cellView(cell, c) }
                        }
                        .frame(height: rowHeight)
                        .overlay(alignment: .top) { Rectangle().fill(c.line1).frame(height: 0.5) }
                    }
                }
            }
            .defaultScrollAnchor(.leading)
        }
        .accessibilityIdentifier("athlete-over-time-table")
    }

    @ViewBuilder
    private func cellView(_ cell: OverTimeCell, _ c: ThemeColors) -> some View {
        let color: Color = cell.isAllTime || cell.isBest ? c.fg1 : [c.fg4, c.fg1, c.fg2, c.fg3][max(0, min(3, cell.tone))]
        let label = Text(cell.text)
            .font(Theme.Typography.numeric.weight(cell.isAllTime || cell.isBest ? .semibold : .regular))
            .foregroundStyle(color)
            .padding(.horizontal, 8)
            .frame(height: 26)
            .background(cell.isBest ? c.accentColor.opacity(0.22) : Color.clear, in: Capsule())
            .lineLimit(1)
            .fixedSize()
            .frame(width: 76)
        if let id = cell.activityId {
            NavigationLink(value: Route.activity(id: id)) { label }
                .buttonStyle(.plain)
        } else {
            label
        }
    }
}
