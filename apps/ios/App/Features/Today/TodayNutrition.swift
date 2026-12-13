import SwiftUI
import Charts
import CadenceKit

// Today's nutrition and weight (UX spec §10.1): how much is left to eat, a neutral bar, protein and
// what still needs a review, Add food / Scan / a calories-only quick add; then the latest weight
// with its 7-day change, a small trend line and a quick "Log weight". The ring and the accent belong
// to the Nutrition tab, so nothing here is accent-coloured except the primary button.

@MainActor
struct TodayNutritionSection: View {
    let snapshot: NutritionSnapshot
    let date: LocalDate
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var quickText = ""
    @State private var logging = false
    @State private var addingFood: AddFoodContext? = nil
    @FocusState private var quickFocused: Bool

    var body: some View {
        let c = Theme.colors(accent)
        let m = TodayNutritionModel(snapshot)
        CollapsibleSection(.todayNutrition, title: "Nutrition", summary: m.summary) {
            VStack(alignment: .leading, spacing: Theme.Space.s) {
                Button {
                    openDiary()
                } label: {
                    VStack(alignment: .leading, spacing: Theme.Space.s) {
                        HStack(alignment: .firstTextBaseline, spacing: Theme.Space.xxs) {
                            if let v = m.value {
                                Text(v)
                                    .font(Theme.Typography.statLarge)
                                    .foregroundStyle(c.fg1)
                                    .contentTransition(.numericText())
                                Text(m.valueSuffix)
                                    .font(Theme.Typography.bodySmall)
                                    .foregroundStyle(c.fg3)
                                if m.isOver {
                                    Image(systemName: "exclamationmark.triangle")
                                        .font(.caption)
                                        .foregroundStyle(c.fg2)
                                        .accessibilityHidden(true)
                                }
                            } else {
                                Text(m.headline)
                                    .font(Theme.Typography.title3)
                                    .foregroundStyle(c.fg1)
                            }
                            Spacer(minLength: Theme.Space.xs)
                            Image(systemName: "chevron.right")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(c.fg4)
                                .accessibilityHidden(true)
                        }
                        if let p = m.progress {
                            ThinProgressBar(fraction: p)
                        }
                        if let line = detailLine(m, snapshot) {
                            Text(line)
                                .font(Theme.Typography.bodySmall.monospacedDigit())
                                .foregroundStyle(c.fg3)
                                .lineLimit(2)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(m.accessibilityText))
                .accessibilityHint(Text("Opens the food diary"))
                .accessibilityAddTraits(.isButton)
                .accessibilityIdentifier("today-nutrition-open")
                if !m.hasTarget {
                    Button("Set a target") { openTargets() }
                        .font(Theme.Typography.bodySmall)
                        .buttonStyle(.borderless)
                }
                actions(c)
                    .padding(.top, Theme.Space.xxs)
            }
        }
        .sheet(item: $addingFood) { ctx in
            // the sheet flavour of Add food: Close / Done in the toolbar and the "n added" footer
            AddFoodSheet(context: ctx)
                .environment(model)
                .hermesAccent(accent)
        }
    }

    /// "Protein 48 of 145 g · P 48 · C 124 · F 20 g · 3 to review"
    private func detailLine(_ m: TodayNutritionModel, _ s: NutritionSnapshot) -> String? {
        var parts: [String] = []
        if let d = m.detail { parts.append(d) }
        if s.entryCount > 0 {
            parts.append("C \(Format.number(s.carbsG)) \u{00B7} F \(Format.number(s.fatG)) g")
        }
        if let r = m.reviewText { parts.append(r) }
        return parts.isEmpty ? nil : parts.joined(separator: Format.dot)
    }

    /// Add food · Scan, then the calories-only quick add; stacked at accessibility sizes.
    @ViewBuilder
    private func actions(_ c: ThemeColors) -> some View {
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: Theme.Space.s) {
                HStack(spacing: Theme.Space.xs) { addButtons }
                HStack(spacing: Theme.Space.xs) { quickAddField(c, width: nil); logButton }
            }
        } else {
            HStack(spacing: Theme.Space.xs) {
                addButtons
                Spacer(minLength: Theme.Space.xs)
                quickAddField(c, width: 64)
                logButton
            }
        }
    }

    @ViewBuilder
    private var addButtons: some View {
        Button {
            addingFood = AddFoodContext(date: date, meal: NutritionMath.mealForNow())
        } label: {
            Label("Add food", systemImage: "plus")
                .font(Theme.Typography.bodySmall.weight(.semibold))
        }
        .buttonStyle(.bordered)
        .accessibilityIdentifier("today-add-food")
        Button {
            // same sheet as Add food, straight into the scanner (no tab switch)
            addingFood = AddFoodContext(date: date, meal: NutritionMath.mealForNow(), scan: true)
        } label: {
            Image(systemName: "barcode.viewfinder")
                .font(.body)
                .frame(minWidth: 22, minHeight: 22)
        }
        .buttonStyle(.bordered)
        .accessibilityLabel("Scan barcode")
    }

    private func quickAddField(_ c: ThemeColors, width: CGFloat?) -> some View {
        TextField("kcal", text: $quickText)
            .keyboardType(.numberPad)
            .monospacedDigit()
            .multilineTextAlignment(.trailing)
            .focused($quickFocused)
            .frame(width: width)
            .frame(maxWidth: width == nil ? .infinity : nil)
            .submitLabel(.done)
            .onSubmit { Task { await quickAdd() } }
            .accessibilityLabel("Quick add calories")
            .accessibilityIdentifier("today-quick-kcal")
            .padding(.horizontal, Theme.Space.s)
            .frame(minHeight: 36)
            .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
    }

    private var logButton: some View {
        Button {
            Task { await quickAdd() }
        } label: {
            if logging { ProgressView() } else { Text("Log") }
        }
        .buttonStyle(.bordered)
        .disabled(quickKcal == nil || logging)
        .accessibilityIdentifier("today-quick-log")
    }

    private var quickKcal: Double? {
        guard let v = Double(quickText.trimmingCharacters(in: .whitespaces)), v > 0, v <= 5000 else { return nil }
        return v.rounded()
    }

    private func openDiary() {
        model.selectedTab = .nutrition
        model.setRoutes([], for: .nutrition)
    }

    private func openTargets() {
        model.selectedTab = .nutrition
        model.setRoutes([.nutritionTargets], for: .nutrition)
    }

    /// Logs calories only to the meal for the time of day; Undo deletes it.
    private func quickAdd() async {
        guard let kcal = quickKcal, let client = model.client else { return }
        let meal = NutritionMath.mealForNow()
        logging = true
        defer { logging = false }
        do {
            let entries = try await client.addEntries([
                FoodEntryInput(item: FoodItemInput(quick: QuickItemInput(name: "Quick add", nutrients: Nutrients(kcal: kcal))),
                               date: date, meal: meal),
            ])
            quickText = ""
            quickFocused = false
            await model.didWrite()
            model.showToast("Added \(NutritionFormat.kcal(kcal)) kcal to \(meal.title)") {
                do {
                    _ = try await client.deleteEntries(.ids(entries.map(\.id)))
                    await model.didWrite()
                } catch {
                    model.showError(error, doing: "undo the quick add")
                }
            }
        } catch {
            model.showError(error, doing: "log \(NutritionFormat.kcal(kcal)) kcal")
        }
    }
}

// MARK: - Weight

@MainActor
struct TodayWeightSection: View {
    let date: LocalDate
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var remote = Remote<WeightSummary>()
    @State private var text = ""
    @State private var saving = false
    @State private var invalid = false
    @State private var logged = 0
    @FocusState private var focused: Bool

    var body: some View {
        Group {
            if let s = remote.value {
                content(s)
            } else {
                // nothing shown until the first load (Today never waits on weight)
                Color.clear.frame(height: 0)
            }
        }
        .task(id: model.dataVersion) { await load() }
    }

    @ViewBuilder
    private func content(_ s: WeightSummary) -> some View {
        let c = Theme.colors(accent)
        let m = TodayWeightModel(s, units: model.units)
        let w = WeightUnits(model.units)
        CollapsibleSection(.todayWeight, title: "Weight", summary: m.value.map { "\($0) \(m.unit)" }) {
            VStack(alignment: .leading, spacing: Theme.Space.s) {
                Button {
                    model.push(.weight)
                } label: {
                    HStack(alignment: .center, spacing: Theme.Space.m) {
                        VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                            HStack(alignment: .firstTextBaseline, spacing: 3) {
                                Text(m.value ?? Format.placeholder)
                                    .font(Theme.Typography.statLarge)
                                    .foregroundStyle(c.fg1)
                                    .contentTransition(.numericText())
                                if m.value != nil {
                                    Text(m.unit).font(Theme.Typography.bodySmall).foregroundStyle(c.fg3)
                                }
                            }
                            Text(m.context)
                                .font(Theme.Typography.bodySmall.monospacedDigit())
                                .foregroundStyle(c.fg3)
                                .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                        }
                        Spacer(minLength: Theme.Space.s)
                        if m.trend.count > 1 {
                            sparkline(m, c)
                                .frame(width: 88, height: 40)
                        }
                        Image(systemName: "chevron.right")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(c.fg4)
                            .accessibilityHidden(true)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .zoomSource(.weight)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text("Weight " + (m.value.map { "\($0) \(m.unit)" } ?? "not logged") + ". " + m.context))
                .accessibilityHint(Text("Opens Weight"))
                .accessibilityAddTraits(.isButton)
                .accessibilityIdentifier("today-weight-open")
                let row = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Space.s))
                    : AnyLayout(HStackLayout(spacing: Theme.Space.xs))
                row {
                    HStack(spacing: Theme.Space.xxs) {
                        TextField(m.loggedToday ? "Update today" : "This morning", text: $text)
                            .keyboardType(.decimalPad)
                            .monospacedDigit()
                            .focused($focused)
                            .foregroundStyle(invalid ? DataColor.serious : c.fg1)
                            .onChange(of: text) { _, _ in invalid = false }
                            .accessibilityLabel("Weight this morning")
                            .accessibilityIdentifier("today-weight-value")
                        Text(w.unit).font(Theme.Typography.caption).foregroundStyle(c.fg3)
                    }
                    .padding(.horizontal, Theme.Space.s)
                    .frame(minHeight: 36)
                    .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
                    Button {
                        Task { await log() }
                    } label: {
                        if saving { ProgressView() } else { Text("Log weight") }
                    }
                    .buttonStyle(.bordered)
                    .disabled(text.trimmingCharacters(in: .whitespaces).isEmpty || saving)
                    .accessibilityIdentifier("today-weight-log")
                }
                if invalid {
                    Text("Between \(w.number(25)) and \(w.number(300)) \(w.unit).")
                        .font(Theme.Typography.caption)
                        .foregroundStyle(DataColor.serious)
                }
            }
        }
        .sensoryFeedback(.success, trigger: logged)
    }

    private func sparkline(_ m: TodayWeightModel, _ c: ThemeColors) -> some View {
        Chart {
            ForEach(m.trend, id: \.x) { p in
                LineMark(x: .value("Day", p.x), y: .value("Trend", p.y))
                    .foregroundStyle(c.fg2)
                    .lineStyle(StrokeStyle(lineWidth: 1.5, lineCap: .round))
                    .interpolationMethod(.monotone)
            }
            if let last = m.trend.last {
                PointMark(x: .value("Day", last.x), y: .value("Trend", last.y))
                    .symbolSize(20)
                    .foregroundStyle(c.fg1)
            }
        }
        .chartXScale(domain: m.xDomain)
        .chartYScale(domain: m.yDomain)
        .chartXAxis(.hidden)
        .chartYAxis(.hidden)
        .chartLegend(.hidden)
        .accessibilityHidden(true)
    }

    private func load() async {
        guard let client = model.client else { return }
        let from = WeightRange.sixWeeks.from(today: date)
        await remote.load(cached: { client.cached(Endpoints.weight(from: from, to: nil)) },
                          fetch: { try await client.weight(from: from, to: nil) })
    }

    private func log() async {
        let w = WeightUnits(model.units)
        guard let kg = w.parse(text) else { invalid = true; return }
        guard let client = model.client else { return }
        let previous = remote.value?.latest.flatMap { $0.date == date ? $0.weightKg : nil }
        saving = true
        defer { saving = false }
        do {
            _ = try await client.logWeight(date: date, kg: kg)
            text = ""
            focused = false
            logged += 1
            await load()
            await model.didWrite()
            model.showToast("Logged \(w.text(kg))") {
                do {
                    _ = try await client.logWeight(date: date, kg: previous)
                    await model.didWrite()
                } catch {
                    model.showError(error, doing: "undo the reading")
                }
            }
        } catch {
            model.showError(error, doing: "log your weight")
        }
    }
}
