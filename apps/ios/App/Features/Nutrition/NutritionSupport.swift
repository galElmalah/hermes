import SwiftUI
import CadenceKit

// Shared by the diary, the add-food flow and the editors: writes with Undo toasts (no confirm
// dialogs anywhere), small components (unreviewed dot, source glyph, meal picker), date helpers.

// MARK: - Writes

/// Every nutrition write goes through here: it calls the API, shows the toast (with Undo when the
/// write can be reversed), tells the screens to reload and reports failures.
@MainActor
struct NutritionWriter {
    let model: AppModel

    private var client: APIClient? { model.client }

    /// "Moved to Lunch, 12 Dec" — the date part is dropped when it is the same day.
    static func place(_ meal: MealSlot?, _ date: LocalDate?, relativeTo current: LocalDate? = nil, today: LocalDate) -> String {
        var parts: [String] = []
        if let meal { parts.append(meal.title) }
        if let date, date != current {
            let title = NutritionFormat.dayTitle(date, today: today)
            parts.append(["Today", "Yesterday", "Tomorrow"].contains(title) ? title.lowercased() : Format.dayMonth(date))
        }
        return parts.joined(separator: ", ")
    }

    static func items(_ n: Int) -> String { "\(n) \(n == 1 ? "item" : "items")" }

    /// Logs entries; toast "Added Banana to Breakfast · Undo". Returns the created entries.
    @discardableResult
    func add(_ inputs: [FoodEntryInput], label: String, meal: MealSlot, quiet: Bool = false) async -> [FoodEntry]? {
        guard let client, !inputs.isEmpty else { return nil }
        do {
            let created = try await client.addEntries(inputs)
            let ids = created.map(\.id)
            model.showToast("Added \(label) to \(meal.title)") {
                _ = try? await client.deleteEntries(.ids(ids))
                await model.didWrite()
            }
            if quiet { await model.didWriteQuietly() } else { await model.didWrite() }
            return created
        } catch {
            model.showError(error, doing: "add \(label)")
            return nil
        }
    }

    /// Deletes; toast "Removed Greek yogurt · Undo" (Undo re-inserts them verbatim).
    func delete(_ selection: EntrySelection, message: String) async {
        guard let client else { return }
        do {
            let deleted: [FoodEntry]
            if case .ids(let ids) = selection, ids.count == 1 {
                deleted = try await client.deleteEntry(id: ids[0])
            } else {
                deleted = try await client.deleteEntries(selection)
            }
            await model.didWrite()
            guard !deleted.isEmpty else { return }
            model.showToast(message) {
                do {
                    try await client.restoreEntries(deleted)
                    await model.didWrite()
                } catch {
                    model.showError(error, doing: "restore")
                }
            }
        } catch {
            model.showError(error, doing: "delete")
            await model.didWrite()
        }
    }

    /// Moves; toast "Moved to Lunch, 12 Dec · Undo" (Undo moves each entry back).
    func move(_ selection: EntrySelection, to: EntryDestination, from current: LocalDate) async {
        guard let client else { return }
        do {
            let result = try await client.moveEntries(selection, to: to)
            await model.didWrite()
            let previous = result.previous
            let where_ = Self.place(to.meal, to.date, relativeTo: current, today: model.today)
            model.showToast("Moved \(result.entries.count == 1 ? "" : Self.items(result.entries.count) + " ")to \(where_)") {
                // group by the old position, one move per group
                var groups: [String: (EntryPosition, [String])] = [:]
                for p in previous {
                    let k = p.date + "|" + p.meal.rawValue
                    groups[k, default: (p, [])].1.append(p.id)
                }
                for (_, g) in groups {
                    _ = try? await client.moveEntries(.ids(g.1), to: EntryDestination(date: g.0.date, meal: g.0.meal))
                }
                await model.didWrite()
            }
        } catch {
            model.showError(error, doing: "move")
        }
    }

    /// Copies (new ids, source "copy", reviewed); toast "Copied 3 items to Lunch, 14 Dec · Undo".
    func copy(_ selection: EntrySelection, to: EntryDestination) async {
        guard let client else { return }
        do {
            let copies = try await client.copyEntries(selection, to: to)
            await model.didWrite()
            let ids = copies.map(\.id)
            let where_ = Self.place(to.meal, to.date, today: model.today)
            model.showToast("Copied \(Self.items(copies.count)) to \(where_)") {
                _ = try? await client.deleteEntries(.ids(ids))
                await model.didWrite()
            }
        } catch {
            model.showError(error, doing: "copy")
        }
    }

    /// Marks reviewed; toast "5 items marked reviewed · Undo" (Undo marks the same ids unreviewed).
    func review(ids: [String], toast: Bool = true) async {
        guard let client, !ids.isEmpty else { return }
        do {
            try await client.reviewEntries(ReviewInput(ids: ids, reviewed: true))
            await model.didWrite()
            guard toast else { return }
            model.showToast(ids.count == 1 ? "Marked reviewed" : "\(Self.items(ids.count)) marked reviewed") {
                _ = try? await client.reviewEntries(ReviewInput(ids: ids, reviewed: false))
                await model.didWrite()
            }
        } catch {
            model.showError(error, doing: "mark reviewed")
        }
    }

    func setWater(_ date: LocalDate, totalMl: Double) async {
        guard let client else { return }
        do {
            _ = try await client.setWater(date, totalMl: max(0, totalMl))
            await model.didWriteQuietly()
        } catch {
            model.showError(error, doing: "save water")
            await model.didWrite()
        }
    }

    func setComplete(_ date: LocalDate, _ complete: Bool?) async {
        guard let client else { return }
        do {
            _ = try await client.setDayComplete(date, complete)
            await model.didWrite()
            if complete == true {
                model.showToast("Day marked complete") {
                    _ = try? await client.setDayComplete(date, nil)
                    await model.didWrite()
                }
            }
        } catch {
            model.showError(error, doing: "mark the day")
        }
    }

    /// "Save as meal…": toast `Saved "Usual breakfast"`.
    func saveMeal(_ selection: EntrySelection, name: String, defaultMeal: MealSlot?) async {
        guard let client else { return }
        do {
            let meal = try await client.savedMealFromEntries(selection, name: name, defaultMeal: defaultMeal)
            model.showToast("Saved \u{201C}\(meal.name)\u{201D}") {
                _ = try? await client.deleteSavedMeal(id: meal.id)
                await model.didWrite()
            }
            await model.didWrite()
        } catch {
            model.showError(error, doing: "save the meal")
        }
    }
}

// MARK: - Small components

/// The 6-pt hollow neutral dot before an unreviewed agent entry.
struct UnreviewedDot: View {
    @Environment(\.hermesAccent) private var accent
    var body: some View {
        Circle()
            .strokeBorder(Theme.colors(accent).fg2, lineWidth: 1.25)
            .frame(width: 7, height: 7)
            .accessibilityHidden(true)
    }
}

/// The source glyph after an entry's kcal (fixed width so the numbers line up).
struct EntryBadgeGlyph: View {
    let badge: EntryBadge
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        Group {
            switch badge {
            case .agentUnreviewed: Image(systemName: "cpu").foregroundStyle(c.fg2)
            case .agentReviewed: Image(systemName: "cpu").foregroundStyle(c.fg4)
            case .barcode: Image(systemName: "barcode").foregroundStyle(c.fg4)
            case .none: Color.clear
            }
        }
        .font(.system(size: 12, weight: .medium))
        .frame(width: 16)
        .accessibilityHidden(true)
    }
}

/// "Breakfast ▾" menu.
struct MealMenu: View {
    @Binding var meal: MealSlot
    var prefix: String? = nil
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        Menu {
            Picker("Meal", selection: $meal) {
                ForEach(MealSlot.ordered, id: \.self) { m in Text(m.title).tag(m) }
            }
        } label: {
            HStack(spacing: 4) {
                if let prefix { Text(prefix).foregroundStyle(c.fg3) }
                Text(meal.title).foregroundStyle(c.fg1).fontWeight(.semibold)
                Image(systemName: "chevron.down").font(.caption2.weight(.semibold)).foregroundStyle(c.fg3)
            }
            .font(Theme.Typography.body)
        }
        .accessibilityLabel(Text((prefix.map { $0 + " " } ?? "") + meal.title))
        .accessibilityHint(Text("Choose the meal"))
    }
}

/// Label + value row used by the editors (amount, meal, date).
struct FormRow<Content: View>: View {
    let label: String
    let content: Content
    @Environment(\.hermesAccent) private var accent

    init(_ label: String, @ViewBuilder content: () -> Content) {
        self.label = label
        self.content = content()
    }

    var body: some View {
        HStack(spacing: Theme.Space.s) {
            Text(label)
                .font(Theme.Typography.body)
                .foregroundStyle(Theme.colors(accent).fg2)
            Spacer(minLength: Theme.Space.s)
            content
        }
        .frame(minHeight: 44)
    }
}

/// kcal + P / C / F for a portion, the kcal rolling as it changes.
struct NutrientSummary: View {
    let nutrients: Nutrients?
    var large = true
    @Environment(\.hermesAccent) private var accent
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let c = Theme.colors(accent)
        let n = nutrients
        VStack(alignment: .leading, spacing: Theme.Space.xs) {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(n?.kcal.map { NutritionFormat.kcal($0) } ?? Format.placeholder)
                    .font(large ? Theme.Typography.statLarge : Theme.Typography.statMedium)
                    .foregroundStyle(c.fg1)
                    .contentTransition(reduceMotion ? .opacity : .numericText())
                Text("kcal").font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
            }
            HStack(spacing: Theme.Space.m) {
                macro(.protein, n?.proteinG, c)
                macro(.carbs, n?.carbsG, c)
                macro(.fat, n?.fatG, c)
            }
        }
        .animation(Theme.Motion.resolved(Theme.Motion.snappy, reduceMotion: reduceMotion), value: n)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(accessibility))
    }

    private func macro(_ m: Macro, _ v: Double?, _ c: ThemeColors) -> some View {
        HStack(spacing: 5) {
            Circle().fill(DataColor.macro(m)).frame(width: 6, height: 6)
            Text(m.label).foregroundStyle(c.fg3)
            Text(v.map { Format.number($0) + Format.unitSpace + "g" } ?? Format.placeholder)
                .foregroundStyle(c.fg1)
                .monospacedDigit()
        }
        .font(Theme.Typography.bodySmall)
    }

    private var accessibility: String {
        guard let n = nutrients else { return "No amount" }
        return "\(Format.number(n.kcal ?? 0)) calories, protein \(Format.number(n.proteinG ?? 0)) grams, carbs \(Format.number(n.carbsG ?? 0)) grams, fat \(Format.number(n.fatG ?? 0)) grams"
    }
}

/// The full nutrient list of a portion ("Nutrients (24)"), with % of the daily value.
struct NutrientList: View {
    let nutrients: Nutrients
    var targets: [String: ResolvedMicro]? = nil
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        let keys = NutrientKey.micros.filter { nutrients[$0] != nil }
        VStack(alignment: .leading, spacing: 0) {
            if keys.isEmpty {
                Text("No micronutrient data for this food.")
                    .font(Theme.Typography.bodySmall)
                    .foregroundStyle(c.fg3)
                    .padding(.vertical, Theme.Space.xs)
            }
            ForEach(keys) { k in
                HStack {
                    Text(k.label).foregroundStyle(c.fg2)
                    Spacer()
                    Text(NutritionFormat.value(nutrients[k], k)).foregroundStyle(c.fg1).monospacedDigit()
                    Text(percent(k)).foregroundStyle(c.fg3).monospacedDigit().frame(width: 48, alignment: .trailing)
                }
                .font(Theme.Typography.bodySmall)
                .padding(.vertical, 6)
                .accessibilityElement(children: .combine)
            }
        }
    }

    private func percent(_ k: NutrientKey) -> String {
        guard let v = nutrients[k], let t = targets?[k.rawValue]?.target ?? k.dailyValue, t > 0 else { return "" }
        return Format.percent(v / t)
    }
}

extension Macro {
    var nutrientKey: NutrientKey {
        switch self {
        case .protein: return .proteinG
        case .carbs: return .carbsG
        case .fat: return .fatG
        }
    }

    init?(_ key: NutrientKey) {
        switch key {
        case .proteinG: self = .protein
        case .carbsG: self = .carbs
        case .fatG: self = .fat
        default: return nil
        }
    }
}

extension LocalDate {
    func shifted(_ days: Int) -> LocalDate { Day(self)?.adding(days: days).string ?? self }
}

/// The decimal-pad keyboard has no return key: a Done button above it.
struct KeyboardDoneToolbar: ViewModifier {
    func body(content: Content) -> some View {
        content.toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") { hideKeyboard() }
            }
        }
    }
}

extension View {
    func keyboardDoneButton() -> some View { modifier(KeyboardDoneToolbar()) }
}
