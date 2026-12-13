import SwiftUI
import CadenceKit

// The diary's building blocks: calories hero (ring + equation + macro bars), review banner, meal
// header, entry row, water, day complete, links to the other Nutrition pages, empty/loading states,
// and the day / destination pickers.

// MARK: - Calories hero

@MainActor
struct CaloriesHero: View {
    let day: NutritionDay
    let today: LocalDate
    let setTarget: () -> Void
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var showsExercise = false

    var body: some View {
        let c = Theme.colors(accent)
        let ring = CaloriesRingModel(day: day, today: today)
        VStack(spacing: Theme.Space.m) {
            VStack(spacing: Theme.Space.xs) {
                if typeSize.isAccessibilitySize {
                    compact(ring, c)
                } else {
                    // 148 pt keeps the first meal above the fold on a 6.1" phone
                    CaloriesRing(model: ring)
                        .frame(width: 148, height: 148)
                }
                if let eq = ring.equation {
                    Button { showsExercise.toggle() } label: {
                        Text(eq)
                            .font(Theme.Typography.bodySmall.monospacedDigit())
                            .foregroundStyle(c.fg2)
                            .multilineTextAlignment(.center)
                    }
                    .buttonStyle(.plain)
                    .disabled(day.exercise.activities.isEmpty)
                    .accessibilityHidden(true)
                } else {
                    Button("Set a target", action: setTarget)
                        .font(Theme.Typography.bodySmall.weight(.semibold))
                        .foregroundStyle(c.accentInk)
                }
                if showsExercise { exerciseDetail(c) }
            }
            .frame(maxWidth: .infinity)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(ring.accessibilityLabel))
            .accessibilityAddTraits(.isSummaryElement)
            .accessibilityIdentifier("nutrition-ring")

            MacroBars(bars: MacroBar.bars(day), split: day.macroSplit)
        }
        .padding(.vertical, Theme.Space.s)
    }

    private func compact(_ ring: CaloriesRingModel, _ c: ThemeColors) -> some View {
        VStack(spacing: Theme.Space.xs) {
            Text(NutritionFormat.kcal(ring.value)).font(Theme.Typography.statDisplay).foregroundStyle(c.fg1)
            HStack(spacing: 4) {
                if ring.state == .over {
                    Image(systemName: "exclamationmark.triangle").foregroundStyle(c.fg2)
                }
                Text(ring.label)
            }
            .font(Theme.Typography.label).foregroundStyle(c.fg3)
            // like the ring: an over-run reads in the warn colour
            ThinProgressBar(fraction: ring.fraction, tint: ring.state == .over ? DataColor.warn : c.accentColor)
        }
    }

    private func exerciseDetail(_ c: ThemeColors) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(day.exercise.activities, id: \.id) { a in
                HStack(spacing: Theme.Space.xs) {
                    SportMark(sport: a.sport, size: 16)
                    Text(a.title).foregroundStyle(c.fg2).lineLimit(1)
                    Spacer()
                    Text("\(NutritionFormat.kcal(a.kcal)) kcal").foregroundStyle(c.fg2).monospacedDigit()
                }
            }
            if let t = day.targets, t.exerciseAdjust != .full {
                Text(t.exerciseAdjust == .half ? "Counting half of Garmin\u{2019}s estimate." : "Exercise calories are not counted.")
                    .foregroundStyle(c.fg3)
            }
        }
        .font(Theme.Typography.bodySmall)
        .padding(.horizontal, Theme.Space.m)
        .transition(.opacity)
    }
}

/// 148-pt ring, 10-pt round-capped stroke: food eaten of the budget in accent; an over-run draws a
/// second lap in the warn colour. Centre: kcal left (44 pt) with its label.
@MainActor
struct CaloriesRing: View {
    let model: CaloriesRingModel
    @Environment(\.hermesAccent) private var accent
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var drawn = false

    var body: some View {
        let c = Theme.colors(accent)
        ZStack {
            Circle().stroke(c.surface3, lineWidth: 10)
            if model.state != .noTarget {
                Circle()
                    .trim(from: 0, to: drawn ? model.fraction : 0)
                    .stroke(c.accentColor, style: StrokeStyle(lineWidth: 10, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                if model.overFraction > 0 {
                    Circle()
                        .trim(from: 0, to: drawn ? model.overFraction : 0)
                        .stroke(DataColor.warn, style: StrokeStyle(lineWidth: 10, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                }
            }
            VStack(spacing: 2) {
                Text(NutritionFormat.kcal(model.value))
                    .font(Theme.Typography.statDisplay)
                    .foregroundStyle(c.fg1)
                    .contentTransition(reduceMotion ? .opacity : .numericText(value: model.value))
                    .minimumScaleFactor(0.6)
                    .lineLimit(1)
                HStack(spacing: 4) {
                    if model.state == .over {
                        Image(systemName: "exclamationmark.triangle").font(.system(size: 11)).foregroundStyle(c.fg2)
                    }
                    Text(model.label).font(Theme.Typography.label).foregroundStyle(c.fg3)
                }
            }
            .padding(.horizontal, 20)
        }
        .animation(Theme.Motion.resolved(Theme.Motion.gentle, reduceMotion: reduceMotion), value: model)
        .onAppear {
            withAnimation(Theme.Motion.resolved(Theme.Motion.gentle, reduceMotion: reduceMotion)) { drawn = true }
        }
    }
}

/// Protein / carbs / fat (macro colours) and fiber (neutral) against their targets, two to a row
/// (one per row at accessibility sizes). Tap shows the energy split.
@MainActor
struct MacroBars: View {
    let bars: [MacroBar]
    let split: MacroSplit?
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var showsSplit = false

    var body: some View {
        let c = Theme.colors(accent)
        let columns = Array(repeating: GridItem(.flexible(), spacing: Theme.Space.l, alignment: .top),
                            count: typeSize.isAccessibilitySize ? 1 : 2)
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            LazyVGrid(columns: columns, alignment: .leading, spacing: Theme.Space.m) {
                ForEach(bars) { bar in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(bar.key.label).font(Theme.Typography.caption).foregroundStyle(c.fg3)
                        Text(bar.valueText).font(Theme.Typography.numeric).foregroundStyle(c.fg1)
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                        // no target: an invisible bar keeps the grid rows the same height
                        ThinProgressBar(fraction: bar.fraction, tint: Macro(bar.key).map { DataColor.macro($0) } ?? c.fg2)
                            .padding(.top, 2)
                            .opacity(bar.target == nil ? 0 : 1)
                            .accessibilityHidden(true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(bar.accessibilityLabel))
                }
            }
            if showsSplit, let s = split {
                Text("Protein \(Format.number(s.proteinPct))%\(Format.dot)Carbs \(Format.number(s.carbsPct))%\(Format.dot)Fat \(Format.number(s.fatPct))% of calories")
                    .font(Theme.Typography.caption.monospacedDigit())
                    .foregroundStyle(c.fg3)
                    .transition(.opacity)
            }
        }
        .padding(.horizontal, Theme.Space.xxs)
        .contentShape(Rectangle())
        .onTapGesture { withAnimation(Theme.Motion.snappy) { showsSplit.toggle() } }
    }
}

// MARK: - Review banner

@MainActor
struct ReviewBannerView: View {
    let model: ReviewBannerModel
    let review: () -> Void
    let markAll: () -> Void
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            HStack(alignment: .top, spacing: Theme.Space.s) {
                Image(systemName: "cpu")
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(c.fg2)
                    .padding(.top, 2)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(model.title).font(Theme.Typography.body.weight(.semibold)).foregroundStyle(c.fg1)
                    Text(model.message).font(Theme.Typography.bodySmall).foregroundStyle(c.fg2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            HStack(spacing: Theme.Space.s) {
                Button("Review", action: review)
                    .buttonStyle(.bordered)
                    .tint(c.fg1)
                    .accessibilityIdentifier("nutrition-review")
                Button("Mark all reviewed", action: markAll)
                    .buttonStyle(.borderless)
                    .foregroundStyle(c.fg2)
            }
            .font(Theme.Typography.bodySmall.weight(.semibold))
            .controlSize(.small)
            .padding(.leading, 27)
        }
        .padding(.vertical, Theme.Space.xxs)
    }
}

// MARK: - Meals and entries

@MainActor
struct MealHeader<MenuContent: View>: View {
    let meal: MealDay
    @ViewBuilder let menu: () -> MenuContent
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        let pending = meal.entries.filter(\.needsReview).count
        HStack(alignment: .firstTextBaseline, spacing: Theme.Space.xs) {
            Text(meal.meal.title)
                .font(Theme.Typography.title3)
                .foregroundStyle(c.fg1)
                .accessibilityAddTraits(.isHeader)
            if pending > 0 {
                Text("\(pending) to review").font(Theme.Typography.caption).foregroundStyle(c.fg3)
            }
            Spacer()
            Text(meal.entries.isEmpty ? Format.placeholder : "\(NutritionFormat.kcal(meal.totals.kcal ?? 0)) kcal")
                .font(Theme.Typography.numeric)
                .foregroundStyle(c.fg2)
            Menu(content: menu) {
                Image(systemName: "ellipsis")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(c.fg2)
                    .frame(width: 36, height: 32)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(Text("\(meal.meal.title) options"))
        }
        .textCase(nil)
        .padding(.top, Theme.Space.xs)
        .listRowInsets(EdgeInsets(top: 0, leading: Theme.Space.xxs, bottom: Theme.Space.xxs, trailing: 0))
    }
}

@MainActor
struct EntryRow: View {
    let entry: FoodEntry
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        HStack(spacing: Theme.Space.xs) {
            if entry.needsReview { UnreviewedDot() }
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.name)
                    .font(Theme.Typography.body)
                    .foregroundStyle(c.fg1)
                    .lineLimit(2)
                if !entry.detailLine.isEmpty {
                    Text(entry.detailLine)
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg3)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: Theme.Space.xs)
            Text(NutritionFormat.kcal(entry.nutrients.kcal ?? 0))
                .font(Theme.Typography.body.monospacedDigit())
                .foregroundStyle(c.fg1)
            EntryBadgeGlyph(badge: entry.badge)
        }
        .frame(minHeight: 44)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(entry.accessibilityLabel))
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("entry-\(entry.id)")
    }
}

struct AddFoodRow: View {
    let action: () -> Void
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        Button(action: action) {
            Label("Add food", systemImage: "plus")
                .font(Theme.Typography.bodySmall)
                .foregroundStyle(Theme.colors(accent).fg3)
                .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Water

/// "Water 1.25 / 2.5 L" with one dot per glass: tap a dot to set the total, − / + one glass,
/// long-press + for an exact amount.
@MainActor
struct WaterRow: View {
    let water: NutritionWater
    let date: LocalDate
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var total: Double? = nil
    @State private var saveTask: Task<Void, Never>? = nil
    @State private var exact = false
    @State private var exactText = ""

    private var shown: Double { total ?? water.totalMl }
    private var glass: Double { max(50, water.glassMl) }

    var body: some View {
        let c = Theme.colors(accent)
        let filled = Int((shown / glass).rounded(.down))
        let goal = water.targetMl.map { Int(($0 / glass).rounded(.up)) } ?? 8
        let count = min(16, max(goal, filled))
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            HStack(alignment: .firstTextBaseline) {
                Text("Water").font(Theme.Typography.title3).foregroundStyle(c.fg1)
                Spacer()
                Text(NutritionFormat.waterProgress(shown, target: water.targetMl, units: model.units))
                    .font(Theme.Typography.numeric)
                    .foregroundStyle(c.fg2)
                    .contentTransition(.numericText())
            }
            HStack(spacing: Theme.Space.xs) {
                stepButton("minus", label: "One glass less") { set(shown - glass) }
                    .disabled(shown <= 0)
                HStack(spacing: 0) {
                    ForEach(0..<count, id: \.self) { i in
                        Button { set(Double(i + 1 == filled ? i : i + 1) * glass) } label: {
                            Circle()
                                .fill(i < filled ? c.fg2 : Color.clear)
                                .overlay(Circle().strokeBorder(i < filled ? Color.clear : c.line2, lineWidth: 1.5))
                                .frame(width: 14, height: 14)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text("\(i + 1) \(i == 0 ? "glass" : "glasses")"))
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityLabel(Text("Glasses of water"))
                stepButton("plus", label: "One more glass") { set(shown + glass) }
                    .simultaneousGesture(LongPressGesture(minimumDuration: 0.5).onEnded { _ in
                        exactText = Format.number(shown)
                        exact = true
                    })
            }
        }
        .padding(.vertical, Theme.Space.xs)
        .sensoryFeedback(.impact(weight: .light), trigger: shown)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("Water, \(Format.number(shown / 1000, decimals: 2, trim: true)) of \(Format.number((water.targetMl ?? 0) / 1000, decimals: 2, trim: true)) litres"))
        .onChange(of: water.totalMl) { _, _ in if saveTask == nil { total = nil } }
        .alert("Water today", isPresented: $exact) {
            TextField("ml", text: $exactText).keyboardType(.numberPad)
            Button("Save") { if let v = Double(exactText.filter(\.isNumber)) { set(v) } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Total in millilitres.")
        }
    }

    private func stepButton(_ symbol: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .foregroundStyle(Theme.colors(accent).fg1)
                .frame(width: 44, height: 44)
                .background(Theme.colors(accent).surface2, in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(label))
    }

    private func set(_ ml: Double) {
        let v = max(0, ml)
        withAnimation(Theme.Motion.snappy) { total = v }
        saveTask?.cancel()
        saveTask = Task {
            try? await Task.sleep(for: .milliseconds(500))
            guard !Task.isCancelled else { return }
            await NutritionWriter(model: model).setWater(date, totalMl: v)
            saveTask = nil
        }
    }
}

// MARK: - Day complete, links

struct DayCompleteRow: View {
    let complete: Bool?
    let set: (Bool?) -> Void
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        Button { set(complete == true ? nil : true) } label: {
            HStack {
                Image(systemName: complete == true ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(complete == true ? c.fg1 : c.fg3)
                    .contentTransition(.symbolEffect(.replace))
                Text(complete == true ? "Day complete" : "Mark day complete").foregroundStyle(c.fg1)
                Spacer()
                if complete == false { Text("Incomplete").font(Theme.Typography.bodySmall).foregroundStyle(c.fg3) }
            }
            .frame(minHeight: 36)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .sensoryFeedback(.success, trigger: complete == true)
        .accessibilityIdentifier("nutrition-day-complete")
    }
}

/// The way into the rest of Nutrition: Trends, Nutrients, Weight, Foods & meals, Targets.
@MainActor
struct DiaryLinks: View {
    let day: NutritionDay
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        Group {
            link("Trends", "chart.bar.xaxis", .nutritionTrends, detail: nil)
            link("Nutrients", "leaf", .nutritionNutrients, detail: nutrientsDetail)
            link("Weight", "scalemass", .weight, detail: nil)
            link("Foods & meals", "books.vertical", .customFoods, detail: nil)
            link("Targets", "target", .nutritionTargets, detail: day.targets?.kcal.map { "\(NutritionFormat.kcal($0)) kcal a day" } ?? "Not set")
        }
    }

    private var nutrientsDetail: String? {
        guard day.entryCount > 0 else { return nil }
        return day.microsCoveragePct < 50 ? "Little data today" : nil
    }

    private func link(_ title: String, _ symbol: String, _ route: Route, detail: String?) -> some View {
        let c = Theme.colors(accent)
        return NavigationLink(value: route) {
            HStack(spacing: Theme.Space.s) {
                Image(systemName: symbol).foregroundStyle(c.fg2).frame(width: 24)
                Text(title).foregroundStyle(c.fg1)
                Spacer()
                if let detail { Text(detail).font(Theme.Typography.bodySmall).foregroundStyle(c.fg3).lineLimit(1) }
            }
        }
        .accessibilityIdentifier("nutrition-link-\(title.lowercased())")
    }
}

// MARK: - Empty / loading

struct EmptyDay: View {
    let date: LocalDate
    let today: LocalDate
    let canCopyYesterday: Bool
    let add: () -> Void
    let copyYesterday: () -> Void
    let copyDay: () -> Void
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        let copy = EmptyDayCopy(date: date, today: today)
        VStack(spacing: Theme.Space.s) {
            Image(systemName: "fork.knife").font(.title2).foregroundStyle(c.fg3)
            Text(copy.title).font(Theme.Typography.title3).foregroundStyle(c.fg1)
            Text(copy.message).font(Theme.Typography.bodySmall).foregroundStyle(c.fg3).multilineTextAlignment(.center)
            Button("Add food", action: add)
                .buttonStyle(PrimaryButtonStyle())
                .padding(.top, Theme.Space.xs)
            if canCopyYesterday {
                Button("Copy yesterday", action: copyYesterday).buttonStyle(.bordered).tint(c.fg1)
            } else if date < today {
                Button("Copy a day\u{2026}", action: copyDay).buttonStyle(.bordered).tint(c.fg1)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, Theme.Space.m)
    }
}

/// Reserved space while the first load runs (ring, bars, meals) so nothing jumps.
struct DiarySkeleton: View {
    @Environment(\.hermesAccent) private var accent

    var body: some View {
        let c = Theme.colors(accent)
        VStack(spacing: Theme.Space.l) {
            VStack(spacing: Theme.Space.l) {
                Circle().stroke(c.surface3, lineWidth: 10).frame(width: 148, height: 148)
                // the macro grid: two rows of two
                Grid(horizontalSpacing: Theme.Space.l, verticalSpacing: Theme.Space.l) {
                    ForEach(0..<2, id: \.self) { _ in
                        GridRow {
                            Capsule().fill(c.surface2).frame(height: 8)
                            Capsule().fill(c.surface2).frame(height: 8)
                        }
                    }
                }
            }
            .padding(Theme.Space.card)
            .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
            ForEach(0..<3, id: \.self) { _ in
                RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous).fill(c.surface1).frame(height: 96)
            }
        }
        .redacted(reason: .placeholder)
        .accessibilityLabel(Text("Loading"))
    }
}

// MARK: - Pickers

/// Tap on the title: a graphical date picker and "Today".
@MainActor
struct DayPickerSheet: View {
    let date: LocalDate
    let today: LocalDate
    let pick: (LocalDate) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.hermesAccent) private var accent
    @State private var selected = Date()

    var body: some View {
        NavigationStack {
            DatePicker("Day", selection: $selected, displayedComponents: .date)
                .datePickerStyle(.graphical)
                .padding(.horizontal)
                .navigationTitle("Choose a day")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Today") { pick(today); dismiss() } }
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { pick(PickerDate.local(selected)); dismiss() } }
                }
                .onAppear { selected = PickerDate.date(date) }
                .onChange(of: selected) { _, v in
                    let d = PickerDate.local(v)
                    if d != date { pick(d); dismiss() }
                }
        }
        .tint(Theme.colors(accent).accentColor)
    }
}

/// Copy to… / Move to… / Copy from another day: a date and a meal ("Same meal" keeps each entry's).
@MainActor
struct DestinationSheet: View {
    let request: DestinationRequest
    let today: LocalDate
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.hermesAccent) private var accent
    @State private var selected = Date()
    @State private var meal: MealSlot? = nil

    var body: some View {
        let c = Theme.colors(accent)
        NavigationStack {
            Form {
                Section {
                    DatePicker(request.kind == .copyFrom ? "Copy from" : "Day", selection: $selected, displayedComponents: .date)
                        .datePickerStyle(.graphical)
                }
                .listRowBackground(c.surface1)
                Section {
                    Picker(request.kind == .copyFrom ? "Into" : "Meal", selection: $meal) {
                        Text("Same meal").tag(MealSlot?.none)
                        ForEach(MealSlot.ordered, id: \.self) { m in Text(m.title).tag(MealSlot?.some(m)) }
                    }
                }
                .listRowBackground(c.surface1)
                Section {
                    Button(action: confirm) { Text(buttonTitle) }
                        .buttonStyle(PrimaryButtonStyle())
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                        .disabled(request.kind == .move && PickerDate.local(selected) == request.from && meal == nil)
                }
            }
            .scrollContentBackground(.hidden)
            .background(c.canvas)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .onAppear {
                selected = PickerDate.date(request.defaultDate)
                meal = request.defaultMeal
            }
        }
    }

    private var title: String {
        switch request.kind {
        case .copy: return "Copy to"
        case .move: return "Move to"
        case .copyFrom: return "Copy from another day"
        }
    }

    private var buttonTitle: String {
        let n = request.count
        switch request.kind {
        case .copy: return n > 0 ? "Copy \(NutritionWriter.items(n))" : "Copy"
        case .move: return n > 0 ? "Move \(NutritionWriter.items(n))" : "Move"
        case .copyFrom: return "Copy to \(NutritionFormat.dayTitle(request.from, today: today).lowercased() == "today" ? "today" : Format.dayMonth(request.from))"
        }
    }

    private func confirm() {
        let picked = PickerDate.local(selected)
        let writer = NutritionWriter(model: model)
        let req = request
        let chosen = meal
        dismiss()
        Task {
            switch req.kind {
            case .copy:
                await writer.copy(req.selection, to: EntryDestination(date: picked, meal: chosen))
            case .move:
                await writer.move(req.selection, to: EntryDestination(date: picked, meal: chosen), from: req.from)
            case .copyFrom:
                await writer.copy(.day(picked), to: EntryDestination(date: req.from, meal: chosen))
            }
        }
    }
}
