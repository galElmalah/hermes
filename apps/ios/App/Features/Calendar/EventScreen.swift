import SwiftUI
import CadenceKit

/// A race / goal (`Route.event`), laid out like the workout page: priority and status, name, date
/// and start time, the countdown, distance + goal time + target pace, the free-text goal, the
/// training period it falls in, form projected for race day, the result against the goal once
/// raced (link the activity here), the description and notes in Markdown (notes save as you type).
/// Edit / status / delete live in the toolbar menu.
@MainActor
struct EventScreen: View {
    let id: String
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.openURL) private var openURL
    @State private var list = Remote<[Event]>()
    @State private var detail = Remote<EventDetail>()
    @State private var noteDraft = ""
    @State private var noteLoadedFor: String? = nil
    @State private var noteState: NoteSave = .idle
    @State private var confirmDelete = false

    enum NoteSave: Equatable { case idle, saving, saved, failed }

    /// The freshest copy: the detail's event once it has arrived, else the cached list's.
    private var event: Event? { detail.value?.event ?? list.value?.first(where: { $0.id == id }) }

    var body: some View {
        let c = Theme.colors(accent)
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Space.xl) {
                if let e = event {
                    content(EventScreenModel.build(event: e, detail: detail.value, today: model.today, units: model.units), e, c)
                } else if detail.failedEmpty && (list.value != nil || list.failedEmpty) {
                    if detail.error?.isOffline == true {
                        FailedBlock(error: detail.error) { Task { await load() } }
                    } else {
                        EmptyState(symbol: "flag", title: "This race doesn\u{2019}t exist any more", message: "It may have been deleted.")
                    }
                } else {
                    LoadingBlock()
                }
            }
            .padding(.horizontal, Theme.Space.gutter)
            .padding(.bottom, Theme.Space.xxl)
            .frame(maxWidth: 700)
            .frame(maxWidth: .infinity)
        }
        .screenBackground()
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await load() }
        .navigationTitle(event?.priority == .unknown ? "Event" : "Race")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { actionsMenu }
        }
        .confirmationDialog("Delete this race?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { delete() }
        } message: {
            Text("Workouts linked to it are kept.")
        }
        .task(id: model.dataVersion) { await load() }
        .task(id: noteDraft) { await saveNote() }
    }

    // MARK: Content

    @ViewBuilder
    private func content(_ m: EventScreenModel, _ e: Event, _ c: ThemeColors) -> some View {
        header(m, c)
        countdown(m, c)

        if !m.stats.isEmpty || m.goalText != nil {
            VStack(alignment: .leading, spacing: Theme.Space.s) {
                if !m.stats.isEmpty {
                    let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Space.m))
                        : AnyLayout(HStackLayout(alignment: .top, spacing: Theme.Space.l))
                    layout {
                        ForEach(m.stats) { s in LabelledStat(label: s.label, value: s.value, unit: s.unit, size: .medium) }
                    }
                }
                if let goal = m.goalText {
                    HStack(alignment: .firstTextBaseline, spacing: Theme.Space.xs) {
                        Image(systemName: "target").font(.caption.weight(.semibold)).foregroundStyle(c.fg3)
                        Text(goal)
                            .font(Theme.Typography.body)
                            .foregroundStyle(c.fg1)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel("Goal: \(goal)")
                }
            }
        }

        controls(m, e, c)

        if let title = m.phaseTitle {
            periodCard(title: title, detail: m.phaseDetail, type: m.phaseType, c)
        }

        if m.isPast || m.result != nil || !m.resultStats.isEmpty {
            resultSection(m, e, c)
        }

        if !m.eventDay.isEmpty || !m.fitnessNow.isEmpty {
            CollapsibleSection(.eventForm, title: m.isPast ? "Form on race day" : "Readiness",
                               summary: m.eventDay.first.map { "Form \($0.value)" }) {
                readiness(m, c)
            }
        }

        CollapsibleSection(.eventAbout, title: "About the race", summary: SectionSummary.firstLine(m.description) ?? "Nothing yet") {
            if let d = m.description {
                MarkdownView(text: d, color: c.fg2)
            } else {
                Button { model.push(.editEvent(id: id)) } label: {
                    Label("Add the course, start waves, logistics\u{2026}", systemImage: "square.and.pencil")
                        .font(Theme.Typography.bodySmall)
                }
                .foregroundStyle(c.fg2)
            }
        }

        CollapsibleSection(.eventNotes, title: m.isPast ? "Race report" : "Plan & notes", summary: SectionSummary.firstLine(noteDraft) ?? "None yet") {
            MarkdownNoteField(prompt: m.isPast ? "How it went, splits, what to change\u{2026}" : "Pacing plan, fuelling, kit list\u{2026}",
                              text: $noteDraft, accessibilityLabel: m.isPast ? "Race report" : "Plan and notes")
            Text(noteStatusText)
                .font(Theme.Typography.caption)
                .foregroundStyle(c.fg3)
                .animation(Theme.Motion.fast, value: noteState)
        }
    }

    private func header(_ m: EventScreenModel, _ c: ThemeColors) -> some View {
        VStack(alignment: .leading, spacing: Theme.Space.xs) {
            HStack(spacing: Theme.Space.xs) {
                Image(systemName: m.priority == .a ? "flag.fill" : "flag")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(m.priority == .a ? c.accentInk : c.fg2)
                Text(([m.priorityText] + [m.sportText].compactMap { $0 }).joined(separator: Format.dot))
                    .font(Theme.Typography.label)
                    .foregroundStyle(c.fg3)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
            }
            Text(m.name)
                .font(Theme.Typography.title1)
                .foregroundStyle(m.status == .dns ? c.fg3 : c.fg1)
                .lineLimit(4)
                .minimumScaleFactor(0.8)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            // the countdown right below says how far away it is
            Text(m.dateLine)
                .font(Theme.Typography.body)
                .foregroundStyle(c.fg2)
                .fixedSize(horizontal: false, vertical: true)
            if let loc = m.location {
                Label(loc, systemImage: "mappin.and.ellipse")
                    .font(Theme.Typography.bodySmall)
                    .foregroundStyle(c.fg2)
            }
            if detail.isOffline || list.isOffline { OfflineNotice(storedAt: detail.storedAt ?? list.storedAt) }
        }
    }

    private func countdown(_ m: EventScreenModel, _ c: ThemeColors) -> some View {
        VStack(alignment: .leading, spacing: Theme.Space.xxs) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Space.xs) {
                Text(m.countdownValue)
                    .font(m.isPast ? Theme.Typography.statLarge : Theme.Typography.statDisplay)
                    .foregroundStyle(m.isPast ? c.fg2 : c.fg1)
                    .contentTransition(.numericText(value: Double(m.daysTo)))
                Text(m.countdownUnit)
                    .font(Theme.Typography.title3)
                    .foregroundStyle(c.fg3)
            }
            if let w = m.weeksText {
                Text(w)
                    .font(Theme.Typography.bodySmall)
                    .foregroundStyle(c.fg3)
            }
        }
        .accessibilityElement(children: .combine)
    }

    /// Status (with a quick menu) and the race website.
    private func controls(_ m: EventScreenModel, _ e: Event, _ c: ThemeColors) -> some View {
        HStack(spacing: Theme.Space.s) {
            Menu {
                Picker("Status", selection: Binding(get: { m.status }, set: { setStatus($0, e) })) {
                    ForEach(EventStatus.knownCases, id: \.self) { s in Text(s.label).tag(s) }
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: statusSymbol(m.status))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(m.status == .completed ? c.accentInk : c.fg2)
                    Text(m.status.label)
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg1)
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.caption2)
                        .foregroundStyle(c.fg3)
                }
                .padding(.horizontal, Theme.Space.s)
                .padding(.vertical, Theme.Space.xs)
                .background(c.surface2, in: Capsule())
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .accessibilityLabel("Status, \(m.status.label)")

            if let url = m.url {
                Button { openURL(url) } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "safari").font(.caption.weight(.semibold))
                        Text(url.host ?? "Website").font(Theme.Typography.bodySmall).lineLimit(1)
                    }
                    .foregroundStyle(c.fg1)
                    .padding(.horizontal, Theme.Space.s)
                    .padding(.vertical, Theme.Space.xs)
                    .background(c.surface2, in: Capsule())
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Open the race website")
            }
            Spacer(minLength: 0)
        }
    }

    private func statusSymbol(_ s: EventStatus) -> String {
        switch s {
        case .completed: return "checkmark.circle.fill"
        case .dnf: return "xmark.circle"
        case .dns: return "minus.circle"
        case .planned, .unknown: return "calendar"
        }
    }

    private func periodCard(title: String, detail: String?, type: PhaseType?, _ c: ThemeColors) -> some View {
        HStack(spacing: Theme.Space.s) {
            Capsule()
                .fill(type.map { PhaseColor.of($0) } ?? c.fg3)
                .frame(width: 6, height: 34)
            VStack(alignment: .leading, spacing: 2) {
                Text("Training period").font(Theme.Typography.caption).foregroundStyle(c.fg3)
                Text(title).font(Theme.Typography.body.weight(.semibold)).foregroundStyle(c.fg1)
                if let detail { Text(detail).font(Theme.Typography.bodySmall).foregroundStyle(c.fg2) }
            }
            Spacer(minLength: 0)
        }
        .hermesCard(padding: Theme.Space.m)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private func resultSection(_ m: EventScreenModel, _ e: Event, _ c: ThemeColors) -> some View {
        ScreenSection("Result") {
            if !m.resultStats.isEmpty {
                let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Space.m))
                    : AnyLayout(HStackLayout(alignment: .top, spacing: Theme.Space.l))
                layout {
                    ForEach(m.resultStats) { s in
                        LabelledStat(label: s.label, value: s.value, unit: s.unit, size: .medium)
                    }
                }
            }
            if let r = m.result {
                NavigationLink(value: Route.activity(id: r.id)) {
                    activityRow(r, trailing: "chevron.right", linked: true, c)
                }
                .buttonStyle(.plain)
                .zoomSource(.activity(id: r.id))
                .contextMenu {
                    Button(role: .destructive) { link(nil, e) } label: { Label("Unlink result", systemImage: "link.badge.plus") }
                }
            }
            if !m.candidates.isEmpty {
                Text(m.result == nil ? "Which activity was the race?" : "Other activities that day")
                    .font(Theme.Typography.caption)
                    .foregroundStyle(c.fg3)
                    .padding(.top, Theme.Space.xxs)
                ForEach(m.candidates) { a in
                    Button { link(a.id, e) } label: { activityRow(a, trailing: "link", linked: false, c) }
                        .buttonStyle(.plain)
                        .accessibilityHint("Links it as the race result")
                }
            } else if m.result == nil && detail.value != nil {
                Text("No activity on race day yet. Sync or log it, then link it here.")
                    .font(Theme.Typography.bodySmall)
                    .foregroundStyle(c.fg3)
            }
        }
    }

    private func activityRow(_ a: EventActivityLine, trailing: String, linked: Bool, _ c: ThemeColors) -> some View {
        HStack(spacing: Theme.Space.s) {
            SportMark(sport: a.sport, size: 22)
            VStack(alignment: .leading, spacing: 2) {
                Text(a.title).font(Theme.Typography.body.weight(linked ? .semibold : .regular)).foregroundStyle(c.fg1).lineLimit(2)
                Text(a.detail).font(Theme.Typography.numeric).foregroundStyle(c.fg3).lineLimit(1).minimumScaleFactor(0.85)
            }
            Spacer(minLength: 0)
            Image(systemName: trailing).font(.caption.weight(.semibold)).foregroundStyle(c.fg3)
        }
        .padding(Theme.Space.s)
        .background(linked ? DataColor.sportTint(a.sport) : c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
        .contentShape(Rectangle())
    }

    @ViewBuilder
    private func readiness(_ m: EventScreenModel, _ c: ThemeColors) -> some View {
        if let title = m.eventDayTitle, !m.eventDay.isEmpty {
            Text(title).font(Theme.Typography.caption).foregroundStyle(c.fg3)
            HStack(alignment: .top, spacing: Theme.Space.l) {
                ForEach(m.eventDay) { s in LabelledStat(label: s.label, value: s.value, size: .medium) }
            }
            if let zone = m.eventDayZone {
                Text(zone).font(Theme.Typography.bodySmall).foregroundStyle(c.fg2).fixedSize(horizontal: false, vertical: true)
            }
        } else if !m.isPast {
            Text("The projection starts 8 weeks out \u{2014} keep planning and it appears as race day nears.")
                .font(Theme.Typography.bodySmall)
                .foregroundStyle(c.fg3)
        }
        if !m.fitnessNow.isEmpty {
            Text("Today").font(Theme.Typography.caption).foregroundStyle(c.fg3).padding(.top, Theme.Space.xs)
            HStack(alignment: .top, spacing: Theme.Space.l) {
                ForEach(m.fitnessNow) { s in LabelledStat(label: s.label, value: s.value, size: .small) }
            }
        }
    }

    private var actionsMenu: some View {
        Menu {
            if let e = event {
                Button { model.push(.editEvent(id: e.id)) } label: { Label("Edit", systemImage: "pencil") }
                Button { model.push(.day(e.date)) } label: { Label("Open the day", systemImage: "calendar") }
                if let u = EventScreenModel.build(event: e, detail: nil, today: model.today, units: model.units).url {
                    Button { openURL(u) } label: { Label("Race website", systemImage: "safari") }
                }
                Divider()
                Button(role: .destructive) { confirmDelete = true } label: { Label("Delete", systemImage: "trash") }
            }
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .accessibilityLabel("Race actions")
    }

    private var noteStatusText: String {
        switch noteState {
        case .idle: return "Saves as you type"
        case .saving: return "Saving\u{2026}"
        case .saved: return "Saved"
        case .failed: return "Not saved \u{2014} will retry when you edit"
        }
    }

    // MARK: Actions

    private func load() async {
        guard let client = model.client else { return }
        let id = self.id
        if detail.value == nil {
            await list.load(cached: { client.cached(Endpoints.events()) }, fetch: { try await client.events() })
        }
        await detail.load(cached: { client.cached(Endpoints.eventDetail(id: id)) }, fetch: { try await client.eventDetail(id: id) })
        if let e = event, noteLoadedFor != e.id || noteDraft == (e.note ?? "") {
            noteLoadedFor = e.id
            noteDraft = e.note ?? ""
        }
    }

    /// Sends a patch, shows the result at once, reloads the detail (period / result vs goal).
    private func send(_ patch: EventPatch, doing action: String) {
        guard let client = model.client else { return }
        Task {
            do {
                let fresh = try await client.patchEvent(id: id, patch)
                detail.update { var d = $0; d.event = fresh; return d }
                await model.didWrite()
            } catch {
                model.showError(error, doing: action)
            }
        }
    }

    private func setStatus(_ s: EventStatus, _ e: Event) {
        guard s != e.effectiveStatus else { return }
        var p = EventPatch()
        p.status = s == .planned ? .null : .value(s)
        withAnimation(Theme.Motion.snappy) { detail.update { var d = $0; d.event.status = s == .planned ? nil : s; return d } }
        send(p, doing: "change the status")
    }

    private func link(_ activityId: String?, _ e: Event) {
        var p = EventPatch()
        p.resultActivityId = Nullable(activityId)
        if activityId != nil && e.effectiveStatus == .planned { p.status = .value(.completed) }
        send(p, doing: activityId == nil ? "unlink the result" : "link the result")
    }

    private func delete() {
        guard let client = model.client, let e = event else { return }
        Task {
            do {
                let gone = try await client.deleteEvent(id: e.id)
                dismiss()
                model.showToast("Deleted \(gone.name)") { [model] in
                    guard let client = model.client else { return }
                    do {
                        _ = try await client.createEvent(EventInput(
                            date: gone.date, name: gone.name, priority: gone.priority, sport: gone.sport, distanceM: gone.distanceM,
                            goal: gone.goal, goalTimeSec: gone.goalTimeSec, location: gone.location, startTime: gone.startTime,
                            description: gone.description, note: gone.note, url: gone.url, status: gone.status))
                        await model.didWrite()
                    } catch {
                        model.showError(error, doing: "restore \(gone.name)")
                    }
                }
                await model.didWrite()
            } catch {
                model.showError(error, doing: "delete \(e.name)")
            }
        }
    }

    private func saveNote() async {
        guard let client = model.client, let e = event, noteLoadedFor == e.id else { return }
        let text = noteDraft
        guard text != (e.note ?? "") else { return }
        try? await Task.sleep(for: .milliseconds(900))
        guard !Task.isCancelled else { return }
        noteState = .saving
        do {
            var p = EventPatch()
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            p.note = trimmed.isEmpty ? .null : .value(text)
            let fresh = try await client.patchEvent(id: e.id, p)
            detail.update { var d = $0; d.event.note = fresh.note; return d }
            list.update { $0.map { $0.id == fresh.id ? fresh : $0 } }
            noteState = .saved
            await model.didWriteQuietly()
        } catch {
            noteState = .failed
        }
    }
}

/// A race / goal in a calendar list, styled like a session row: flag, name, one detail line
/// ("B race · 21.1 km · goal 1:30:00 · in 21 days"). Tapping opens the event page.
@MainActor
struct EventListRow: View {
    let event: Event
    let today: LocalDate
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        let isA = event.priority == .a
        HStack(alignment: .center, spacing: Theme.Space.s) {
            Image(systemName: isA ? "flag.fill" : "flag")
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(isA ? c.accentInk : c.fg2)
                .frame(width: 22)
            VStack(alignment: .leading, spacing: 2) {
                Text(event.name)
                    .font(Theme.Typography.body.weight(.semibold))
                    .foregroundStyle(event.effectiveStatus == .dns ? c.fg3 : c.fg1)
                    .lineLimit(2)
                Text(detail)
                    .font(Theme.Typography.numeric)
                    .foregroundStyle(c.fg3)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(c.fg4)
        }
        .padding(.vertical, Theme.Space.xs)
        .padding(.horizontal, Theme.Space.s)
        .background(
            RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous)
                .fill(c.surface1)
        )
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(event.priority.label), \(event.name), \(detail)")
        .accessibilityHint("Opens the race")
    }

    private var detail: String {
        var parts = [event.priority.label]
        if let t = event.startTime { parts.append(Format.clock(t)) }
        if let d = event.distanceM, d > 0 { parts.append(Format.distance(d, sport: event.sport ?? .run, units: model.units)) }
        if let g = event.goalTimeSec, g > 0 { parts.append("goal " + Format.duration(g, style: .hms)) }
        // the countdown is in the day header right above (selected day on the calendar)
        if event.effectiveStatus != .planned { parts.append(event.effectiveStatus.shortLabel) }
        return parts.joined(separator: Format.dot)
    }
}


