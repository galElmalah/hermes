import SwiftUI
import CadenceKit

/// Settings → Gear (web settings/gear.tsx): shoes, bikes and other kit with their distance. Active
/// items (due ones first), then retired. Tapping a row opens its editor; Add opens an empty one.
/// Retire and delete happen at once, with Undo.
@MainActor
struct GearScreen: View {
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var gear = Remote<[GearSummary]>()
    @State private var editing: GearEditorTarget? = nil

    var body: some View {
        let c = Theme.colors(accent)
        let items = gear.value ?? []
        let vm = GearListModel(items, today: model.today, units: model.units)
        List {
            Section {
                Text(GearListModel.description)
                    .font(Theme.Typography.bodySmall)
                    .foregroundStyle(c.fg3)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 0, leading: Theme.Space.gutter, bottom: 0, trailing: Theme.Space.gutter))
                if gear.isOffline { OfflineNotice(storedAt: gear.storedAt).listRowBackground(Color.clear) }
            }
            if gear.value == nil && gear.isFirstLoad {
                Section { LoadingBlock() }.listRowBackground(Color.clear)
            } else if gear.failedEmpty {
                Section { FailedBlock(error: gear.error) { Task { await load() } } }.listRowBackground(Color.clear)
            } else if vm.active.isEmpty {
                Section {
                    EmptyState(symbol: "shoe", title: "No gear yet",
                               message: "Track how far your shoes have gone and when they are due, and how much your bike has done.",
                               actionTitle: "Add shoes or a bike") { editing = .new }
                }
                .listRowBackground(Color.clear)
            } else {
                Section("In use") {
                    ForEach(vm.active) { row in rowButton(row, items: items) }
                }
                .listRowBackground(c.surface1)
            }
            if !vm.retired.isEmpty {
                Section("Retired") {
                    ForEach(vm.retired) { row in rowButton(row, items: items) }
                }
                .listRowBackground(c.surface1)
            }
        }
        .listStyle(.insetGrouped)
        .screenBackground()
        .navigationTitle("Gear")
        .navigationBarTitleDisplayMode(.large)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { editing = .new } label: { Image(systemName: "plus") }
                    .accessibilityLabel("Add gear")
                    .accessibilityIdentifier("gear-add")
            }
        }
        .sheet(item: $editing) { target in
            NavigationStack {
                GearEditor(target: target, reload: { await reload() })
            }
            .presentationDetents([.large])
            .hermesAccent(accent)
        }
        .refreshable { await load() }
        .task(id: model.dataVersion) { await load() }
    }

    private func rowButton(_ row: GearRowModel, items: [GearSummary]) -> some View {
        Button {
            if let g = items.first(where: { $0.id == row.id }) { editing = .edit(g) }
        } label: {
            GearListRow(row: row)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("gear-row-\(row.id)")
        .accessibilityHint("Opens the editor")
    }

    private func load() async {
        guard let client = model.client else { return }
        await gear.load(cached: { client.cached(Endpoints.gear()) }, fetch: { try await client.gear() })
    }

    /// After a write: fresh list here, and every screen (Athlete) reloads.
    private func reload() async {
        await load()
        await model.didWrite()
    }
}

enum GearEditorTarget: Identifiable {
    case new
    case edit(GearSummary)

    var id: String {
        switch self {
        case .new: return "new"
        case .edit(let g): return g.id
        }
    }
}

/// One item: glyph, name and distance, the subtitle, a bar toward retire-at and the context line.
@MainActor
private struct GearListRow: View {
    let row: GearRowModel
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        HStack(alignment: .top, spacing: Theme.Space.s) {
            Image(systemName: row.kind.symbolName)
                .font(.callout)
                .foregroundStyle(row.retired ? c.fg4 : c.fg2)
                .frame(width: 32, height: 32)
                .background(c.surface2, in: RoundedRectangle(cornerRadius: Theme.Radius.small, style: .continuous))
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: Theme.Space.xs) {
                    Text(row.name)
                        .font(Theme.Typography.body.weight(.medium))
                        .foregroundStyle(row.retired ? c.fg2 : c.fg1)
                        .lineLimit(1)
                    Spacer(minLength: Theme.Space.xs)
                    HStack(alignment: .firstTextBaseline, spacing: 2) {
                        Text(row.distance.value).font(Theme.Typography.statSmall).foregroundStyle(c.fg1)
                        Text(row.distance.unit).font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
                    }
                }
                HStack(alignment: .firstTextBaseline) {
                    Text(row.subtitle).lineLimit(1)
                    Spacer(minLength: Theme.Space.xs)
                    if let limit = row.limitText { Text(limit) }
                }
                .font(Theme.Typography.bodySmall)
                .foregroundStyle(c.fg3)
                if let f = row.fraction {
                    ThinProgressBar(fraction: f, tint: row.wear == .due ? DataColor.warn : nil)
                        .padding(.vertical, 2)
                }
                if row.wear == .due {
                    Label {
                        Text("Due for retirement").foregroundStyle(c.fg1)
                    } icon: {
                        Image(systemName: AnalysisTone.warn.symbol).foregroundStyle(DataColor.warn)
                    }
                    .font(Theme.Typography.bodySmall.weight(.medium))
                }
                Text(row.context)
                    .font(Theme.Typography.caption.monospacedDigit())
                    .foregroundStyle(c.fg3)
            }
        }
        .padding(.vertical, Theme.Space.xxs)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(row.accessibilityLabel)
        .accessibilityAddTraits(.isButton)
    }
}

// MARK: - Editor

@MainActor
private struct GearEditor: View {
    let target: GearEditorTarget
    let reload: @MainActor () async -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dismiss) private var dismiss
    @State private var draft: GearDraft
    @State private var error: String? = nil
    @State private var saving = false
    @State private var hasStartDate: Bool
    @State private var startDate: Date
    @FocusState private var nameFocused: Bool

    init(target: GearEditorTarget, reload: @escaping @MainActor () async -> Void) {
        self.target = target
        self.reload = reload
        let units = UnitSystem.metric // replaced in onAppear with the athlete's units
        switch target {
        case .new: _draft = State(initialValue: GearDraft(units: units))
        case .edit(let g): _draft = State(initialValue: GearDraft(g, units: units))
        }
        let start: LocalDate? = { if case .edit(let g) = target { return g.startDate } else { return nil } }()
        _hasStartDate = State(initialValue: start != nil)
        _startDate = State(initialValue: start.flatMap { Day($0)?.startDate() } ?? Date())
    }

    private var gear: GearSummary? { if case .edit(let g) = target { return g } else { return nil } }

    var body: some View {
        let c = Theme.colors(accent)
        let unit = GearText.distanceUnit(model.units).unit
        Form {
            Section {
                Picker("Kind", selection: Binding(get: { draft.kind }, set: { draft.setKind($0, units: model.units) })) {
                    ForEach(GearKind.pickerCases, id: \.self) { k in Text(k.label).tag(k) }
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            }
            Section {
                TextField(draft.namePlaceholder, text: $draft.name)
                    .focused($nameFocused)
                    .accessibilityIdentifier("gear-name")
                    .accessibilityLabel("Name")
                TextField("Brand (optional)", text: $draft.brand)
                TextField("Model (optional)", text: $draft.model)
            } header: {
                Text("Name")
            } footer: {
                if let error { Text(error).foregroundStyle(DataColor.critical) }
            }
            .listRowBackground(c.surface1)
            Section {
                FlowLayout(spacing: Theme.Space.xs, lineSpacing: Theme.Space.xs) {
                    ForEach(GearText.sportChoices, id: \.self) { s in sportChip(s, c) }
                }
                .padding(.vertical, Theme.Space.xxs)
            } header: {
                Text("Default for")
            } footer: {
                Text(draft.defaultsHint)
            }
            .listRowBackground(c.surface1)
            Section {
                Toggle("In use since", isOn: $hasStartDate)
                if hasStartDate {
                    DatePicker("Date", selection: $startDate, in: ...Date(), displayedComponents: .date)
                }
                LabeledContent("Distance before") {
                    numberField("0", value: $draft.startDistance, unit: unit)
                }
                LabeledContent("Retire at") {
                    numberField("No limit", value: $draft.retireAt, unit: unit)
                        .accessibilityIdentifier("gear-retire-at")
                }
            } footer: {
                if let hint = draft.retireHint(model.units) { Text(hint) }
            }
            .listRowBackground(c.surface1)
            Section("Notes") {
                TextField("Optional", text: $draft.notes, axis: .vertical)
                    .lineLimit(2...6)
            }
            .listRowBackground(c.surface1)
            if let g = gear {
                if !g.defaultSports.isEmpty {
                    Section {
                        Button {
                            Task { await backfill(g) }
                        } label: {
                            Label("Add to past activities", systemImage: "clock.arrow.circlepath")
                        }
                    } footer: {
                        Text("Earlier \(GearText.sportsLabel(g.defaultSports))\(g.startDate.map { " since \(Format.dateMedium($0, withYear: true))" } ?? "") without \(g.kind == .other ? "it" : (g.kind == .shoes ? "shoes" : "a bike")) can get it too.")
                    }
                    .listRowBackground(c.surface1)
                }
                Section {
                    Button {
                        Task { await setRetired(g, !g.retired) }
                    } label: {
                        Label(g.retired ? "Back in use" : "Retire", systemImage: g.retired ? "arrow.uturn.backward" : "archivebox")
                    }
                    .accessibilityIdentifier("gear-retire")
                    Button(role: .destructive) {
                        Task { await remove(g) }
                    } label: {
                        Label("Delete", systemImage: "trash")
                    }
                }
                .listRowBackground(c.surface1)
            }
        }
        .scrollContentBackground(.hidden)
        .background(c.canvas.ignoresSafeArea())
        .navigationTitle(gear?.name ?? "New gear")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("Cancel") { dismiss() }
            }
            ToolbarItem(placement: .confirmationAction) {
                Button(gear == nil ? "Add" : "Save") { Task { await save() } }
                    .fontWeight(.semibold)
                    .disabled(saving)
                    .accessibilityIdentifier("gear-save")
            }
        }
        .onAppear {
            // the draft starts in metric (init has no environment); rebuild it in the athlete's units
            if model.units != .metric {
                switch target {
                case .new: draft = GearDraft(units: model.units)
                case .edit(let g): draft = GearDraft(g, units: model.units)
                }
            }
            if gear == nil { nameFocused = true }
        }
    }

    private func sportChip(_ s: Sport, _ c: ThemeColors) -> some View {
        let on = draft.defaultSports.contains(s)
        return Button {
            draft.toggle(s)
        } label: {
            HStack(spacing: 4) {
                Image(systemName: s.symbolName).font(.caption)
                Text(s.label).font(Theme.Typography.bodySmall)
            }
            .foregroundStyle(on ? c.onAccent : c.fg2)
            .padding(.horizontal, Theme.Space.s)
            .frame(minHeight: 34)
            .background(on ? c.accentColor : c.surface2, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("gear-sport-\(s.rawValue)")
    }

    private func numberField(_ placeholder: String, value: Binding<Double?>, unit: String) -> some View {
        HStack(spacing: 4) {
            TextField(placeholder, value: value, format: .number)
                .keyboardType(.decimalPad)
                .multilineTextAlignment(.trailing)
                .frame(maxWidth: 120)
            Text(unit).foregroundStyle(Theme.colors(accent).fg3)
        }
    }

    // MARK: Writes

    private func save() async {
        if let e = draft.validationError {
            error = e
            return
        }
        error = nil
        guard let client = model.client else { return }
        draft.startDate = hasStartDate ? Day(startDate).string : nil
        saving = true
        defer { saving = false }
        do {
            if let g = gear {
                _ = try await client.patchGear(id: g.id, draft.patch(units: model.units))
                model.showToast("Saved \(draft.name.trimmingCharacters(in: .whitespaces))")
            } else {
                let g = try await client.createGear(draft.input(units: model.units))
                model.showToast("Added \(g.name)")
            }
            dismiss()
            await reload()
        } catch let e as APIError {
            error = e.isOffline ? "You\u{2019}re offline \u{2014} couldn\u{2019}t save." : e.message
        } catch {
            self.error = "Couldn\u{2019}t save."
        }
    }

    private func setRetired(_ g: GearSummary, _ retired: Bool) async {
        guard let client = model.client else { return }
        do {
            _ = try await client.patchGear(id: g.id, GearPatch(retired: retired))
            dismiss()
            await reload()
            if retired {
                let sports = g.defaultSports
                model.showToast("Retired \(g.name)") {
                    _ = try? await client.patchGear(id: g.id, GearPatch(defaultSports: sports, retired: false))
                    await reload()
                }
            } else {
                model.showToast("\(g.name) is back in use")
            }
        } catch {
            model.showError(error, doing: "update \(g.name)")
        }
    }

    private func remove(_ g: GearSummary) async {
        guard let client = model.client else { return }
        dismiss()
        do {
            let deleted = try await client.deleteGear(id: g.id)
            await reload()
            model.showToast("Deleted \(g.name)") {
                _ = try? await client.restoreGear(deleted)
                await reload()
            }
        } catch {
            model.showError(error, doing: "delete \(g.name)")
        }
    }

    private func backfill(_ g: GearSummary) async {
        guard let client = model.client else { return }
        do {
            let r = try await client.backfillGear(id: g.id)
            await reload()
            model.showToast(r.linked > 0 ? "Added \(g.name) to \(r.linked) earlier \(r.linked == 1 ? "activity" : "activities")"
                                         : "No earlier activities without gear to add it to")
        } catch {
            model.showError(error, doing: "update \(g.name)")
        }
    }
}
