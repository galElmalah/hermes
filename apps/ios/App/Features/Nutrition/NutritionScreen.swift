import SwiftUI
import CadenceKit

/// What the add-food sheet opens with.
struct AddFoodContext: Identifiable, Equatable {
    let id = UUID()
    var date: LocalDate
    var meal: MealSlot
    var scan = false
    var query = ""
    /// "Find a match": the picked food replaces this entry (same date, meal and amount where possible)
    var replacing: FoodEntry? = nil
    var startOnQuickAdd = false
}

/// The entry editor sheet; `review` = opened from the banner ("Looks right · Next").
struct EntryEditorContext: Identifiable, Equatable {
    var id: String { entry.id }
    var entry: FoodEntry
    var review = false
}

/// The copy / move destination sheet.
struct DestinationRequest: Identifiable, Equatable {
    /// copy / move `selection` somewhere; copyFrom: pick the source day, copy into `from`
    enum Kind: Equatable { case copy, move, copyFrom }
    let id = UUID()
    var kind: Kind
    var selection: EntrySelection
    var count: Int
    var from: LocalDate
    var defaultDate: LocalDate
    /// nil = keep each entry's meal ("Same meal")
    var defaultMeal: MealSlot?
}

/// Nutrition (UX spec §2): the food diary for one day. Answers "how much can I still eat today,
/// and is what's logged right?" — the calories ring (the product's one ring), macro bars, the four
/// meals with agent badges and the review flow, water, day complete, and links to Trends,
/// Nutrients, Weight, Foods and Targets. The tab root starts on today; swipe the summary or use
/// the arrows to change day.
@MainActor
struct NutritionScreen: View {
    /// nil on the tab root (today); a pushed diary starts on this day
    var date: LocalDate? = nil

    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown: LocalDate? = nil
    @State private var remote = Remote<NutritionDay>()
    @State private var yesterdayCount = 0
    @State private var adding: AddFoodContext? = nil
    @State private var editing: EntryEditorContext? = nil
    @State private var destination: DestinationRequest? = nil
    @State private var pickingDate = false
    @State private var namingMeal: MealSlot? = nil
    @State private var mealName = ""
    @State private var swipeDirection = 0

    private var day: LocalDate { shown ?? date ?? model.today }

    var body: some View {
        let c = Theme.colors(accent)
        List {
            if remote.isOffline {
                Section { OfflineNotice(storedAt: remote.storedAt) }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 0, leading: Theme.Space.gutter, bottom: 0, trailing: Theme.Space.gutter))
            }
            if let d = remote.value, d.date == day {
                content(d, c)
            } else if remote.failedEmpty {
                Section { FailedBlock(error: remote.error) { Task { await load() } } }
                    .listRowBackground(Color.clear)
            } else {
                Section { DiarySkeleton() }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(Theme.Space.l)
        // the grouped list's default top inset pushes the first meal below the fold
        .contentMargins(.top, Theme.Space.s, for: .scrollContent)
        .screenBackground()
        .navigationTitle(NutritionFormat.dayTitle(day, today: model.today))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbar }
        .refreshable { await load() }
        .task(id: "\(day)|\(model.dataVersion)") { await load() }
        .onChange(of: model.nutritionAddRequest) { _, req in consume(req) }
        .onAppear { consume(model.nutritionAddRequest) }
        .sensoryFeedback(.selection, trigger: day)
        .sheet(item: $adding) { ctx in
            AddFoodSheet(context: ctx)
        }
        .sheet(item: $editing) { ctx in
            EntryEditorSheet(context: ctx, queue: remote.value?.unreviewedEntries ?? []) { entry in
                adding = AddFoodContext(date: entry.date, meal: entry.meal, query: entry.name, replacing: entry)
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
        .sheet(item: $destination) { req in
            DestinationSheet(request: req, today: model.today)
                .presentationDetents([.large])
        }
        .sheet(isPresented: $pickingDate) {
            DayPickerSheet(date: day, today: model.today) { picked in change(to: picked) }
                .presentationDetents([.medium, .large])
        }
        .alert("Save as meal", isPresented: Binding(get: { namingMeal != nil }, set: { if !$0 { namingMeal = nil } })) {
            TextField("Name", text: $mealName)
            Button("Save") { saveMeal() }
            Button("Cancel", role: .cancel) { namingMeal = nil }
        } message: {
            Text("Log the whole meal again in one tap from Add food \u{2192} Meals.")
        }
    }

    // MARK: Content

    @ViewBuilder
    private func content(_ d: NutritionDay, _ c: ThemeColors) -> some View {
        if let banner = ReviewBannerModel(day: d, today: model.today) {
            Section {
                ReviewBannerView(model: banner, review: { startReview(d) }, markAll: { markAllReviewed(d) })
            }
            .listRowBackground(c.surface1)
            .transition(.opacity)
        }
        Section {
            CaloriesHero(day: d, today: model.today, setTarget: { model.push(.nutritionTargets) })
                .contentShape(Rectangle())
                .simultaneousGesture(daySwipe)
                .id(d.date)
                .transition(dayTransition)
        }
        .listRowBackground(c.surface1)

        if d.entryCount == 0 {
            Section {
                EmptyDay(date: d.date, today: model.today, canCopyYesterday: yesterdayCount > 0,
                         add: { openAdd(meal: nil) },
                         copyYesterday: { copyDay(from: d.date.shifted(-1), to: d.date) },
                         copyDay: { destination = DestinationRequest(kind: .copyFrom, selection: .day(d.date.shifted(-1)), count: 0,
                                                                     from: d.date, defaultDate: d.date.shifted(-1), defaultMeal: nil) })
            }
            .listRowBackground(Color.clear)
        } else {
            ForEach(d.meals, id: \.meal) { meal in
                mealSection(meal, d, c)
            }
        }

        Section {
            WaterRow(water: d.water, date: d.date)
        }
        .listRowBackground(c.surface1)

        if d.entryCount > 0 {
            Section {
                DayCompleteRow(complete: d.complete) { value in
                    Task { await NutritionWriter(model: model).setComplete(d.date, value) }
                }
            } footer: {
                Text("Complete days count toward your averages and the energy-balance estimate. Half-logged days don\u{2019}t.")
                    .font(Theme.Typography.caption)
                    .foregroundStyle(c.fg3)
            }
            .listRowBackground(c.surface1)
        }

        Section {
            DiaryLinks(day: d)
        }
        .listRowBackground(c.surface1)
    }

    private func mealSection(_ meal: MealDay, _ d: NutritionDay, _ c: ThemeColors) -> some View {
        Section {
            ForEach(meal.entries) { entry in
                EntryRow(entry: entry)
                    .contentShape(Rectangle())
                    .onTapGesture { editing = EntryEditorContext(entry: entry) }
                    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                        Button(role: .destructive) { delete(entry) } label: { Label("Delete", systemImage: "trash") }
                        Button { move([entry], from: d.date) } label: { Label("Move", systemImage: "arrow.right.circle") }
                            .tint(c.fg3)
                    }
                    .swipeActions(edge: .leading, allowsFullSwipe: true) {
                        if entry.needsReview {
                            Button { review([entry]) } label: { Label("Reviewed", systemImage: "checkmark") }
                                .tint(c.accentColor)
                        } else {
                            Button { copy([entry], from: d.date) } label: { Label("Copy", systemImage: "doc.on.doc") }
                                .tint(c.fg3)
                        }
                    }
                    .contextMenu { entryMenu(entry, d) }
                    .accessibilityAction(named: "Edit") { editing = EntryEditorContext(entry: entry) }
                    .accessibilityAction(named: "Delete") { delete(entry) }
                    .accessibilityAction(named: "Move") { move([entry], from: d.date) }
                    .accessibilityAction(named: "Copy") { copy([entry], from: d.date) }
            }
            AddFoodRow { openAdd(meal: meal.meal) }
        } header: {
            MealHeader(meal: meal) { mealMenu(meal, d) }
        }
        .listRowBackground(c.surface1)
    }

    @ViewBuilder
    private func entryMenu(_ entry: FoodEntry, _ d: NutritionDay) -> some View {
        Button { editing = EntryEditorContext(entry: entry) } label: { Label("Edit", systemImage: "pencil") }
        if entry.needsReview {
            Button { review([entry]) } label: { Label("Mark reviewed", systemImage: "checkmark") }
        }
        Button { copy([entry], from: d.date) } label: { Label("Copy to\u{2026}", systemImage: "doc.on.doc") }
        Button { move([entry], from: d.date) } label: { Label("Move to\u{2026}", systemImage: "arrow.right.circle") }
        Button { duplicate(entry) } label: { Label("Duplicate", systemImage: "plus.square.on.square") }
        if entry.kind == .food {
            Button { adding = AddFoodContext(date: entry.date, meal: entry.meal, query: entry.name, replacing: entry) } label: {
                Label("Replace food\u{2026}", systemImage: "arrow.triangle.2.circlepath")
            }
        }
        Divider()
        Button(role: .destructive) { delete(entry) } label: { Label("Delete", systemImage: "trash") }
    }

    @ViewBuilder
    private func mealMenu(_ meal: MealDay, _ d: NutritionDay) -> some View {
        let ids = meal.entries.map(\.id)
        Button { openAdd(meal: meal.meal) } label: { Label("Add food", systemImage: "plus") }
        Button { adding = AddFoodContext(date: d.date, meal: meal.meal, startOnQuickAdd: true) } label: {
            Label("Quick add", systemImage: "bolt")
        }
        Button { copyMeal(meal.meal, from: d.date.shifted(-1), to: d.date) } label: {
            Label("Copy from yesterday", systemImage: "arrow.uturn.down")
        }
        if !ids.isEmpty {
            Button {
                destination = DestinationRequest(kind: .copy, selection: .day(d.date, meal: meal.meal), count: ids.count,
                                                 from: d.date, defaultDate: d.date.shifted(1), defaultMeal: meal.meal)
            } label: { Label("Copy to\u{2026}", systemImage: "doc.on.doc") }
            Button {
                destination = DestinationRequest(kind: .move, selection: .day(d.date, meal: meal.meal), count: ids.count,
                                                 from: d.date, defaultDate: d.date, defaultMeal: meal.meal)
            } label: { Label("Move to\u{2026}", systemImage: "arrow.right.circle") }
            Button {
                mealName = "\(meal.meal.title), \(Format.dayMonth(d.date))"
                namingMeal = meal.meal
            } label: { Label("Save as meal\u{2026}", systemImage: "square.and.arrow.down") }
            let pending = meal.entries.filter(\.needsReview)
            if !pending.isEmpty {
                Button { review(pending) } label: { Label("Mark all reviewed", systemImage: "checkmark") }
            }
            Divider()
            Button(role: .destructive) {
                Task { await NutritionWriter(model: model).delete(.day(d.date, meal: meal.meal), message: "\(meal.meal.title) cleared") }
                remote.update { $0.removing(ids: Set(ids)) }
            } label: { Label("Clear meal", systemImage: "trash") }
        }
    }

    // MARK: Toolbar

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            HStack(spacing: 2) {
                Button { step(-1) } label: {
                    Image(systemName: "chevron.left").frame(width: 36, height: 36)
                }
                .accessibilityLabel(Text("Previous day"))
                Button { pickingDate = true } label: {
                    Text(NutritionFormat.dayTitle(day, today: model.today))
                        .font(Theme.Typography.title3)
                        .foregroundStyle(Theme.colors(accent).fg1)
                        .contentTransition(.opacity)
                        .frame(minWidth: 96)
                }
                .accessibilityHint(Text("Choose a day"))
                .accessibilityIdentifier("nutrition-date")
                Button { step(1) } label: {
                    Image(systemName: "chevron.right").frame(width: 36, height: 36)
                }
                .accessibilityLabel(Text("Next day"))
            }
            .font(.body.weight(.semibold))
            .foregroundStyle(Theme.colors(accent).fg2)
        }
        ToolbarItem(placement: .topBarLeading) {
            if day != model.today {
                Button("Today") { change(to: model.today) }
            }
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
            dayMenu
            Button { openAdd(meal: nil) } label: { Image(systemName: "plus") }
                .accessibilityLabel(Text("Add food"))
                .accessibilityIdentifier("nutrition-add")
        }
    }

    private var dayMenu: some View {
        Menu {
            if let d = remote.value, d.date == day {
                if d.entryCount > 0 {
                    Button {
                        destination = DestinationRequest(kind: .copy, selection: .day(d.date), count: d.entryCount,
                                                         from: d.date, defaultDate: d.date.shifted(1), defaultMeal: nil)
                    } label: { Label("Copy this day to\u{2026}", systemImage: "doc.on.doc") }
                }
                Button {
                    destination = DestinationRequest(kind: .copyFrom, selection: .day(d.date.shifted(-1)), count: 0,
                                                     from: d.date, defaultDate: d.date.shifted(-1), defaultMeal: nil)
                } label: { Label("Copy from another day\u{2026}", systemImage: "calendar") }
                if yesterdayCount > 0 {
                    Button { copyDay(from: d.date.shifted(-1), to: d.date) } label: {
                        Label("Copy from yesterday", systemImage: "arrow.uturn.down")
                    }
                }
                if d.entryCount > 0 {
                    Button { Task { await NutritionWriter(model: model).setComplete(d.date, d.complete == true ? false : true) } } label: {
                        Label(d.complete == true ? "Mark day incomplete" : "Mark day complete", systemImage: "checkmark.circle")
                    }
                }
                Divider()
            }
            Button { model.push(.nutritionTargets) } label: { Label("Targets", systemImage: "target") }
            Button { model.push(.customFoods) } label: { Label("Foods & meals", systemImage: "books.vertical") }
            if let d = remote.value, d.date == day, d.entryCount > 0 {
                Divider()
                Button(role: .destructive) {
                    Task { await NutritionWriter(model: model).delete(.day(d.date), message: "Day cleared") }
                } label: { Label("Clear day", systemImage: "trash") }
            }
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .accessibilityLabel(Text("Day options"))
    }

    // MARK: Day switching

    private var daySwipe: some Gesture {
        DragGesture(minimumDistance: 24)
            .onEnded { v in
                guard abs(v.translation.width) > 60, abs(v.translation.width) > abs(v.translation.height) * 1.5 else { return }
                step(v.translation.width < 0 ? 1 : -1)
            }
    }

    private var dayTransition: AnyTransition {
        guard !reduceMotion else { return .opacity }
        return .asymmetric(insertion: .move(edge: swipeDirection >= 0 ? .trailing : .leading).combined(with: .opacity),
                           removal: .opacity)
    }

    private func step(_ n: Int) {
        swipeDirection = n
        change(to: day.shifted(n))
    }

    private func change(to newDay: LocalDate) {
        guard newDay != day else { return }
        if swipeDirection == 0 { swipeDirection = newDay > day ? 1 : -1 }
        withAnimation(Theme.Motion.resolved(Theme.Motion.snappy, reduceMotion: reduceMotion)) {
            shown = newDay
        }
    }

    // MARK: Actions

    private func load() async {
        guard let client = model.client else { return }
        let d = day
        if let v = remote.value, v.date != d { remote.reset() }
        async let main: Void = remote.load(cached: { client.cached(Endpoints.nutritionDay(d)) },
                                           fetch: { try await client.nutritionDay(d) })
        async let prev = try? client.nutritionDay(d.shifted(-1))
        _ = await main
        yesterdayCount = await prev?.entryCount ?? 0
    }

    private func consume(_ req: NutritionAddRequest?) {
        guard let req, model.selectedTab == .nutrition, date == nil else { return }
        model.nutritionAddRequest = nil
        if req.date != day { shown = req.date }
        adding = AddFoodContext(date: req.date, meal: req.meal, scan: req.scan)
    }

    private func openAdd(meal: MealSlot?) {
        adding = AddFoodContext(date: day, meal: meal ?? (day == model.today ? NutritionMath.mealForNow() : .breakfast))
    }

    private func delete(_ entry: FoodEntry) {
        withAnimation(Theme.Motion.snappy) { remote.update { $0.removing(ids: [entry.id]) } }
        Task { await NutritionWriter(model: model).delete(.ids([entry.id]), message: "Removed \(entry.name)") }
    }

    private func review(_ entries: [FoodEntry]) {
        let ids = entries.map(\.id)
        withAnimation(Theme.Motion.snappy) { remote.update { $0.markingReviewed(ids: Set(ids)) } }
        Task { await NutritionWriter(model: model).review(ids: ids) }
    }

    private func move(_ entries: [FoodEntry], from: LocalDate) {
        destination = DestinationRequest(kind: .move, selection: .ids(entries.map(\.id)), count: entries.count,
                                         from: from, defaultDate: from, defaultMeal: entries.first?.meal)
    }

    private func copy(_ entries: [FoodEntry], from: LocalDate) {
        destination = DestinationRequest(kind: .copy, selection: .ids(entries.map(\.id)), count: entries.count,
                                         from: from, defaultDate: from.shifted(1), defaultMeal: entries.first?.meal)
    }

    private func duplicate(_ entry: FoodEntry) {
        Task { await NutritionWriter(model: model).copy(.ids([entry.id]), to: EntryDestination(date: entry.date, meal: entry.meal)) }
    }

    private func copyDay(from: LocalDate, to: LocalDate) {
        Task { await NutritionWriter(model: model).copy(.day(from), to: EntryDestination(date: to)) }
    }

    private func copyMeal(_ meal: MealSlot, from: LocalDate, to: LocalDate) {
        Task { await NutritionWriter(model: model).copy(.day(from, meal: meal), to: EntryDestination(date: to, meal: meal)) }
    }

    private func startReview(_ d: NutritionDay) {
        guard let first = d.unreviewedEntries.first else { return }
        editing = EntryEditorContext(entry: first, review: true)
    }

    private func markAllReviewed(_ d: NutritionDay) {
        let ids = d.unreviewedEntries.map(\.id)
        withAnimation(Theme.Motion.smooth) { remote.update { $0.markingReviewed(ids: Set(ids)) } }
        Task { await NutritionWriter(model: model).review(ids: ids) }
    }

    private func saveMeal() {
        guard let meal = namingMeal else { return }
        let name = mealName.trimmingCharacters(in: .whitespacesAndNewlines)
        namingMeal = nil
        guard !name.isEmpty else { return }
        Task { await NutritionWriter(model: model).saveMeal(.day(day, meal: meal), name: name, defaultMeal: meal) }
    }
}

// MARK: - Optimistic edits

extension NutritionDay {
    /// The day without these entries (totals are refreshed by the reload that follows).
    func removing(ids: Set<String>) -> NutritionDay {
        var d = self
        d.meals = meals.map { m in
            var m = m
            m.entries.removeAll { ids.contains($0.id) }
            m.totals = NutritionMath.sum(m.entries.map(\.nutrients))
            return m
        }
        d.totals = NutritionMath.sum(d.meals.map(\.totals))
        d.entryCount = d.meals.reduce(0) { $0 + $1.entries.count }
        d.unreviewedCount = d.unreviewedEntries.count
        if let b = budgetKcal { d.remaining.kcal = b - (d.totals.kcal ?? 0) }
        return d
    }

    func markingReviewed(ids: Set<String>) -> NutritionDay {
        var d = self
        let now = Instant.string(Date())
        d.meals = meals.map { m in
            var m = m
            m.entries = m.entries.map { e in
                var e = e
                if ids.contains(e.id) && e.reviewedAt == nil { e.reviewedAt = now }
                return e
            }
            return m
        }
        d.unreviewedCount = d.unreviewedEntries.count
        return d
    }
}
