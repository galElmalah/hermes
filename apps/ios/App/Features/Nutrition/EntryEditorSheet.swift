import SwiftUI
import CadenceKit

/// Entry editor (UX spec §4): who logged it and when, the agent's own words, amount + unit (or the
/// quick-add numbers), meal and date, the nutrition it adds. Edits autosave (600 ms) and mark agent
/// entries reviewed; changing meal or date moves it with Undo. In review mode (from the banner) the
/// main button reads "Looks right · Next" and walks through the unreviewed entries.
@MainActor
struct EntryEditorSheet: View {
    let queue: [FoodEntry]
    let findMatch: (FoodEntry) -> Void

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.hermesAccent) private var accent
    @State private var entry: FoodEntry
    @State private var review: Bool
    @State private var done: Set<String> = []
    @State private var serving: ServingDraft?
    @State private var quick: QuickAddDraft
    @State private var saveTask: Task<Void, Never>? = nil
    @State private var saveState: SaveState = .idle
    @State private var showsNutrients = false

    enum SaveState: Equatable { case idle, saving, saved }

    init(context: EntryEditorContext, queue: [FoodEntry], findMatch: @escaping (FoodEntry) -> Void) {
        self.queue = queue
        self.findMatch = findMatch
        _entry = State(initialValue: context.entry)
        _review = State(initialValue: context.review)
        _serving = State(initialValue: Self.servingDraft(context.entry))
        _quick = State(initialValue: QuickAddDraft(entry: context.entry))
    }

    private static func servingDraft(_ e: FoodEntry) -> ServingDraft? {
        guard e.kind == .food, let f = e.food else { return nil }
        return ServingDraft(food: f, quantity: e.quantity, unit: e.unit)
    }

    private var preview: Nutrients? {
        if let serving { return serving.nutrients }
        if entry.kind == .quick { return quick.nutrients.kcal == nil && quick.effectiveKcal != nil ? withKcal(quick.nutrients) : quick.nutrients }
        return entry.nutrients
    }

    private func withKcal(_ n: Nutrients) -> Nutrients {
        var n = n
        n.kcal = NutritionMath.kcalFromMacros(n)
        return n
    }

    var body: some View {
        let c = Theme.colors(accent)
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Space.l) {
                    header(c)
                    if serving != nil { amountCard(c) } else if entry.kind == .quick { quickCard(c) }
                    placeCard(c)
                    VStack(alignment: .leading, spacing: Theme.Space.m) {
                        NutrientSummary(nutrients: preview, large: false)
                        DisclosureGroup("Nutrients", isExpanded: $showsNutrients) {
                            NutrientList(nutrients: preview ?? Nutrients()).padding(.top, Theme.Space.xs)
                        }
                        .font(Theme.Typography.body)
                        .tint(c.fg2)
                        .foregroundStyle(c.fg1)
                    }
                    .hermesCard()
                }
                .padding(.horizontal, Theme.Space.gutter)
                .padding(.vertical, Theme.Space.m)
                .id(entry.id)
            }
            .screenBackground()
            .scrollDismissesKeyboard(.interactively)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { toolbar(c) }
            .keyboardDoneButton()
            .safeAreaInset(edge: .bottom, spacing: 0) { bottomBar(c) }
        }
        .toastHost()
        .onChange(of: serving?.quantityText) { _, _ in scheduleSave() }
        .onChange(of: serving?.unit) { _, _ in scheduleSave() }
        .onChange(of: quick) { _, _ in scheduleSave() }
    }

    // MARK: Sections

    private func header(_ c: ThemeColors) -> some View {
        VStack(alignment: .leading, spacing: Theme.Space.xs) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Space.xs) {
                if entry.needsReview { UnreviewedDot() }
                Text(entry.name)
                    .font(Theme.Typography.title2)
                    .foregroundStyle(c.fg1)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text(entry.sourceLine())
                .font(Theme.Typography.bodySmall)
                .foregroundStyle(c.fg3)
                .contentTransition(.opacity)
            if let d = entry.description, !d.isEmpty {
                Text("\u{201C}\(d)\u{201D}")
                    .font(Theme.Typography.bodySmall)
                    .foregroundStyle(c.fg3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if entry.estimated {
                HStack(alignment: .firstTextBaseline) {
                    Text(entry.kind == .quick ? "Estimated by the agent, not matched to a database food." : "The agent estimated this amount or food.")
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg2)
                    Spacer()
                    Button("Find a match") { replace() }
                        .font(Theme.Typography.bodySmall.weight(.semibold))
                        .foregroundStyle(c.fg1)
                }
                .padding(.top, Theme.Space.xxs)
            }
        }
    }

    private func amountCard(_ c: ThemeColors) -> some View {
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            HStack(spacing: Theme.Space.s) {
                TextField("Amount", text: Binding(get: { serving?.quantityText ?? "" }, set: { serving?.quantityText = $0 }))
                    .keyboardType(.decimalPad)
                    .font(Theme.Typography.statMedium)
                    .padding(.horizontal, Theme.Space.s)
                    .frame(width: 110, height: 48)
                    .background(c.surface2, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
                    .accessibilityLabel(Text("Amount"))
                if let s = serving, let f = entry.food {
                    Menu {
                        Picker("Unit", selection: Binding(get: { s.unit }, set: { serving?.setUnit($0) })) {
                            ForEach(s.unitOptions, id: \.self) { u in Text(NutritionFormat.unitOption(u, food: f)).tag(u) }
                        }
                    } label: {
                        HStack {
                            Text(NutritionFormat.unitOption(s.unit, food: f)).foregroundStyle(c.fg1).lineLimit(1)
                            Spacer(minLength: 4)
                            Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(c.fg3)
                        }
                        .padding(.horizontal, Theme.Space.s)
                        .frame(maxWidth: .infinity, minHeight: 48)
                        .background(c.surface2, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
                    }
                }
            }
            if let chips = serving?.servingChips, !chips.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: Theme.Space.xs) {
                        ForEach(chips, id: \.label) { s in
                            Button { serving?.pick(serving: s.label) } label: {
                                Text(s.label).font(Theme.Typography.bodySmall).foregroundStyle(c.fg2)
                                    .padding(.horizontal, Theme.Space.s).frame(minHeight: 32)
                                    .background(c.surface2, in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .scrollClipDisabled()
            }
        }
        .hermesCard()
    }

    private func quickCard(_ c: ThemeColors) -> some View {
        VStack(spacing: 0) {
            quickRow("Label", text: $quick.name, unit: nil, numeric: false)
            Divider().overlay(c.line1)
            quickRow("Calories", text: $quick.kcalText, unit: "kcal")
            Divider().overlay(c.line1)
            quickRow("Protein", text: $quick.proteinText, unit: "g")
            Divider().overlay(c.line1)
            quickRow("Carbs", text: $quick.carbsText, unit: "g")
            Divider().overlay(c.line1)
            quickRow("Fat", text: $quick.fatText, unit: "g")
        }
        .padding(.horizontal, Theme.Space.card)
        .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
    }

    private func quickRow(_ label: String, text: Binding<String>, unit: String?, numeric: Bool = true) -> some View {
        let c = Theme.colors(accent)
        return HStack {
            Text(label).foregroundStyle(c.fg2)
            Spacer()
            TextField(numeric ? "0" : "Quick add", text: text)
                .keyboardType(numeric ? .decimalPad : .default)
                .multilineTextAlignment(.trailing)
                .monospacedDigit()
                .foregroundStyle(c.fg1)
            if let unit { Text(unit).foregroundStyle(c.fg3).frame(width: 34, alignment: .leading) }
        }
        .frame(minHeight: 44)
    }

    private func placeCard(_ c: ThemeColors) -> some View {
        VStack(spacing: 0) {
            FormRow("Meal") {
                MealMenu(meal: Binding(get: { entry.meal }, set: { m in move(meal: m, date: nil) }))
            }
            Divider().overlay(c.line1)
            FormRow("Date") {
                DatePicker("Date", selection: Binding(get: { PickerDate.date(entry.date) },
                                                      set: { d in move(meal: nil, date: PickerDate.local(d)) }),
                           displayedComponents: .date)
                    .labelsHidden()
            }
        }
        .padding(.horizontal, Theme.Space.card)
        .padding(.vertical, Theme.Space.xxs)
        .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
    }

    // MARK: Chrome

    @ToolbarContentBuilder
    private func toolbar(_ c: ThemeColors) -> some ToolbarContent {
        ToolbarItem(placement: .principal) {
            Group {
                switch saveState {
                case .idle: Text(review ? reviewProgress : "Entry")
                case .saving: Text("Saving\u{2026}")
                case .saved: Label("Saved", systemImage: "checkmark")
                }
            }
            .font(Theme.Typography.bodySmall.weight(.semibold))
            .foregroundStyle(c.fg2)
            .contentTransition(.opacity)
            .animation(Theme.Motion.fast, value: saveState)
        }
        ToolbarItem(placement: .confirmationAction) {
            HStack(spacing: Theme.Space.xs) {
                Menu {
                    Button { duplicate() } label: { Label("Duplicate", systemImage: "plus.square.on.square") }
                    Button { replace() } label: { Label("Replace food\u{2026}", systemImage: "arrow.triangle.2.circlepath") }
                    if entry.kind == .quick || entry.estimated {
                        Button { saveAsCustom() } label: { Label("Save as custom food", systemImage: "square.and.arrow.down") }
                    }
                    // in the menu rather than where Cancel usually sits (it closes the sheet; the
                    // diary's toast undoes it)
                    Divider()
                    Button(role: .destructive) { delete() } label: { Label("Delete entry", systemImage: "trash") }
                        .accessibilityIdentifier("entry-delete")
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .accessibilityLabel(Text("More"))
                Button("Done") { flushAndClose() }.fontWeight(.semibold)
            }
        }
    }

    private var reviewProgress: String {
        let total = queue.count
        let index = (queue.firstIndex { $0.id == entry.id } ?? 0) + 1
        return total > 1 ? "Review \(index) of \(total)" : "Review"
    }

    @ViewBuilder
    private func bottomBar(_ c: ThemeColors) -> some View {
        if entry.needsReview || review {
            Button(action: lookedRight) {
                Text(review ? (nextInQueue == nil ? "Looks right \u{00B7} Done" : "Looks right \u{00B7} Next") : "Mark reviewed")
            }
            .buttonStyle(PrimaryButtonStyle())
            .padding(.horizontal, Theme.Space.gutter)
            .padding(.vertical, Theme.Space.s)
            .background(.bar)
            .accessibilityIdentifier("entry-reviewed")
        }
    }

    // MARK: Actions

    private var nextInQueue: FoodEntry? {
        guard let i = queue.firstIndex(where: { $0.id == entry.id }) else { return queue.first { !done.contains($0.id) && $0.id != entry.id } }
        return queue[(i + 1)...].first { !done.contains($0.id) } ?? queue[..<i].first { !done.contains($0.id) }
    }

    private func scheduleSave() {
        saveTask?.cancel()
        saveTask = Task {
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled else { return }
            await save()
        }
    }

    private var pendingPatch: FoodEntryPatch? {
        if let s = serving { return s.patch(for: entry) }
        guard entry.kind == .quick, quick.isValid else { return nil }
        let original = QuickAddDraft(entry: entry)
        guard quick != original else { return nil }
        let name = quick.name.trimmingCharacters(in: .whitespaces)
        return FoodEntryPatch(name: name.isEmpty ? "Quick add" : name, nutrients: quick.nutrients)
    }

    private func save() async {
        guard let patch = pendingPatch, let client = model.client else { return }
        saveState = .saving
        do {
            let updated = try await client.patchEntry(id: entry.id, patch)
            entry = updated
            if let s = serving, s.quantity == updated.quantity, s.unit == updated.unit {} else if serving != nil {
                serving = Self.servingDraft(updated)
            }
            saveState = .saved
            await model.didWrite()
            try? await Task.sleep(for: .seconds(1.5))
            if saveState == .saved { saveState = .idle }
        } catch {
            saveState = .idle
            model.showError(error, doing: "save")
        }
    }

    private func flushAndClose() {
        saveTask?.cancel()
        let needs = pendingPatch != nil
        Task {
            if needs { await save() }
            dismiss()
        }
    }

    private func move(meal: MealSlot?, date: LocalDate?) {
        let newMeal = meal ?? entry.meal
        let newDate = date ?? entry.date
        guard newMeal != entry.meal || newDate != entry.date, let client = model.client else { return }
        let old = (entry.meal, entry.date)
        let id = entry.id
        Task {
            do {
                entry = try await client.patchEntry(id: id, FoodEntryPatch(date: newDate, meal: newMeal))
                await model.didWrite()
                let where_ = NutritionWriter.place(newMeal, newDate == old.1 ? nil : newDate, today: model.today)
                model.showToast("Moved to \(where_)") {
                    _ = try? await client.patchEntry(id: id, FoodEntryPatch(date: old.1, meal: old.0))
                    await model.didWrite()
                }
            } catch {
                model.showError(error, doing: "move")
            }
        }
    }

    private func lookedRight() {
        saveTask?.cancel()
        let current = entry
        let patch = pendingPatch
        done.insert(current.id)
        let next = review ? nextInQueue : nil
        Task {
            guard let client = model.client else { return }
            do {
                if let patch { entry = try await client.patchEntry(id: current.id, patch) } // any app edit marks it reviewed
                if current.needsReview { try await client.reviewEntries(ReviewInput(ids: [current.id])) }
                await model.didWrite()
            } catch {
                model.showError(error, doing: "mark reviewed")
                return
            }
            if let next {
                withAnimation(Theme.Motion.snappy) {
                    entry = next
                    serving = Self.servingDraft(next)
                    quick = QuickAddDraft(entry: next)
                    saveState = .idle
                }
            } else {
                if review { model.showToast("All caught up") }
                dismiss()
            }
        }
    }

    private func delete() {
        saveTask?.cancel()
        let e = entry
        dismiss()
        Task { await NutritionWriter(model: model).delete(.ids([e.id]), message: "Removed \(e.name)") }
    }

    private func duplicate() {
        let e = entry
        Task { await NutritionWriter(model: model).copy(.ids([e.id]), to: EntryDestination(date: e.date, meal: e.meal)) }
    }

    private func replace() {
        let e = entry
        dismiss()
        Task {
            try? await Task.sleep(for: .milliseconds(450))
            findMatch(e)
        }
    }

    /// Quick adds / estimates → a serving-only custom food with these numbers.
    private func saveAsCustom() {
        guard let client = model.client else { return }
        let per = entry.kind == .quick ? NutritionMath.scale(entry.nutrients, by: 1 / max(entry.quantity, 0.0001)) : entry.nutrients
        let input = CustomFoodInput(name: entry.name, nutrients: NutritionMath.round(per),
                                    serving: CustomServingInput(label: entry.kind == .quick ? "1 serving" : entry.amountText, grams: nil))
        Task {
            do {
                let f = try await client.createFood(input)
                model.showToast("Saved \(f.name) to my foods") {
                    _ = try? await client.deleteFood(id: f.id)
                }
            } catch {
                model.showError(error, doing: "save the food")
            }
        }
    }
}
