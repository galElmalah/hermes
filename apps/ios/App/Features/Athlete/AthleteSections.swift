import SwiftUI
import Charts
import CadenceKit

// Athlete sections shared by All and the sport views: gear in use, thresholds, records, weekly
// volume and recent sessions.

// MARK: - Goals

/// The athlete's overall goals (Settings.goals, Markdown): what they train for and in what order —
/// context for the coach. Saves as you type; clearing the text removes them.
@MainActor
struct AthleteGoalsSection: View {
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var draft = ""
    /// the text last loaded or saved (a draft that differs has unsaved edits)
    @State private var saved = ""
    @State private var state: SaveState = .idle

    enum SaveState: Equatable { case idle, saving, saved, failed }

    static let maxLength = 4000

    var body: some View {
        let c = Theme.colors(accent)
        let server = model.settings?.goals ?? ""
        AthleteSection("Goals", note: "What you're training for and in what order. Your coach plans from this.", id: "athlete-goals") {
            VStack(alignment: .leading, spacing: Theme.Space.xs) {
                MarkdownNoteField(prompt: "e.g. Lose ~5 kg by spring while keeping easy running, then build for an autumn marathon\u{2026}",
                                  text: $draft, lineLimit: 4...20, accessibilityLabel: "Goals")
                if draft.count > Self.maxLength {
                    Text("\(draft.count - Self.maxLength) characters over the \(Self.maxLength) limit")
                        .font(Theme.Typography.caption)
                        .foregroundStyle(DataColor.serious)
                } else if let text = stateText {
                    HStack(spacing: Theme.Space.s) {
                        Text(text)
                            .font(Theme.Typography.caption)
                            .foregroundStyle(state == .failed ? DataColor.serious : c.fg3)
                        if state == .failed {
                            Button("Retry") { save(draft) }
                                .font(Theme.Typography.caption)
                                .buttonStyle(.borderless)
                        }
                    }
                    .contentTransition(.opacity)
                    .animation(Theme.Motion.fast, value: state)
                }
            }
            .foregroundStyle(c.fg1)
        }
        .onAppear { draft = server; saved = server }
        .onChange(of: server) { _, now in
            // adopt a change from elsewhere (another device / the coach) unless there are unsaved edits
            if draft == saved, state != .saving, now != draft.trimmingCharacters(in: .whitespacesAndNewlines) { draft = now; saved = now }
        }
        .task(id: draft) {
            guard draft != saved, draft.count <= Self.maxLength else { return }
            try? await Task.sleep(for: .milliseconds(900))
            if Task.isCancelled { return }
            save(draft)
        }
        .onDisappear {
            if draft != saved, state != .saving, draft.count <= Self.maxLength { save(draft) }
        }
    }

    private var stateText: String? {
        switch state {
        case .idle: return nil
        case .saving: return "Saving\u{2026}"
        case .saved: return "Saved"
        case .failed: return "Not saved \u{2014} your text is kept"
        }
    }

    /// `saved` moves only once the server has the text: a failed save keeps the draft (and the
    /// unsaved state), so the rollback of the optimistic settings can't overwrite what was typed.
    private func save(_ text: String) {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        state = .saving
        model.updateSettings(SettingsPatch(goals: value), doing: "save your goals", onResult: { ok in
            if ok { saved = text; state = .saved } else { state = .failed }
        }) { $0.goals = value.isEmpty ? nil : value }
    }
}

// MARK: - Gear in use

@MainActor
struct GearInUseSection: View {
    let sport: Sport?
    let store: AthleteStore
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        let list = store.gear.value ?? []
        let vm = GearInUseModel(gear: list, sport: sport, today: model.today, units: model.units)
        AthleteSection(sport == nil ? "Gear in use" : "Gear", note: vm.isEmpty ? nil : GearInUseModel.description,
                       actionTitle: "Manage", action: { model.push(.gear) }, id: "athlete-gear") {
            if store.gear.value == nil && store.gear.isFirstLoad {
                LoadingBlock()
            } else if vm.isEmpty {
                VStack(alignment: .leading, spacing: Theme.Space.s) {
                    Text(GearInUseModel.emptyText)
                        .font(Theme.Typography.body)
                        .foregroundStyle(c.fg2)
                        .fixedSize(horizontal: false, vertical: true)
                    Button("Add gear") { model.push(.gear) }
                        .buttonStyle(.bordered)
                        .tint(c.fg2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(Theme.Space.m)
                .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
            } else {
                VStack(spacing: 0) {
                    ForEach(vm.slots) { slot in
                        slotMenu(slot, list: list, c: c)
                        Divider().overlay(c.line1)
                    }
                    ForEach(vm.other) { row in
                        GearUseRowView(row: row).padding(.vertical, Theme.Space.s)
                        if row.id != vm.other.last?.id { Divider().overlay(c.line1) }
                    }
                }
            }
        }
    }

    private func slotMenu(_ slot: GearSlot, list: [GearSummary], c: ThemeColors) -> some View {
        Menu {
            Section(slot.label) {
                ForEach(slot.options) { opt in
                    Button {
                        guard let item = list.first(where: { $0.id == opt.id }), let client = model.client else { return }
                        Task { await store.switchGear(item, to: slot.sport, client: client, model: model) }
                    } label: {
                        if opt.id == slot.current?.id {
                            Label("\(opt.name) · \(opt.distance)", systemImage: "checkmark")
                        } else if opt.wear == .due {
                            Label("\(opt.name) · \(opt.distance)", systemImage: "exclamationmark.triangle")
                        } else {
                            Text("\(opt.name) · \(opt.distance)")
                        }
                    }
                }
            }
        } label: {
            HStack(spacing: Theme.Space.xs) {
                if let cur = slot.current {
                    GearUseRowView(row: cur)
                } else {
                    Text("\(slot.label): none set \u{2014} choose")
                        .font(Theme.Typography.body)
                        .foregroundStyle(c.fg3)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                }
                Image(systemName: "chevron.up.chevron.down")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(c.fg3)
            }
            .padding(.vertical, Theme.Space.s)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(slot.accessibilityLabel)
        .accessibilityIdentifier("gear-slot-\(slot.sport.rawValue)")
    }
}

/// Glyph, name, distance, a thin bar toward retire-at and one caption line.
@MainActor
struct GearUseRowView: View {
    let row: GearUseRow
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        HStack(spacing: Theme.Space.s) {
            Image(systemName: row.kind.symbolName)
                .font(.body)
                .foregroundStyle(c.fg2)
                .frame(width: 40, height: 40)
                .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline) {
                    Text(row.name)
                        .font(Theme.Typography.body.weight(.medium))
                        .foregroundStyle(c.fg1)
                        .lineLimit(1)
                    Spacer(minLength: Theme.Space.xs)
                    Text(row.distance)
                        .font(Theme.Typography.numeric)
                        .foregroundStyle(c.fg2)
                }
                if let f = row.fraction {
                    ThinProgressBar(fraction: f, tint: row.wear == .due ? DataColor.warn : (row.wear == .soon ? c.fg2 : c.fg3))
                }
                HStack(spacing: 4) {
                    if row.wear == .due {
                        Image(systemName: AnalysisTone.warn.symbol)
                            .font(.caption2)
                            .foregroundStyle(DataColor.warn)
                            .accessibilityHidden(true)
                    }
                    Text(row.caption)
                        .font(Theme.Typography.caption)
                        .foregroundStyle(c.fg3)
                        .lineLimit(2)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Thresholds

@MainActor
struct ThresholdsSection: View {
    let sport: Sport?
    let thresholds: Remote<CurrentThresholds>
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let vm = ThresholdsModel(thresholds: thresholds.value, sport: sport, units: model.units)
        AthleteSection("Thresholds", note: vm.description, id: "athlete-thresholds") {
            if thresholds.value == nil && thresholds.isFirstLoad {
                LoadingBlock()
            } else if vm.tiles.isEmpty {
                Text("No thresholds set yet.")
                    .font(Theme.Typography.body)
                    .foregroundStyle(Theme.colors(accent).fg3)
            } else {
                TileGrid(tiles: vm.tiles, columns: 2)
            }
        }
    }
}

// MARK: - Records

@MainActor
struct RecordsSection: View {
    let sport: Sport
    let records: RecordsModel
    var bestTitle = "All-time"
    var otherTitle = "90 days"
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        AthleteSection("Records", note: records.description, id: "athlete-records") {
            RecordsTable(records: records, bestTitle: bestTitle, otherTitle: otherTitle)
        }
    }
}

/// Distance / duration · best (with pace and date, linked to its activity) · the comparison column.
@MainActor
struct RecordsTable: View {
    let records: RecordsModel
    var bestTitle = "All-time"
    var otherTitle = "90 days"
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        VStack(spacing: 0) {
                HStack {
                    Text(records.firstColumn).frame(width: 72, alignment: .leading)
                    Spacer()
                    Text(bestTitle)
                    Text(otherTitle).frame(width: 76, alignment: .trailing)
                }
                .font(Theme.Typography.caption)
                .foregroundStyle(c.fg3)
                .padding(.bottom, Theme.Space.xxs)
                .accessibilityHidden(true)
                ForEach(records.rows) { row in
                    Divider().overlay(c.line1)
                    recordRow(row, c)
                }
        }
    }

    @ViewBuilder
    private func recordRow(_ row: RecordRow, _ c: ThemeColors) -> some View {
        let content = HStack(spacing: Theme.Space.s) {
            Text(row.label)
                .font(Theme.Typography.body)
                .foregroundStyle(c.fg2)
                .frame(width: 72, alignment: .leading)
            Spacer(minLength: 0)
            VStack(alignment: .trailing, spacing: 2) {
                Text(row.best)
                    .font(Theme.Typography.statSmall)
                    .foregroundStyle(c.fg1)
                if !row.detail.isEmpty {
                    Text(row.detail)
                        .font(Theme.Typography.caption.monospacedDigit())
                        .foregroundStyle(c.fg3)
                }
            }
            Text(row.other)
                .font(Theme.Typography.numeric)
                .foregroundStyle(c.fg2)
                .frame(width: 76, alignment: .trailing)
        }
        .frame(minHeight: 52)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(row.label): \(row.best), \(row.detail). \(otherTitle) \(row.other)")
        if let id = row.activityId {
            NavigationLink(value: Route.activity(id: id)) { content }
                .buttonStyle(.plain)
        } else {
            content
        }
    }
}

// MARK: - Weekly volume

@MainActor
struct SportVolumeSection: View {
    let model: AthleteSportModel
    @State private var selected: String? = nil
    @Environment(AppModel.self) private var app
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        AthleteSection("Weekly volume", note: model.volumeCaption, id: "athlete-volume") {
            VStack(alignment: .leading, spacing: Theme.Space.s) {
                if let week = selected, let bar = model.bar(week) {
                    NavigationLink(value: Route.week(bar.isoWeek)) {
                        HStack(spacing: 2) {
                            Text(bar.isCurrent ? "Review this week" : "Review the week of \(bar.label)")
                            Image(systemName: "chevron.right").font(.caption2.weight(.semibold))
                        }
                        .font(Theme.Typography.bodySmall)
                    }
                    .frame(minHeight: 22)
                } else {
                    Text(" ").font(Theme.Typography.bodySmall).frame(minHeight: 22)
                }
                Chart {
                    ForEach(model.volume) { bar in
                        BarMark(x: .value("Week", bar.isoWeek), y: .value("Volume", bar.value), width: .ratio(0.7))
                            .foregroundStyle(DataColor.sport(model.sport))
                            .opacity(selected == nil || selected == bar.isoWeek ? 1 : 0.4)
                            .cornerRadius(2)
                            .accessibilityLabel(Text("Week of \(bar.label)"))
                            .accessibilityValue(Text(bar.valueText))
                    }
                }
                .chartYScale(domain: model.volumeDomain)
                .chartLegend(.hidden)
                .hermesCategoryAxes(labelled: model.labelledWeeks, label: { model.labelledWeeks.contains($0) ? model.bar($0)?.label ?? "" : "" },
                                     yTicks: model.volumeTicks, accent: accent)
                .chartScrub(selection: $selected, anchor: model.bar(selected)?.isoWeek, label: model.scrubLabel(week: selected), sticky: true)
                .frame(height: 180)
            }
            .foregroundStyle(c.fg1)
        }
    }
}

// MARK: - Recent sessions

@MainActor
struct RecentSessionsSection: View {
    let sport: Sport
    let page: ActivityPage?
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let items = Array((page?.items ?? []).prefix(6))
        if !items.isEmpty {
            AthleteSection("Recent sessions", id: "athlete-recent") {
                VStack(spacing: 0) {
                    ForEach(items) { a in
                        let line = SessionLine(activity: a, units: model.units)
                        NavigationLink(value: Route.activity(id: a.id)) {
                            SessionRow(line: line)
                        }
                        .buttonStyle(.plain)
                        .zoomSource(Route.activity(id: a.id))
                        if a.id != items.last?.id { Divider().overlay(Theme.colors(accent).line1) }
                    }
                }
            }
        }
    }
}
