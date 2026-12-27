import SwiftUI
import Charts
import CadenceKit

// The activity page's interactive analysis (laps first): the range header (what is selected, From /
// To fields, zoom, clear), the lap bar (‹ Lap 2 of 10 · Work ›, the lap's figures), the zone-coloured
// lap strip, the stacked stream charts with lap boundaries, the selection wash, plan bands and zone
// shading, the chart options, the range figures, and the laps table. Every string and number comes
// from CadenceKit (`ActivityAnalysis.swift`, `ChartOverlays.swift`, `LapSets.swift`).

/// Width of the y label column on every stacked activity chart and the lap strip, so they line up.
private let yLabelWidth: CGFloat = 34

// MARK: - Charts section

@MainActor
struct ActivityChartsSection: View {
    let store: ActivityStore
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        if let chart = store.shownChart {
            VStack(alignment: .leading, spacing: Theme.Space.xl) {
                ScreenSection("Charts") {
                    VStack(alignment: .leading, spacing: Theme.Space.s) {
                        if let f = store.figures {
                            RangeHeader(store: store, figures: f)
                        }
                        if store.lapSet.options.count > 1 {
                            LapModeChips(store: store)
                        }
                        if let strip = store.strip {
                            LapBarView(store: store)
                            LapStripView(store: store, strip: strip, xDomain: chart.xDomain)
                        }
                        readoutLine(c)
                        if let primary = chart.primary {
                            trackView(primary, chart: chart, c, showsXAxis: true)
                        }
                        if chart.primary != nil, let e = chart.elevation, let s = e.summary {
                            HStack(spacing: Theme.Space.xs) {
                                ChartKey(color: c.fg4, label: "Elevation (shaded)")
                                Text(s)
                                    .font(Theme.Typography.caption.monospacedDigit())
                                    .foregroundStyle(c.fg3)
                            }
                        }
                        ChartOptionsRow(store: store, chart: chart)
                        if let f = store.figures {
                            RangeFiguresGrid(figures: f.figures)
                                .padding(.top, Theme.Space.xs)
                        }
                    }
                }
                let secondary = chart.secondary.filter { !store.hiddenTracks.contains($0.metric) }
                if !secondary.isEmpty {
                    CollapsibleSection(.activityMoreCharts, title: "More charts",
                                       summary: secondary.map(\.label).joined(separator: ", ")) {
                        VStack(alignment: .leading, spacing: Theme.Space.m) {
                            ForEach(secondary) { track in
                                trackView(track, chart: chart, c, showsXAxis: track.id == secondary.last?.id)
                            }
                        }
                    }
                }
            }
        }
    }

    private func overlays(_ track: StreamTrack, chart: StreamChartModel) -> TrackOverlays {
        var o = TrackOverlays()
        o.lapBoundaries = store.lapSet.isUsable ? chart.lapBoundaries(store.lapSet) : []
        o.highlight = store.draggedRange ?? store.range
        if store.showsPlan { o.bands = store.bands[track.metric] ?? [] }
        if store.showsZones, let b = store.zoneBounds[track.metric] { o.zones = chart.zoneShading(track, bounds: b) }
        return o
    }

    private func trackView(_ track: StreamTrack, chart: StreamChartModel, _ c: ThemeColors, showsXAxis: Bool) -> some View {
        VStack(alignment: .leading, spacing: Theme.Space.xxs) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Space.xs) {
                ChartKey(color: StreamColor.color(track.metric, accent: accent), label: track.label)
                if let s = track.summary {
                    Text(s)
                        .font(Theme.Typography.caption.monospacedDigit())
                        .foregroundStyle(c.fg3)
                }
                Spacer(minLength: 0)
            }
            TrackChart(model: chart, track: track,
                       height: track.isPrimary ? 180 : 110,
                       showsXAxis: showsXAxis,
                       showsElevation: track.isPrimary && chart.elevation != nil,
                       overlays: overlays(track, chart: chart),
                       yLabelWidth: yLabelWidth,
                       selection: Binding(get: { store.selection }, set: { store.selection = $0 }),
                       onRange: { store.dragRange($0) })
        }
    }

    /// Fixed-height readout: the hint until the athlete scrubs, then the values at that point.
    @ViewBuilder
    private func readoutLine(_ c: ThemeColors) -> some View {
        Group {
            if let r = store.readout {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(alignment: .firstTextBaseline, spacing: Theme.Space.m) {
                        VStack(alignment: .leading, spacing: 0) {
                            Text(r.timeText).font(Theme.Typography.statSmall).foregroundStyle(c.fg1)
                            Text(r.distanceText ?? " ").font(Theme.Typography.caption.monospacedDigit()).foregroundStyle(c.fg3)
                        }
                        ForEach(r.items) { item in
                            VStack(alignment: .leading, spacing: 0) {
                                HStack(alignment: .firstTextBaseline, spacing: 2) {
                                    Text(item.value).font(Theme.Typography.statSmall).foregroundStyle(c.fg1)
                                    Text(item.unit).font(Theme.Typography.caption).foregroundStyle(c.fg3)
                                }
                                Text(item.label).font(Theme.Typography.caption).foregroundStyle(c.fg3)
                            }
                        }
                    }
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(r.accessibilityText))
            } else {
                Text("Drag sideways across a chart to read the values.")
                    .font(Theme.Typography.bodySmall)
                    .foregroundStyle(c.fg3)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .frame(minHeight: 40, alignment: .leading)
        .animation(nil, value: store.selection)
    }
}

// MARK: - Range header (what is selected · From – To · zoom · clear)

@MainActor
private struct RangeHeader: View {
    let store: ActivityStore
    let figures: RangeFiguresModel
    @Environment(\.hermesAccent) private var accent
    @State private var from = ""
    @State private var to = ""
    @State private var invalid = false
    @FocusState private var focused: Bool

    var body: some View {
        let c = Theme.colors(accent)
        VStack(alignment: .leading, spacing: Theme.Space.xxs) {
            HStack(spacing: Theme.Space.xs) {
                Text(figures.title)
                    .font(Theme.Typography.bodySmall.weight(figures.isWholeActivity ? .regular : .semibold))
                    .foregroundStyle(figures.isWholeActivity ? c.fg3 : c.fg1)
                    .lineLimit(1)
                    .layoutPriority(1)
                    .contentTransition(.opacity)
                    .accessibilityIdentifier("range-title")
                Spacer(minLength: Theme.Space.xxs)
                field("From", text: $from, c)
                Text(Format.enDash).foregroundStyle(c.fg4).accessibilityHidden(true)
                field("To", text: $to, c)
                if !figures.isWholeActivity {
                    Button {
                        store.setZoom(store.zoom == nil ? store.range : nil)
                    } label: {
                        Image(systemName: store.zoom == nil ? "plus.magnifyingglass" : "minus.magnifyingglass")
                            .frame(width: 36, height: 36)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(c.fg2)
                    .accessibilityLabel(store.zoom == nil ? "Zoom to selection" : "Show the whole activity")
                    .accessibilityIdentifier("range-zoom")
                    Button {
                        store.setZoom(nil)
                        store.select(nil)
                    } label: {
                        Image(systemName: "xmark")
                            .font(.footnote.weight(.semibold))
                            .frame(width: 36, height: 36)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(c.fg2)
                    .accessibilityLabel("Clear selection")
                    .accessibilityIdentifier("range-clear")
                }
            }
            .frame(minHeight: 36)
            Text(invalid ? "Type a time like 12:30, 1:05:30, 90s or 15m." :
                    (figures.isWholeActivity ? "Hold and drag on a chart, pick a lap, tap a peak or a step, or type a start and end time."
                                             : "Figures for this range."))
                .font(Theme.Typography.caption)
                .foregroundStyle(invalid ? DataColor.warn : c.fg3)
        }
        .onAppear(perform: sync)
        .onChange(of: figures) { _, _ in if !focused { sync() } }
        .onChange(of: focused) { _, isFocused in if !isFocused { commit() } }
        .animation(Theme.Motion.fast, value: figures.title)
    }

    private func field(_ label: String, text: Binding<String>, _ c: ThemeColors) -> some View {
        TextField(label, text: text)
            .font(Theme.Typography.bodySmall.monospacedDigit())
            .multilineTextAlignment(.center)
            .keyboardType(.numbersAndPunctuation)
            .submitLabel(.done)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .focused($focused)
            .onSubmit(commit)
            .frame(width: 66, height: 32)
            .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.small, style: .continuous))
            .accessibilityLabel("\(label) time")
            .accessibilityIdentifier("range-\(label.lowercased())")
    }

    private func sync() {
        from = figures.fromText
        to = figures.toText
    }

    private func commit() {
        guard from != figures.fromText || to != figures.toText else { invalid = false; return }
        invalid = !store.commitTyped(from: from, to: to)
        if !invalid { sync() }
    }
}

// MARK: - Lap set chips (Device laps · Km splits · Intervals)

@MainActor
private struct LapModeChips: View {
    let store: ActivityStore
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: Theme.Space.xs) {
                ForEach(store.lapSet.options) { o in
                    let isOn = o.mode == store.lapSet.mode
                    Button {
                        withAnimation(Theme.Motion.snappy) { store.setLapMode(o.mode) }
                    } label: {
                        Text(o.label)
                            .font(Theme.Typography.bodySmall.weight(isOn ? .semibold : .regular))
                            .foregroundStyle(isOn ? c.fg1 : c.fg2)
                            .padding(.horizontal, Theme.Space.s)
                            .frame(minHeight: 34)
                            .background(isOn ? c.surface3 : c.surface1, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(isOn ? .isSelected : [])
                    .accessibilityIdentifier("lap-mode-\(o.mode.rawValue)")
                }
            }
        }
        .sensoryFeedback(.selection, trigger: store.lapSet.mode)
    }
}

// MARK: - Lap bar

@MainActor
private struct LapBarView: View {
    let store: ActivityStore
    @Environment(\.hermesAccent) private var accent
    @Environment(AppModel.self) private var model

    var body: some View {
        let c = Theme.colors(accent)
        let set = store.lapSet
        let bar = store.selectedLap.map { LapBarModel(set: set, position: $0, sport: sport, units: model.units) }
        HStack(spacing: 0) {
            stepper("chevron.left", label: "Previous \(set.noun.lowercased())", id: "lap-previous",
                    enabled: bar?.canStepBack ?? true) { store.stepLap(-1) }
            VStack(spacing: 2) {
                if let bar {
                    HStack(alignment: .firstTextBaseline, spacing: 0) {
                        Text(bar.name).font(Theme.Typography.bodySmall.weight(.semibold)).foregroundStyle(c.fg1)
                        Text(bar.countText).font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
                        if let k = bar.kindText {
                            Text(Format.dot + k).font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
                        }
                    }
                    FlowFigures(items: bar.figures)
                } else {
                    Text(LapBarModel.hint(set))
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg3)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                }
            }
            .frame(maxWidth: .infinity)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(bar?.accessibilityText ?? LapBarModel.hint(set)))
            .accessibilityIdentifier("lap-bar")
            stepper("chevron.right", label: "Next \(set.noun.lowercased())", id: "lap-next",
                    enabled: bar?.canStepForward ?? true) { store.stepLap(1) }
            if bar != nil {
                stepper("xmark", label: "Clear \(set.noun.lowercased()) selection", id: "lap-clear", enabled: true) {
                    store.select(nil)
                }
            }
        }
        .padding(.vertical, Theme.Space.xxs)
        .frame(minHeight: 52)
        .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
        .sensoryFeedback(.selection, trigger: store.selectedLap)
    }

    private var sport: Sport { store.vm?.sport ?? .other }

    private func stepper(_ symbol: String, label: String, id: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.footnote.weight(.semibold))
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(Theme.colors(accent).fg2)
        .disabled(!enabled)
        .opacity(enabled ? 1 : 0.3)
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
    }
}

/// Figures that wrap onto a second line on narrow phones: value in fg1, unit in fg3.
@MainActor
private struct FlowFigures: View {
    let items: [FigureItem]
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        ViewThatFits(in: .horizontal) {
            row(items, c)
            VStack(spacing: 1) {
                row(Array(items.prefix(3)), c)
                row(Array(items.dropFirst(3)), c)
            }
        }
        .font(Theme.Typography.caption.monospacedDigit())
    }

    private func row(_ xs: [FigureItem], _ c: ThemeColors) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.Space.s) {
            ForEach(xs) { f in
                HStack(alignment: .firstTextBaseline, spacing: 2) {
                    Text(f.value).foregroundStyle(c.fg1)
                    if !f.unit.isEmpty { Text(f.unit).foregroundStyle(c.fg3) }
                }
                .fixedSize()
            }
        }
    }
}

// MARK: - Lap strip

/// A mini profile of the laps above the tracks: width = duration, height = output, fill = zone.
/// Tap a bar to select the lap; slide along the strip to step through laps. Drawn as a chart with
/// the same x scale and y label column as the tracks below, so a bar sits over its own span.
@MainActor
private struct LapStripView: View {
    let store: ActivityStore
    let strip: LapStripModel
    let xDomain: ClosedRange<Double>
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        let selected = store.selectedLap
        let gap = (xDomain.upperBound - xDomain.lowerBound) * 0.0025
        Chart {
            ForEach(strip.bars) { bar in
                let isOn = bar.id == selected
                RectangleMark(xStart: .value("From", bar.startSec + gap),
                              xEnd: .value("To", max(bar.startSec + gap, bar.endSec - gap)),
                              yStart: .value("Base", 0),
                              yEnd: .value("Output", bar.height))
                    .foregroundStyle(fill(bar, c))
                    .opacity(selected == nil ? (bar.kind == .rest ? 0.55 : 0.9) : (isOn ? 1 : 0.32))
                    .cornerRadius(2.5)
                if isOn {
                    RectangleMark(xStart: .value("From", bar.startSec + gap),
                                  xEnd: .value("To", max(bar.startSec + gap, bar.endSec - gap)),
                                  yStart: .value("Tick", -0.2), yEnd: .value("Tick", -0.08))
                        .foregroundStyle(c.fg1)
                        .cornerRadius(1)
                }
            }
        }
        .chartXScale(domain: xDomain)
        .chartYScale(domain: -0.2...1)
        .chartLegend(.hidden)
        .chartPlotStyle { $0.clipped() }
        .hermesAxes(xTicks: [], yTicks: [ChartTick(value: 0, label: "")], showsX: false, yLabelWidth: yLabelWidth, accent: accent)
        .chartOverlay { proxy in
            GeometryReader { geo in
                if let anchor = proxy.plotFrame {
                    let plot = geo[anchor]
                    Rectangle()
                        .fill(Color.clear)
                        .contentShape(Rectangle())
                        // tap selects; a sideways slide steps through laps; a vertical swipe scrolls
                        .onTapGesture { p in pick(p.x - plot.minX, proxy: proxy, width: plot.width) }
                        .simultaneousGesture(
                            DragGesture(minimumDistance: 12)
                                .onChanged { g in
                                    guard abs(g.translation.width) > abs(g.translation.height) else { return }
                                    pick(g.location.x - plot.minX, proxy: proxy, width: plot.width)
                                }
                        )
                        .frame(width: plot.width, height: plot.height)
                        .offset(x: plot.minX, y: plot.minY)
                }
            }
        }
        .frame(height: 38)
        .animation(Theme.Motion.fast, value: selected)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("\(store.lapSet.laps.count) \(store.lapSet.pluralNoun)"))
        .accessibilityValue(Text(selected.map { store.lapSet.name(at: $0) } ?? "None selected"))
        .accessibilityHint("Swipe up or down to step through them")
        .accessibilityAdjustableAction { dir in
            switch dir {
            case .increment: store.stepLap(1)
            case .decrement: store.stepLap(-1)
            @unknown default: break
            }
        }
        .accessibilityIdentifier("lap-strip")
    }

    private func fill(_ bar: LapStripBar, _ c: ThemeColors) -> Color {
        bar.level.map { DataColor.zone($0) } ?? c.fg3
    }

    private func pick(_ x: CGFloat, proxy: ChartProxy, width: CGFloat) {
        guard let sec = proxy.value(atX: min(max(0, x), max(0, width - 0.5)), as: Double.self),
              let i = strip.bar(at: sec), i != store.selectedLap else { return }
        store.selectLap(i)
    }
}

// MARK: - Chart options (Plan · Zones · Tracks)

@MainActor
private struct ChartOptionsRow: View {
    let store: ActivityStore
    let chart: StreamChartModel
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        let hasPlan = !store.bands.isEmpty
        let hasZones = chart.tracks.contains { store.zoneBounds[$0.metric] != nil }
        let optional = chart.secondary
        if hasPlan || hasZones || !optional.isEmpty {
            HStack(spacing: Theme.Space.xs) {
                if hasPlan {
                    chip("Plan", on: store.showsPlan, id: "chart-plan", c) { store.showsPlan.toggle() }
                }
                if hasZones {
                    chip("Zones", on: store.showsZones, id: "chart-zones", c) { store.showsZones.toggle() }
                }
                Spacer(minLength: 0)
                if !optional.isEmpty {
                    Menu {
                        ForEach(optional) { t in
                            Toggle(t.label, isOn: Binding(get: { !store.hiddenTracks.contains(t.metric) },
                                                          set: { on in
                                                              if on { store.hiddenTracks.remove(t.metric) } else { store.hiddenTracks.insert(t.metric) }
                                                          }))
                        }
                    } label: {
                        Label("Tracks", systemImage: "slider.horizontal.3")
                            .font(Theme.Typography.bodySmall)
                            .foregroundStyle(c.fg2)
                            .frame(minHeight: 34)
                    }
                    .accessibilityIdentifier("chart-tracks")
                }
            }
        }
    }

    private func chip(_ title: String, on: Bool, id: String, _ c: ThemeColors, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Image(systemName: on ? "checkmark" : "plus")
                    .font(.caption2.weight(.bold))
                Text(title)
            }
            .font(Theme.Typography.bodySmall)
            .foregroundStyle(on ? c.fg1 : c.fg2)
            .padding(.horizontal, Theme.Space.s)
            .frame(minHeight: 34)
            .background(on ? c.surface3 : c.surface1, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier(id)
    }
}

// MARK: - Range figures

@MainActor
private struct RangeFiguresGrid: View {
    let figures: [KeyFigure]
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let c = Theme.colors(accent)
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: Theme.Space.s, alignment: .topLeading),
                                 count: typeSize.isAccessibilitySize ? 2 : 3),
                  alignment: .leading, spacing: Theme.Space.s) {
            ForEach(figures) { f in
                VStack(alignment: .leading, spacing: 1) {
                    Text(f.label)
                        .font(Theme.Typography.caption)
                        .foregroundStyle(c.fg3)
                        .lineLimit(1)
                    HStack(alignment: .firstTextBaseline, spacing: 2) {
                        Text(f.value)
                            .font(Theme.Typography.statSmall)
                            .foregroundStyle(c.fg1)
                            .contentTransition(.numericText())
                        if !f.unit.isEmpty {
                            Text(f.unit)
                                .font(Theme.Typography.caption)
                                .foregroundStyle(c.fg3)
                        }
                    }
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(f.accessibilityText))
            }
        }
        .accessibilityIdentifier("range-figures")
    }
}

// MARK: - Laps section

@MainActor
struct ActivityLapsSection: View {
    let store: ActivityStore
    let table: LapsTableModel
    @ScaledMetric(relativeTo: .subheadline) private var rowHeight: CGFloat = 40
    @ScaledMetric(relativeTo: .subheadline) private var columnWidth: CGFloat = 76
    @ScaledMetric(relativeTo: .subheadline) private var firstWidth: CGFloat = 64
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        CollapsibleSection(.activityLaps, title: table.title, summary: "\(table.rows.count) \(store.lapSet.pluralNoun)") {
            VStack(alignment: .leading, spacing: Theme.Space.s) {
                if store.lapSet.options.count > 1 {
                    LapModeChips(store: store)
                }
                Text(table.description)
                    .font(Theme.Typography.caption)
                    .foregroundStyle(c.fg3)
                    .fixedSize(horizontal: false, vertical: true)
                if table.rows.count > 12 {
                    ScrollView(.vertical) { grid(c) }
                        .frame(height: rowHeight * 13.5)
                } else {
                    grid(c)
                }
            }
        }
    }

    private func grid(_ c: ThemeColors) -> some View {
        HStack(alignment: .top, spacing: 0) {
            nameColumn(c)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .top, spacing: 0) {
                    ForEach(Array(table.columns.enumerated()), id: \.offset) { i, col in
                        valueColumn(i, col, c)
                    }
                }
            }
        }
    }

    private func header(_ title: String, _ unit: String, width: CGFloat, alignment: Alignment, _ c: ThemeColors) -> some View {
        VStack(alignment: alignment == .leading ? .leading : .trailing, spacing: 0) {
            Text(title).font(Theme.Typography.label).foregroundStyle(c.fg3).lineLimit(1)
            Text(unit.isEmpty ? " " : unit).font(.caption2).foregroundStyle(c.fg4).lineLimit(1)
        }
        .frame(width: width, height: rowHeight, alignment: alignment)
    }

    private func nameColumn(_ c: ThemeColors) -> some View {
        VStack(spacing: 0) {
            header(table.nameTitle, "", width: firstWidth, alignment: .leading, c)
            ForEach(table.rows) { row in
                rowButton(row) {
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        Text(row.name)
                            .font(Theme.Typography.numeric.weight(row.kind == .work ? .semibold : .regular))
                            .foregroundStyle(row.kind == .rest ? c.fg3 : c.fg1)
                        if let k = row.kindText {
                            Text(k).font(.caption2).foregroundStyle(row.kind == .rest ? c.fg4 : c.fg3)
                        }
                    }
                    .frame(width: firstWidth, height: rowHeight, alignment: .leading)
                }
            }
            ForEach(table.footers) { f in
                Text(f.name)
                    .font(Theme.Typography.caption.weight(.semibold))
                    .foregroundStyle(c.fg1)
                    .lineLimit(2)
                    .minimumScaleFactor(0.8)
                    .frame(width: firstWidth, height: rowHeight, alignment: .leading)
                    .background(alignment: .top) { if f.id == table.footers.first?.id { Rectangle().fill(c.line2).frame(height: 1) } }
            }
        }
    }

    private func valueColumn(_ i: Int, _ col: LapColumn, _ c: ThemeColors) -> some View {
        VStack(spacing: 0) {
            header(col.title, col.unit, width: columnWidth, alignment: .trailing, c)
            ForEach(table.rows) { row in
                rowButton(row, column: i) {
                    Text(i < row.cells.count ? row.cells[i] : "")
                        .font(Theme.Typography.numeric)
                        .foregroundStyle(row.kind == .rest ? c.fg3 : (col.isSecondary ? c.fg2 : c.fg1))
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                        .frame(width: columnWidth, height: rowHeight, alignment: .trailing)
                }
            }
            ForEach(table.footers) { f in
                Text(i < f.cells.count ? f.cells[i] : "")
                    .font(Theme.Typography.numeric)
                    .foregroundStyle(c.fg2)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                    .frame(width: columnWidth, height: rowHeight, alignment: .trailing)
                    .background(alignment: .top) { if f.id == table.footers.first?.id { Rectangle().fill(c.line2).frame(height: 1) } }
            }
        }
    }

    /// One cell of a lap row: tapping anywhere on the row selects (or clears) the lap on the chart.
    private func rowButton<Label: View>(_ row: LapTableRow, column: Int = -1, @ViewBuilder label: () -> Label) -> some View {
        let c = Theme.colors(accent)
        let isOn = store.selectedLap == row.id
        return Button {
            if let span = row.span { store.showOnChart(span) }
        } label: {
            label()
                .background(isOn ? c.surfaceActive : Color.clear)
                .overlay(alignment: .bottom) { Rectangle().fill(c.line1).frame(height: 0.5) }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(row.accessibilityText))
        .accessibilityAddTraits(isOn ? .isSelected : [])
        .accessibilityHint("Shows it on the chart")
        .accessibilityIdentifier(column < 0 ? "lap-row-\(row.id)" : "lap-row-\(row.id)-\(column)")
    }
}

// MARK: - Gear

/// The activity's gear in the hero ("Pegasus 41 +1"), opening the picker.
@MainActor
struct GearHeaderItem: View {
    let gear: GearPickerModel
    let action: () -> Void
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        Button(action: action) {
            HStack(spacing: Theme.Space.xxs) {
                Image(systemName: gear.symbol)
                    .font(.footnote)
                    .foregroundStyle(c.fg3)
                Text(gear.label)
                    .font(Theme.Typography.bodySmall)
                    .foregroundStyle(gear.hasGear ? c.fg2 : c.fg3)
                    .lineLimit(1)
                if gear.isDue {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.caption2)
                        .foregroundStyle(DataColor.warn)
                }
                Image(systemName: "chevron.down")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(c.fg4)
            }
            .frame(minHeight: 32)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(gear.accessibilityText))
        .accessibilityHint("Change the gear used")
        .accessibilityIdentifier("activity-gear")
    }
}

/// Tick gear on or off for this activity.
@MainActor
struct GearPickerSheet: View {
    let store: ActivityStore
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let c = Theme.colors(accent)
        NavigationStack {
            List {
                if let gear = store.gearModel, !gear.options.isEmpty {
                    ForEach(gear.options) { g in
                        Button {
                            guard let client = model.client else { return }
                            Task { await store.toggleGear(g.id, client: client, model: model) }
                        } label: {
                            HStack(spacing: Theme.Space.s) {
                                Image(systemName: "checkmark")
                                    .font(.body.weight(.semibold))
                                    .foregroundStyle(c.accentColor)
                                    .opacity(g.isOn ? 1 : 0)
                                Image(systemName: GearPickerModel.symbol(g.kind))
                                    .foregroundStyle(c.fg3)
                                    .frame(width: 24)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(g.name).font(Theme.Typography.body).foregroundStyle(c.fg1)
                                    if let note = g.note {
                                        Label(note, systemImage: g.isDue ? "exclamationmark.triangle.fill" : "archivebox")
                                            .font(Theme.Typography.caption)
                                            .foregroundStyle(c.fg2)
                                    }
                                }
                                Spacer()
                                Text(g.distanceText)
                                    .font(Theme.Typography.caption.monospacedDigit())
                                    .foregroundStyle(c.fg3)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(Text(g.accessibilityText))
                        .accessibilityAddTraits(g.isOn ? .isSelected : [])
                    }
                } else {
                    Text("No gear yet. Add shoes or a bike on the web to track their mileage.")
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg3)
                }
            }
            .navigationTitle("Gear")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
