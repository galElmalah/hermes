import Foundation

// Editable state behind the nutrition forms (serving picker, quick add, custom food, targets).
// Pure values: the screens bind text fields to them; tests check the maths and the request bodies.

// MARK: - Serving picker

/// Amount + unit for a food, with a live nutrient preview.
public struct ServingDraft: Equatable, Sendable {
    public var food: FoodSnapshotLike
    public var quantityText: String
    public var unit: String

    public init(food: PortionSource, quantity: Double? = nil, unit: String? = nil) {
        self.food = FoodSnapshotLike(food)
        let p = (quantity != nil && unit != nil && NutritionMath.isValid(food, unit: unit!)) ? (quantity!, unit!) : NutritionMath.defaultPortion(food)
        self.quantityText = Format.number(p.0, decimals: 2, trim: true).replacingOccurrences(of: ",", with: "")
        self.unit = p.1
    }

    public var quantity: Double? { NutritionMath.parseAmount(quantityText) }

    /// nil while the amount is not a positive number.
    public var portion: (grams: Double?, nutrients: Nutrients)? {
        guard let q = quantity else { return nil }
        return NutritionMath.portion(food, quantity: q, unit: unit)
    }

    public var nutrients: Nutrients? { portion?.nutrients }
    public var isValid: Bool { portion != nil }

    /// The food's servings first, then the weight units it accepts (ml only with a density).
    public var unitOptions: [String] {
        var out = food.servings.map(\.label)
        if food.servingOnly == true {
            return out.isEmpty ? ["serving"] : out
        }
        out += ["g", "oz"]
        if food.densityGPerMl != nil { out.append("ml") }
        return out
    }

    /// Serving chips (label → amount 1 of that serving).
    public var servingChips: [FoodServing] { food.servingOnly == true ? [] : food.servings }

    /// One tap on a chip: 1 × that serving.
    public mutating func pick(serving label: String) {
        unit = label
        quantityText = "1"
    }

    /// Switches the unit and converts the amount so the portion stays the same weight
    /// (g whole, oz 0.1, servings to a quarter).
    public mutating func setUnit(_ newUnit: String) {
        guard newUnit != unit else { return }
        defer { unit = newUnit }
        guard let q = quantity, food.servingOnly != true,
              let fromG = NutritionMath.unitGrams(food, unit), let toG = NutritionMath.unitGrams(food, newUnit), toG > 0 else { return }
        let grams = q * fromG
        let lower = newUnit.lowercased()
        let converted: Double
        if lower == "g" || lower == "ml" {
            converted = (grams / toG).rounded()
        } else if lower == "oz" {
            converted = ((grams / toG) * 10).rounded() / 10
        } else {
            converted = max(0.25, ((grams / toG) * 4).rounded() / 4)
        }
        quantityText = Format.number(converted, decimals: 2, trim: true).replacingOccurrences(of: ",", with: "")
    }

    /// The `foodId` item to log.
    public func item(foodId: String) -> FoodItemInput? {
        guard let q = quantity, isValid else { return nil }
        return FoodItemInput(foodId: foodId, quantity: q, unit: unit)
    }

    /// The patch for an existing entry (nil when amount and unit are unchanged or invalid).
    public func patch(for entry: FoodEntry) -> FoodEntryPatch? {
        guard let q = quantity, isValid else { return nil }
        if abs(q - entry.quantity) < 0.0001 && unit == entry.unit { return nil }
        return FoodEntryPatch(quantity: q, unit: unit)
    }
}

/// A value copy of the portion fields of a `Food` / `FoodSnapshot` (so drafts stay `Equatable`).
public struct FoodSnapshotLike: PortionSource, Equatable, Sendable {
    public var per100g: Nutrients
    public var servings: [FoodServing]
    public var servingOnly: Bool?
    public var densityGPerMl: Double?

    public init(_ f: PortionSource) {
        per100g = f.per100g; servings = f.servings; servingOnly = f.servingOnly; densityGPerMl = f.densityGPerMl
    }
}

// MARK: - Quick add

public struct QuickAddDraft: Equatable, Sendable {
    public var kcalText = ""
    public var proteinText = ""
    public var carbsText = ""
    public var fatText = ""
    public var name = ""

    public init() {}

    /// Seeds an existing quick entry for editing.
    public init(entry: FoodEntry) {
        func t(_ v: Double?) -> String { v.map { Format.number($0, decimals: 1, trim: true).replacingOccurrences(of: ",", with: "") } ?? "" }
        kcalText = t(entry.nutrients.kcal)
        proteinText = t(entry.nutrients.proteinG)
        carbsText = t(entry.nutrients.carbsG)
        fatText = t(entry.nutrients.fatG)
        name = entry.name == "Quick add" ? "" : entry.name
    }

    static func num(_ s: String) -> Double? {
        let t = s.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")
        guard !t.isEmpty, let v = Double(t), v >= 0, v.isFinite else { return nil }
        return v
    }

    public var nutrients: Nutrients {
        Nutrients(kcal: Self.num(kcalText), proteinG: Self.num(proteinText), carbsG: Self.num(carbsText), fatG: Self.num(fatText))
    }

    /// kcal typed, or derived from the macros.
    public var effectiveKcal: Double? {
        if let k = nutrients.kcal { return k }
        let m = NutritionMath.kcalFromMacros(nutrients)
        return m > 0 ? m : nil
    }

    public var isValid: Bool { (effectiveKcal ?? 0) > 0 }

    /// "Macros add up to 342 kcal" when all three macros are filled and differ from kcal by > 10 %.
    public var macroHint: String? {
        let n = nutrients
        guard let k = n.kcal, k > 0, n.proteinG != nil, n.carbsG != nil, n.fatG != nil else { return nil }
        let m = NutritionMath.kcalFromMacros(n)
        guard abs(m - k) / k > 0.1 else { return nil }
        return "Macros add up to \(Format.number(m)) kcal"
    }

    /// "Add 350 kcal"
    public var addTitle: String {
        guard let k = effectiveKcal, k > 0 else { return "Add" }
        return "Add \(Format.number(k)) kcal"
    }

    public var input: QuickItemInput {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return QuickItemInput(name: trimmed.isEmpty ? nil : trimmed, nutrients: nutrients)
    }
}

// MARK: - Custom food

public struct CustomFoodDraft: Equatable, Sendable {
    public enum Field: String, Sendable { case name, kcal, serving, barcode }

    public var name = ""
    public var brand = ""
    public var barcode = ""
    public var servingLabel = "1 serving"
    public var servingGramsText = ""
    public var basis: CustomFoodBasis = .perServing
    public var values: [NutrientKey: String] = [:]

    public init(name: String = "", barcode: String = "") {
        self.name = name
        self.barcode = barcode
    }

    /// Seeds the form from an existing custom food.
    public init(food: Food) {
        name = food.name
        brand = food.brand ?? ""
        barcode = food.barcode ?? ""
        let fmt: (Double) -> String = { Format.number($0, decimals: 1, trim: true).replacingOccurrences(of: ",", with: "") }
        if food.servingOnly == true {
            basis = .perServing
            servingLabel = food.servings.first?.label ?? "1 serving"
            for k in food.per100g.knownKeys { values[k] = fmt(food.per100g[k]!) }
        } else if let s = food.servings.first {
            basis = .perServing
            servingLabel = s.label
            servingGramsText = fmt(s.grams)
            let n = NutritionMath.round(NutritionMath.scale(food.per100g, by: s.grams / 100))
            for k in n.knownKeys { values[k] = fmt(n[k]!) }
        } else {
            basis = .per100g
            for k in food.per100g.knownKeys { values[k] = fmt(food.per100g[k]!) }
        }
    }

    public var servingGrams: Double? { NutritionMath.parseAmount(servingGramsText) }

    public var nutrients: Nutrients {
        var n = Nutrients()
        for (k, text) in values { n[k] = QuickAddDraft.num(text) }
        return n
    }

    /// Inline errors (UX §3.6): name, calories, barcode digits, serving weight when per 100 g needs it.
    public var errors: [Field: String] {
        var e: [Field: String] = [:]
        if name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { e[.name] = "Enter a name" }
        if nutrients.kcal == nil { e[.kcal] = "Enter calories" }
        let code = barcode.trimmingCharacters(in: .whitespaces)
        if !code.isEmpty && (code.count < 6 || code.count > 14 || !code.allSatisfy(\.isNumber)) { e[.barcode] = "Use 6\u{2013}14 digits" }
        if !servingGramsText.trimmingCharacters(in: .whitespaces).isEmpty && servingGrams == nil { e[.serving] = "Enter a serving size" }
        if basis == .perServing && servingLabel.trimmingCharacters(in: .whitespaces).isEmpty { e[.serving] = "Enter a serving size" }
        return e
    }

    public var isValid: Bool { errors.isEmpty }

    public var input: CustomFoodInput {
        func clean(_ s: String) -> String? { let t = s.trimmingCharacters(in: .whitespacesAndNewlines); return t.isEmpty ? nil : t }
        let label = clean(servingLabel)
        let serving: CustomServingInput?
        switch basis {
        case .perServing:
            serving = CustomServingInput(label: label ?? "1 serving", grams: servingGrams)
        case .per100g:
            serving = servingGrams.map { CustomServingInput(label: label ?? "1 serving", grams: $0) }
        }
        return CustomFoodInput(name: clean(name) ?? "", brand: clean(brand), barcode: clean(barcode), basis: basis,
                               nutrients: nutrients, serving: serving)
    }
}

// MARK: - Targets

/// The Targets editor: calories (goal + rate from estimated maintenance, or a fixed number),
/// exercise counting, macros, water. Converts to / from `NutritionTargetsInput`.
public struct TargetsDraft: Equatable, Sendable {
    public enum CalorieMode: String, CaseIterable, Sendable { case fromGoal, fixed }
    public enum Goal: String, CaseIterable, Sendable {
        case lose, maintain, gain
        public var title: String { self == .lose ? "Lose weight" : self == .maintain ? "Maintain" : "Gain" }
    }
    public enum MacroMode: String, CaseIterable, Sendable {
        case perKg, grams, percent
        public var title: String { self == .perKg ? "Per kg" : self == .grams ? "Grams" : "Percent" }
    }

    public var calorieMode: CalorieMode = .fromGoal
    public var goal: Goal = .lose
    /// kg per week, positive (direction comes from `goal`)
    public var rateKg: Double = 0.5
    public var tdeeSource: TdeeSource = .formula
    public var tdeeKcal: Double? = nil
    public var heightCm: Double? = nil
    public var activityFactor: Double = 1.375
    public var fixedKcal: Double? = nil
    public var exerciseAdjust: ExerciseAdjust = .full

    public var macroMode: MacroMode = .perKg
    public var proteinPerKg: Double = 2.0
    public var proteinG: Double? = nil
    public var carbsG: Double? = nil
    public var fatG: Double? = nil
    public var proteinPct: Double = 30
    public var carbsPct: Double = 40
    public var fatPct: Double = 30
    public var fiberG: Double? = 30

    public var waterMl: Double? = 2500
    public var glassMl: Double = 250

    /// Kept as is (micronutrient overrides are edited elsewhere).
    public var micros: [String: NutrientGoal]? = nil
    public var sugarG: Double? = nil
    public var saturatedFatG: Double? = nil
    public var sodiumMg: Double? = nil

    public init() {}

    public init(input: NutritionTargetsInput) {
        if input.mode == .manual {
            calorieMode = .fixed
            fixedKcal = input.kcal
        } else {
            calorieMode = .fromGoal
            fixedKcal = input.kcal
        }
        let rate: Double? = input.ratePerWeekKg ?? input.deficitKcal.map { -$0 * 7 / 7700 }
        if let r = rate {
            if abs(r) < 0.01 { goal = .maintain } else { goal = r < 0 ? .lose : .gain; rateKg = (abs(r) * 100).rounded() / 100 }
        }
        tdeeSource = input.tdeeSource ?? (input.tdeeKcal != nil ? .manual : .formula)
        tdeeKcal = input.tdeeKcal
        heightCm = input.heightCm
        activityFactor = input.activityFactor ?? 1.375
        exerciseAdjust = input.exerciseAdjust ?? .full
        if let pct = input.macroPct, input.proteinG == nil, input.proteinPerKg == nil {
            macroMode = .percent
            proteinPct = pct.proteinPct; carbsPct = pct.carbsPct; fatPct = pct.fatPct
        } else if let pk = input.proteinPerKg {
            macroMode = .perKg
            proteinPerKg = pk
        } else if input.proteinG != nil {
            macroMode = .grams
        }
        proteinG = input.proteinG
        carbsG = input.carbsG
        fatG = input.fatG
        fiberG = input.fiberG
        waterMl = input.waterMl
        glassMl = input.glassMl ?? 250
        micros = input.micros
        sugarG = input.sugarG
        saturatedFatG = input.saturatedFatG
        sodiumMg = input.sodiumMg
    }

    /// Signed kg/week the goal implies (− = lose).
    public var ratePerWeekKg: Double {
        switch goal {
        case .lose: return -rateKg
        case .maintain: return 0
        case .gain: return rateKg
        }
    }

    /// kcal/day deficit the rate implies (+ = deficit).
    public var deficitKcal: Double { (-ratePerWeekKg * 7700 / 7).rounded() }

    /// Faster than ~1 % of body weight a week.
    public func isAggressive(weightKg: Double?) -> Bool {
        guard goal == .lose, let w = weightKg, w > 0 else { return false }
        return rateKg > w * 0.01
    }

    public var input: NutritionTargetsInput {
        var i = NutritionTargetsInput(mode: calorieMode == .fixed ? .manual : .tdee)
        switch calorieMode {
        case .fixed:
            i.kcal = fixedKcal
        case .fromGoal:
            i.ratePerWeekKg = ratePerWeekKg
            i.tdeeSource = tdeeSource
            if tdeeSource == .manual { i.tdeeKcal = tdeeKcal }
            // the fallback when maintenance can't be estimated yet
            i.kcal = fixedKcal
        }
        i.heightCm = heightCm
        i.activityFactor = activityFactor
        i.exerciseAdjust = exerciseAdjust
        switch macroMode {
        case .perKg:
            i.proteinPerKg = proteinPerKg
            i.carbsG = carbsG
            i.fatG = fatG
        case .grams:
            i.proteinG = proteinG
            i.carbsG = carbsG
            i.fatG = fatG
        case .percent:
            i.macroPct = MacroPct(proteinPct: proteinPct, carbsPct: carbsPct, fatPct: fatPct)
        }
        i.fiberG = fiberG
        i.waterMl = waterMl
        i.glassMl = glassMl
        i.micros = micros
        i.sugarG = sugarG
        i.saturatedFatG = saturatedFatG
        i.sodiumMg = sodiumMg
        return i
    }

    /// Percent mode: the three shares should add up to 100.
    public var percentTotal: Double { proteinPct + carbsPct + fatPct }

    /// Why the draft can't be saved yet (the server's ranges), nil when it can. Keeps half-typed
    /// numbers ("21" on the way to 2100) from being sent.
    public var problem: String? {
        func out(_ v: Double?, _ r: ClosedRange<Double>) -> Bool { v.map { !r.contains($0) } ?? false }
        if calorieMode == .fixed {
            guard let k = fixedKcal else { return "Enter daily calories" }
            if !(800...8000).contains(k) { return "Daily calories between 800 and 8,000" }
        }
        if out(fixedKcal, 800...8000) { return "Daily calories between 800 and 8,000" }
        if calorieMode == .fromGoal && tdeeSource == .manual {
            guard let t = tdeeKcal else { return "Enter your maintenance calories" }
            if !(1000...8000).contains(t) { return "Maintenance between 1,000 and 8,000 kcal" }
        }
        if out(heightCm, 120...230) { return "Height between 120 and 230 cm" }
        if out(proteinG, 0...500) || out(carbsG, 0...1500) || out(fatG, 0...400) || out(fiberG, 0...200) { return "Check the macro grams" }
        if out(waterMl, 0...10_000) { return "Water up to 10 L" }
        if !(50...2000).contains(glassMl) { return "Glass size between 50 and 2,000 ml" }
        return nil
    }
}
