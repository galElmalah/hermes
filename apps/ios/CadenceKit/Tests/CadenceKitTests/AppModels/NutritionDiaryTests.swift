import XCTest
@testable import CadenceKit

/// Nutrition diary: fixture content, serving maths (mirrors core/metrics/nutrition.ts), drafts,
/// display copy and the request bodies the endpoints build.
final class NutritionDiaryTests: XCTestCase {
    private func json(_ data: Data?) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(data)) as? [String: Any])
    }

    private let banana = Food(id: "usda:173944", source: .usda, sourceDetail: .usdaSr, verified: true, name: "Bananas, raw",
                              per100g: Nutrients(kcal: 89, proteinG: 1.1, carbsG: 22.8, fatG: 0.3),
                              servings: [FoodServing(label: "1 medium", grams: 118), FoodServing(label: "1 large", grams: 136)])
    private let soup = Food(id: "food_1", source: .custom, sourceDetail: .custom, verified: false, name: "Lentil soup",
                            per100g: Nutrients(kcal: 260, proteinG: 14, carbsG: 36, fatG: 6),
                            servings: [FoodServing(label: "1 bowl", grams: 100)], servingOnly: true)

    // MARK: Fixtures

    func testDayFixture() throws {
        let d = try Fixtures.decode(NutritionDay.self, "nutrition_day")
        XCTAssertEqual(d.meals.map(\.meal), MealSlot.ordered)
        XCTAssertEqual(d.entryCount, d.allEntries.count)
        XCTAssertEqual(d.unreviewedCount, d.unreviewedEntries.count)
        XCTAssertGreaterThan(d.unreviewedCount, 0)
        XCTAssertTrue(d.unreviewedEntries.allSatisfy { $0.source == .agent && $0.reviewedAt == nil })
        XCTAssertNotNil(d.targets?.kcal)
        let ring = CaloriesRingModel(day: d, today: d.date)
        XCTAssertEqual(ring.state, .under)
        XCTAssertEqual(ring.value, d.remaining.kcal ?? -1, accuracy: 1)
        let banner = try XCTUnwrap(ReviewBannerModel(day: d, today: d.date))
        XCTAssertTrue(banner.title.hasPrefix("Claude Code logged"), banner.title)
        XCTAssertTrue(banner.title.hasSuffix("today"))
        XCTAssertTrue(banner.message.contains("estimated"))
    }

    func testEntryFixturesCarryProvenance() throws {
        let created = try Fixtures.decode(FoodEntriesResponse.self, "nutrition_entries_create").entries
        XCTAssertEqual(created.count, 2)
        XCTAssertEqual(created[0].kind, .food)
        XCTAssertEqual(created[0].quantity, 2)
        XCTAssertNotNil(created[0].reviewedAt, "app entries are reviewed on creation")
        XCTAssertEqual(created[1].kind, .quick)
        XCTAssertEqual(created[1].source, .quickAdd)
        let moved = try Fixtures.decode(MovedFoodEntries.self, "nutrition_entries_move")
        XCTAssertEqual(moved.entries.first?.meal, .lunch)
        XCTAssertEqual(moved.previous.first?.meal, .breakfast)
        let food = try Fixtures.decode(Food.self, "nutrition_food")
        XCTAssertTrue(food.verified)
        XCTAssertFalse(food.servings.isEmpty)
        let custom = try Fixtures.decode(CustomFoods.self, "nutrition_foods_custom").foods
        XCTAssertTrue(custom.contains { $0.servingOnly == true })
        let targets = try Fixtures.decode(NutritionTargets.self, "nutrition_targets")
        XCTAssertEqual(targets.input?.mode, .tdee)
        XCTAssertNotNil(targets.resolved?.micros["ironMg"]?.target)
    }

    // MARK: Serving maths

    func testPortionMatchesServer() throws {
        // the server's own result for 2 × "1 large" egg, from the fixture
        let created = try Fixtures.decode(FoodEntriesResponse.self, "nutrition_entries_create").entries[0]
        let snapshot = try XCTUnwrap(created.food)
        let p = try XCTUnwrap(NutritionMath.portion(snapshot, quantity: created.quantity, unit: created.unit))
        XCTAssertEqual(p.grams, created.grams)
        XCTAssertEqual(p.nutrients, created.nutrients)
    }

    func testUnitsAndPortions() throws {
        XCTAssertEqual(NutritionMath.unitGrams(banana, "1 LARGE"), 136)
        XCTAssertEqual(NutritionMath.unitGrams(banana, "serving"), 118)
        XCTAssertEqual(NutritionMath.unitGrams(banana, "ml"), 1)
        XCTAssertEqual(NutritionMath.unitGrams(banana, "oz")!, 28.3495, accuracy: 0.001)
        XCTAssertNil(NutritionMath.unitGrams(banana, "cup"))
        let p = try XCTUnwrap(NutritionMath.portion(banana, quantity: 1.5, unit: "1 medium"))
        XCTAssertEqual(p.grams, 177)
        XCTAssertEqual(p.nutrients.kcal, 158) // 89 × 1.77 = 157.53
        XCTAssertEqual(p.nutrients.carbsG, 40.4)
        XCTAssertNil(NutritionMath.portion(banana, quantity: 0, unit: "g"))
        XCTAssertEqual(NutritionMath.validUnits(banana), ["g", "oz", "ml", "serving", "1 medium", "1 large"])
        // serving-only foods refuse weights and have no grams
        XCTAssertNil(NutritionMath.portion(soup, quantity: 100, unit: "g"))
        let s = try XCTUnwrap(NutritionMath.portion(soup, quantity: 2, unit: "1 bowl"))
        XCTAssertNil(s.grams)
        XCTAssertEqual(s.nutrients.kcal, 520)
        XCTAssertEqual(NutritionMath.validUnits(soup), ["serving", "1 bowl"])
    }

    func testQuickPortionUsesLastUsedWhenValid() {
        var f = banana
        XCTAssertEqual(NutritionMath.quickPortion(f).unit, "1 medium")
        f.lastUsed = FoodLastUsed(quantity: 150, unit: "g", meal: "breakfast", date: "2026-12-12")
        XCTAssertEqual(NutritionMath.quickPortion(f).quantity, 150)
        f.lastUsed = FoodLastUsed(quantity: 1, unit: "1 slice", meal: "breakfast", date: "2026-12-12")
        XCTAssertEqual(NutritionMath.quickPortion(f).unit, "1 medium")
        f.servings = []
        f.lastUsed = nil
        XCTAssertEqual(NutritionMath.quickPortion(f).quantity, 100)
        XCTAssertEqual(NutritionMath.quickPortion(f).unit, "g")
    }

    func testParseAmount() {
        XCTAssertEqual(NutritionMath.parseAmount("1.5"), 1.5)
        XCTAssertEqual(NutritionMath.parseAmount("1,5"), 1.5)
        XCTAssertEqual(NutritionMath.parseAmount("1/2"), 0.5)
        XCTAssertEqual(NutritionMath.parseAmount("1 1/2"), 1.5)
        XCTAssertEqual(NutritionMath.parseAmount("½"), 0.5)
        XCTAssertEqual(NutritionMath.parseAmount("2½"), 2.5)
        XCTAssertNil(NutritionMath.parseAmount(""))
        XCTAssertNil(NutritionMath.parseAmount("0"))
        XCTAssertNil(NutritionMath.parseAmount("1/0"))
        XCTAssertNil(NutritionMath.parseAmount("abc"))
    }

    func testMealForTime() {
        XCTAssertEqual(NutritionMath.mealForTime(hour: 7, minute: 0), .breakfast)
        XCTAssertEqual(NutritionMath.mealForTime(hour: 10, minute: 30), .lunch)
        XCTAssertEqual(NutritionMath.mealForTime(hour: 15, minute: 10), .snacks)
        XCTAssertEqual(NutritionMath.mealForTime(hour: 19, minute: 0), .dinner)
        XCTAssertEqual(NutritionMath.mealForTime(hour: 22, minute: 0), .snacks)
    }

    // MARK: Drafts

    func testServingDraftPreviewAndUnitSwitch() throws {
        var d = ServingDraft(food: banana)
        XCTAssertEqual(d.quantityText, "1")
        XCTAssertEqual(d.unit, "1 medium")
        XCTAssertEqual(d.nutrients?.kcal, 105)
        XCTAssertEqual(d.unitOptions, ["1 medium", "1 large", "g", "oz"])
        d.setUnit("g")
        XCTAssertEqual(d.quantityText, "118")
        XCTAssertEqual(d.nutrients?.kcal, 105)
        d.quantityText = "236"
        d.setUnit("1 medium")
        XCTAssertEqual(d.quantityText, "2")
        d.quantityText = "abc"
        XCTAssertFalse(d.isValid)
        XCTAssertNil(d.item(foodId: banana.id))
        d.pick(serving: "1 large")
        XCTAssertEqual(d.item(foodId: banana.id), FoodItemInput(foodId: banana.id, quantity: 1, unit: "1 large"))
        // seeded from the last-used portion
        let seeded = ServingDraft(food: banana, quantity: 150, unit: "g")
        XCTAssertEqual(seeded.quantityText, "150")
        XCTAssertEqual(ServingDraft(food: soup).unitOptions, ["1 bowl"])
    }

    func testServingDraftPatch() throws {
        let entry = try Fixtures.decode(FoodEntriesResponse.self, "nutrition_entries_create").entries[0]
        var d = ServingDraft(food: try XCTUnwrap(entry.food), quantity: entry.quantity, unit: entry.unit)
        XCTAssertNil(d.patch(for: entry))
        d.quantityText = "3"
        XCTAssertEqual(d.patch(for: entry), FoodEntryPatch(quantity: 3, unit: entry.unit))
    }

    func testQuickAddDraft() {
        var q = QuickAddDraft()
        XCTAssertFalse(q.isValid)
        XCTAssertEqual(q.addTitle, "Add")
        q.kcalText = "350"
        XCTAssertTrue(q.isValid)
        XCTAssertEqual(q.addTitle, "Add 350 kcal")
        XCTAssertNil(q.macroHint)
        q.proteinText = "10"; q.carbsText = "40"; q.fatText = "10"   // 40 + 160 + 90 = 290
        XCTAssertEqual(q.macroHint, "Macros add up to 290 kcal")
        q.fatText = "16"                                               // 344, within 10 %
        XCTAssertNil(q.macroHint)
        XCTAssertNil(q.input.name)
        q.name = "  Office cake "
        XCTAssertEqual(q.input.name, "Office cake")
        var m = QuickAddDraft()
        m.proteinText = "20"
        XCTAssertEqual(m.effectiveKcal, 80)
        XCTAssertTrue(m.isValid)
    }

    func testCustomFoodDraft() throws {
        var d = CustomFoodDraft()
        XCTAssertEqual(d.errors[.name], "Enter a name")
        XCTAssertEqual(d.errors[.kcal], "Enter calories")
        d.name = "Protein bar"
        d.values[.kcal] = "199"
        d.values[.proteinG] = "20"
        d.values[.fiberG] = ""            // blank = unknown, not zero
        d.servingLabel = "1 bar"
        d.servingGramsText = "55"
        XCTAssertTrue(d.isValid)
        let input = d.input
        XCTAssertEqual(input.basis, .perServing)
        XCTAssertEqual(input.serving, CustomServingInput(label: "1 bar", grams: 55))
        XCTAssertEqual(input.nutrients.kcal, 199)
        XCTAssertNil(input.nutrients.fiberG)
        XCTAssertNil(input.brand)
        d.barcode = "12ab"
        XCTAssertEqual(d.errors[.barcode], "Use 6\u{2013}14 digits")
        // round trip from a stored food (per-serving values come back)
        let bar = try Fixtures.decode(Food.self, "nutrition_food_barcode")
        let back = CustomFoodDraft(food: bar)
        XCTAssertEqual(back.servingLabel, "1 bar")
        XCTAssertEqual(back.servingGramsText, "55")
        XCTAssertEqual(back.values[.kcal], "199")
        // a serving-only food keeps its values as they are
        let s = CustomFoodDraft(food: soup)
        XCTAssertEqual(s.servingGramsText, "")
        XCTAssertEqual(s.values[.kcal], "260")
        XCTAssertNil(s.input.serving?.grams)
    }

    func testTargetsDraftRoundTrip() throws {
        let t = try Fixtures.decode(NutritionTargets.self, "nutrition_targets")
        let input = try XCTUnwrap(t.input)
        let d = TargetsDraft(input: input)
        XCTAssertEqual(d.calorieMode, .fromGoal)
        XCTAssertEqual(d.goal, .lose)
        XCTAssertEqual(d.rateKg, 0.5)
        XCTAssertEqual(d.deficitKcal, 550)
        XCTAssertEqual(d.macroMode, .perKg)
        XCTAssertEqual(d.proteinPerKg, 2.0)
        let out = d.input
        XCTAssertEqual(out.mode, .tdee)
        XCTAssertEqual(out.ratePerWeekKg, -0.5)
        XCTAssertEqual(out.proteinPerKg, 2.0)
        XCTAssertEqual(out.heightCm, input.heightCm)
        XCTAssertEqual(out.waterMl, input.waterMl)
        var fixed = d
        fixed.calorieMode = .fixed
        fixed.fixedKcal = 2100
        fixed.macroMode = .percent
        XCTAssertEqual(fixed.input.mode, .manual)
        XCTAssertEqual(fixed.input.kcal, 2100)
        XCTAssertNil(fixed.input.ratePerWeekKg)
        XCTAssertNil(fixed.input.proteinPerKg)
        XCTAssertEqual(fixed.input.macroPct, MacroPct(proteinPct: 30, carbsPct: 40, fatPct: 30))
        XCTAssertNil(d.problem)
        var typing = fixed
        typing.fixedKcal = 21
        XCTAssertEqual(typing.problem, "Daily calories between 800 and 8,000")
        typing.fixedKcal = nil
        XCTAssertEqual(typing.problem, "Enter daily calories")
        XCTAssertTrue(d.isAggressive(weightKg: 45))
        XCTAssertFalse(d.isAggressive(weightKg: 82))
    }

    // MARK: Display

    func testFormatting() {
        XCTAssertEqual(NutritionFormat.kcal(1240.4), "1,240")
        XCTAssertEqual(NutritionFormat.value(8.43, .ironMg), "8.4\u{202F}mg")
        XCTAssertEqual(NutritionFormat.value(420.2, .sodiumMg), "420\u{202F}mg")
        XCTAssertEqual(NutritionFormat.value(12, .vitaminDUg), "12\u{202F}µg")
        XCTAssertEqual(NutritionFormat.water(1250), "1.25\u{202F}L")
        XCTAssertEqual(NutritionFormat.waterProgress(1250, target: 2500), "1.25 / 2.5\u{202F}L")
        XCTAssertEqual(NutritionFormat.amount(quantity: 200, unit: "g"), "200\u{202F}g")
        XCTAssertEqual(NutritionFormat.amount(quantity: 1, unit: "1 medium"), "1 medium")
        XCTAssertEqual(NutritionFormat.amount(quantity: 2, unit: "1 cup"), "2 cups")
        XCTAssertEqual(NutritionFormat.amount(quantity: 2, unit: "1 slice"), "2 slices")
        XCTAssertEqual(NutritionFormat.amount(quantity: 2, unit: "1 patty"), "2 patties")
        XCTAssertEqual(NutritionFormat.amount(quantity: 1.5, unit: "2 Tbsp (32 g)"), "1.5 \u{00D7} 2 Tbsp (32 g)")
        XCTAssertEqual(NutritionFormat.amount(quantity: 2, unit: "serving"), "2 servings")
        XCTAssertEqual(NutritionFormat.dayTitle("2026-12-12", today: "2026-12-13"), "Yesterday")
        XCTAssertEqual(NutritionFormat.dayTitle("2026-12-10", today: "2026-12-13"), "Thu 10 Dec")
    }

    func testRingStates() throws {
        var d = try Fixtures.decode(NutritionDay.self, "nutrition_day")
        d.budgetKcal = 1000
        d.totals.kcal = 1180
        d.exercise.countedKcal = 0
        let over = CaloriesRingModel(day: d, today: d.date)
        XCTAssertEqual(over.state, .over)
        XCTAssertEqual(over.value, 180)
        XCTAssertEqual(over.label, "kcal over")
        XCTAssertEqual(over.fraction, 1)
        XCTAssertEqual(over.overFraction, 0.18, accuracy: 0.001)
        XCTAssertTrue(over.accessibilityLabel.hasPrefix("180 calories over."))
        d.targets = nil
        d.budgetKcal = nil
        let none = CaloriesRingModel(day: d, today: d.date)
        XCTAssertEqual(none.state, .noTarget)
        XCTAssertEqual(none.label, "kcal eaten")
        XCTAssertNil(none.equation)
        let future = try Fixtures.decode(NutritionDay.self, "nutrition_day")
        XCTAssertEqual(CaloriesRingModel(day: future, today: "2026-12-01").label, "kcal left to plan")
    }

    func testMacroBars() throws {
        let d = try Fixtures.decode(NutritionDay.self, "nutrition_day")
        let bars = MacroBar.bars(d)
        XCTAssertEqual(bars.map(\.key), [.proteinG, .carbsG, .fatG, .fiberG])
        var protein = bars[0]
        protein.eaten = 200; protein.target = 160
        XCTAssertFalse(protein.isOver, "protein over target is fine")
        var fat = bars[2]
        fat.eaten = 80; fat.target = 66
        XCTAssertTrue(fat.isOver)
        XCTAssertEqual(fat.valueText, "80 / 66\u{202F}g \u{00B7} over")
        fat.target = nil
        XCTAssertEqual(fat.valueText, "80\u{202F}g")
    }

    func testEntryCopy() throws {
        let d = try Fixtures.decode(NutritionDay.self, "nutrition_day")
        let agent = try XCTUnwrap(d.unreviewedEntries.first { $0.estimated })
        XCTAssertEqual(agent.badge, .agentUnreviewed)
        XCTAssertTrue(agent.detailLine.hasSuffix("estimated"))
        XCTAssertTrue(agent.sourceLine(timeZone: TimeZone(identifier: "UTC")!).hasPrefix("Logged by Claude Code \u{00B7} "))
        XCTAssertTrue(agent.sourceLine().hasSuffix("not reviewed"))
        XCTAssertTrue(agent.accessibilityLabel.contains("Logged by Claude Code, not reviewed."))
        let quick = try XCTUnwrap(d.allEntries.first { $0.kind == .quick })
        XCTAssertEqual(quick.detailLine.components(separatedBy: " \u{00B7} ").first, "Quick add")
        XCTAssertEqual(EmptyDayCopy(date: "2026-12-12", today: "2026-12-13").title, "Nothing logged on 12 Dec")
        XCTAssertEqual(EmptyDayCopy(date: "2026-12-14", today: "2026-12-13").title, "Nothing planned for 14 Dec")
    }

    // MARK: Endpoints

    func testEndpointBodies() throws {
        let add = Endpoints.addEntries([FoodEntryInput(item: FoodItemInput(foodId: "usda:1", quantity: 2, unit: "1 large"),
                                                       date: "2026-12-13", meal: .breakfast, barcode: true)])
        XCTAssertEqual(add.method, .post)
        XCTAssertEqual(add.path, "/api/nutrition/entries")
        let entry = try XCTUnwrap((try json(add.body))["entries"] as? [[String: Any]]).first
        XCTAssertEqual(entry?["foodId"] as? String, "usda:1")
        XCTAssertEqual(entry?["source"] as? String, "barcode")
        XCTAssertNil(entry?["quick"])

        let move = Endpoints.moveEntries(.day("2026-12-12", meal: .breakfast), to: EntryDestination(meal: .lunch))
        let mb = try json(move.body)
        XCTAssertEqual((mb["from"] as? [String: Any])?["meal"] as? String, "breakfast")
        XCTAssertEqual((mb["to"] as? [String: Any])?["meal"] as? String, "lunch")
        XCTAssertNil(mb["ids"])

        let patch = Endpoints.patchEntry(id: "fe_1", FoodEntryPatch(meal: .dinner, note: .null, reviewed: true))
        XCTAssertEqual(patch.method, .patch)
        let pb = try json(patch.body)
        XCTAssertEqual(pb["meal"] as? String, "dinner")
        XCTAssertTrue(pb["note"] is NSNull)
        XCTAssertNil(pb["quantity"])

        let complete = Endpoints.setDayComplete("2026-12-13", nil)
        XCTAssertTrue(try json(complete.body)["complete"] is NSNull)

        let search = Endpoints.searchFoods("greek yogurt")
        XCTAssertNil(search.cacheKey, "searches are not cached")
        XCTAssertEqual(search.query.first { $0.name == "q" }?.value, "greek yogurt")
        XCTAssertNil(search.query.first { $0.name == "page" }?.value)

        let water = Endpoints.logWater(date: "2026-12-13", glasses: 1)
        XCTAssertEqual(try json(water.body)["glasses"] as? Double, 1)

        var targets = NutritionTargetsInput(mode: .manual)
        targets.kcal = 2100
        targets.micros = ["sodiumMg": NutrientGoal(max: .null)]
        let tb = try json(Endpoints.putNutritionTargets(targets).body)
        XCTAssertEqual(tb["kcal"] as? Double, 2100)
        XCTAssertTrue(((tb["micros"] as? [String: Any])?["sodiumMg"] as? [String: Any])?["max"] is NSNull)
        XCTAssertNil(tb["proteinG"])
    }
}
