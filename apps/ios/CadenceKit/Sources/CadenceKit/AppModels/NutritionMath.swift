import Foundation

// Nutrition maths mirrored from packages/core/src/metrics/nutrition.ts (portion, unitGrams,
// defaultPortion, validUnits, scale/sum, kcal from macros) so the serving picker can preview a
// portion live, offline, exactly as the server will store it. Plus nutrient metadata for display.

// MARK: - Nutrient keys

public enum NutrientUnit: String, Sendable {
    case kcal, g, mg, ug = "µg"
}

public enum NutrientGroup: String, Sendable {
    case energy, macro, fat, mineral, vitamin, other
}

/// Every nutrient, in the server's `NUTRIENT_KEYS` order, with display metadata (NUTRIENT_META).
public enum NutrientKey: String, CaseIterable, Sendable, Identifiable {
    case kcal, proteinG, carbsG, fatG, fiberG, sugarG
    case saturatedFatG, transFatG, monoFatG, polyFatG, cholesterolMg
    case sodiumMg, potassiumMg, calciumMg, ironMg, magnesiumMg, zincMg
    case vitaminAUg, vitaminCMg, vitaminDUg, vitaminEMg, vitaminKUg, vitaminB6Mg, vitaminB12Ug, folateUg
    case caffeineMg, alcoholG

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .kcal: return "Calories"
        case .proteinG: return "Protein"
        case .carbsG: return "Carbs"
        case .fatG: return "Fat"
        case .fiberG: return "Fiber"
        case .sugarG: return "Sugar"
        case .saturatedFatG: return "Saturated fat"
        case .transFatG: return "Trans fat"
        case .monoFatG: return "Monounsaturated fat"
        case .polyFatG: return "Polyunsaturated fat"
        case .cholesterolMg: return "Cholesterol"
        case .sodiumMg: return "Sodium"
        case .potassiumMg: return "Potassium"
        case .calciumMg: return "Calcium"
        case .ironMg: return "Iron"
        case .magnesiumMg: return "Magnesium"
        case .zincMg: return "Zinc"
        case .vitaminAUg: return "Vitamin A"
        case .vitaminCMg: return "Vitamin C"
        case .vitaminDUg: return "Vitamin D"
        case .vitaminEMg: return "Vitamin E"
        case .vitaminKUg: return "Vitamin K"
        case .vitaminB6Mg: return "Vitamin B6"
        case .vitaminB12Ug: return "Vitamin B12"
        case .folateUg: return "Folate"
        case .caffeineMg: return "Caffeine"
        case .alcoholG: return "Alcohol"
        }
    }

    public var unit: NutrientUnit {
        let r = rawValue
        if self == .kcal { return .kcal }
        if r.hasSuffix("Mg") { return .mg }
        if r.hasSuffix("Ug") { return .ug }
        return .g
    }

    public var group: NutrientGroup {
        switch self {
        case .kcal: return .energy
        case .proteinG, .carbsG, .fatG, .fiberG, .sugarG: return .macro
        case .saturatedFatG, .transFatG, .monoFatG, .polyFatG, .cholesterolMg: return .fat
        case .sodiumMg, .potassiumMg, .calciumMg, .ironMg, .magnesiumMg, .zincMg: return .mineral
        case .vitaminAUg, .vitaminCMg, .vitaminDUg, .vitaminEMg, .vitaminKUg, .vitaminB6Mg, .vitaminB12Ug, .folateUg: return .vitamin
        case .caffeineMg, .alcoholG: return .other
        }
    }

    /// Default "aim for" (FDA Daily Value), as on the server.
    public var dailyValue: Double? {
        switch self {
        case .proteinG: return 50
        case .carbsG: return 275
        case .fatG: return 78
        case .fiberG: return 28
        case .potassiumMg: return 4700
        case .calciumMg: return 1300
        case .ironMg: return 18
        case .magnesiumMg: return 420
        case .zincMg: return 11
        case .vitaminAUg: return 900
        case .vitaminCMg: return 90
        case .vitaminDUg: return 20
        case .vitaminEMg: return 15
        case .vitaminKUg: return 120
        case .vitaminB6Mg: return 1.7
        case .vitaminB12Ug: return 2.4
        case .folateUg: return 400
        default: return nil
        }
    }

    /// Keys shown first in the custom-food form's "More nutrients" (UX §3.6).
    public static let commonMicros: [NutrientKey] = [.fiberG, .sugarG, .saturatedFatG, .transFatG, .cholesterolMg,
                                                     .sodiumMg, .potassiumMg, .calciumMg, .ironMg, .vitaminDUg]
    /// Everything except energy and the three macros.
    public static let micros: [NutrientKey] = allCases.filter { ![.kcal, .proteinG, .carbsG, .fatG].contains($0) }
}

extension Nutrients {
    public subscript(key: NutrientKey) -> Double? {
        get {
            switch key {
            case .kcal: return kcal
            case .proteinG: return proteinG
            case .carbsG: return carbsG
            case .fatG: return fatG
            case .fiberG: return fiberG
            case .sugarG: return sugarG
            case .saturatedFatG: return saturatedFatG
            case .transFatG: return transFatG
            case .monoFatG: return monoFatG
            case .polyFatG: return polyFatG
            case .cholesterolMg: return cholesterolMg
            case .sodiumMg: return sodiumMg
            case .potassiumMg: return potassiumMg
            case .calciumMg: return calciumMg
            case .ironMg: return ironMg
            case .magnesiumMg: return magnesiumMg
            case .zincMg: return zincMg
            case .vitaminAUg: return vitaminAUg
            case .vitaminCMg: return vitaminCMg
            case .vitaminDUg: return vitaminDUg
            case .vitaminEMg: return vitaminEMg
            case .vitaminKUg: return vitaminKUg
            case .vitaminB6Mg: return vitaminB6Mg
            case .vitaminB12Ug: return vitaminB12Ug
            case .folateUg: return folateUg
            case .caffeineMg: return caffeineMg
            case .alcoholG: return alcoholG
            }
        }
        set {
            switch key {
            case .kcal: kcal = newValue
            case .proteinG: proteinG = newValue
            case .carbsG: carbsG = newValue
            case .fatG: fatG = newValue
            case .fiberG: fiberG = newValue
            case .sugarG: sugarG = newValue
            case .saturatedFatG: saturatedFatG = newValue
            case .transFatG: transFatG = newValue
            case .monoFatG: monoFatG = newValue
            case .polyFatG: polyFatG = newValue
            case .cholesterolMg: cholesterolMg = newValue
            case .sodiumMg: sodiumMg = newValue
            case .potassiumMg: potassiumMg = newValue
            case .calciumMg: calciumMg = newValue
            case .ironMg: ironMg = newValue
            case .magnesiumMg: magnesiumMg = newValue
            case .zincMg: zincMg = newValue
            case .vitaminAUg: vitaminAUg = newValue
            case .vitaminCMg: vitaminCMg = newValue
            case .vitaminDUg: vitaminDUg = newValue
            case .vitaminEMg: vitaminEMg = newValue
            case .vitaminKUg: vitaminKUg = newValue
            case .vitaminB6Mg: vitaminB6Mg = newValue
            case .vitaminB12Ug: vitaminB12Ug = newValue
            case .folateUg: folateUg = newValue
            case .caffeineMg: caffeineMg = newValue
            case .alcoholG: alcoholG = newValue
            }
        }
    }

    /// Keys with a value, in display order.
    public var knownKeys: [NutrientKey] { NutrientKey.allCases.filter { self[$0] != nil } }

    /// How many vitamins/minerals are known.
    public var microCount: Int { NutrientKey.allCases.filter { ($0.group == .vitamin || $0.group == .mineral) && self[$0] != nil }.count }

    public var isEmpty: Bool { knownKeys.isEmpty }
}

// MARK: - Portions

/// Anything a portion can be computed from (a `Food`, or an entry's `FoodSnapshot`).
public protocol PortionSource {
    var per100g: Nutrients { get }
    var servings: [FoodServing] { get }
    var servingOnly: Bool? { get }
    var densityGPerMl: Double? { get }
}

extension Food: PortionSource {}
extension FoodSnapshot: PortionSource {}

public enum NutritionMath {
    public static let ozGrams = 28.349523125
    public static let lbGrams = 453.59237
    public static let kcalPerG = (protein: 4.0, carbs: 4.0, fat: 9.0, alcohol: 7.0)
    static let fixedUnits: [String: Double] = ["g": 1, "gram": 1, "grams": 1, "ml": 1, "kg": 1000, "oz": ozGrams, "lb": lbGrams]

    /// Grams in one `unit` of the food (nil = not a unit of this food).
    public static func unitGrams(_ food: PortionSource, _ unit: String) -> Double? {
        let u = unit.trimmingCharacters(in: .whitespaces).lowercased()
        if u == "ml" { return food.densityGPerMl ?? 1 }
        if let g = fixedUnits[u] { return g }
        if u == "serving" || u == "servings" { return food.servings.first?.grams }
        return food.servings.first { $0.label.trimmingCharacters(in: .whitespaces).lowercased() == u }?.grams
    }

    /// 1 × the first serving, else 100 g.
    public static func defaultPortion(_ food: PortionSource) -> (quantity: Double, unit: String) {
        if let s = food.servings.first { return (1, s.label) }
        return (100, "g")
    }

    /// The portion a one-tap add uses: the last-used one when it is still valid, else the default.
    public static func quickPortion(_ food: Food) -> (quantity: Double, unit: String) {
        if let l = food.lastUsed, l.quantity > 0, isValid(food, unit: l.unit) { return (l.quantity, l.unit) }
        return defaultPortion(food)
    }

    public static func isValid(_ food: PortionSource, unit: String) -> Bool {
        guard unitGrams(food, unit) != nil else { return false }
        if food.servingOnly == true, fixedUnits[unit.trimmingCharacters(in: .whitespaces).lowercased()] != nil { return false }
        return true
    }

    /// Units the server accepts for the food (validUnits).
    public static func validUnits(_ food: PortionSource) -> [String] {
        let labels = food.servings.map(\.label)
        if food.servingOnly == true { return ["serving"] + labels }
        return ["g", "oz", "ml"] + (labels.isEmpty ? [] : ["serving"] + labels)
    }

    /// Grams and nutrients for `quantity × unit`, rounded like the server (kcal whole, rest 1 dp).
    /// nil for an invalid unit or quantity. `grams` is nil for servingOnly foods.
    public static func portion(_ food: PortionSource, quantity: Double, unit: String) -> (grams: Double?, nutrients: Nutrients)? {
        guard quantity > 0, quantity.isFinite, isValid(food, unit: unit), let per = unitGrams(food, unit) else { return nil }
        let grams = quantity * per
        let n = round(scale(food.per100g, by: grams / 100))
        return (food.servingOnly == true ? nil : roundTo(grams, 1), n)
    }

    public static func scale(_ n: Nutrients, by factor: Double) -> Nutrients {
        var out = Nutrients()
        for k in NutrientKey.allCases { if let v = n[k] { out[k] = v * factor } }
        return out
    }

    /// Sum; a key is present when any input has it.
    public static func sum(_ list: [Nutrients]) -> Nutrients {
        var out = Nutrients()
        for n in list {
            for k in NutrientKey.allCases { if let v = n[k] { out[k] = (out[k] ?? 0) + v } }
        }
        return out
    }

    public static func round(_ n: Nutrients) -> Nutrients {
        var out = Nutrients()
        for k in NutrientKey.allCases {
            if let v = n[k], v.isFinite { out[k] = roundTo(max(0, v), k == .kcal ? 0 : 1) }
        }
        return out
    }

    public static func kcalFromMacros(_ n: Nutrients) -> Double {
        (n.proteinG ?? 0) * kcalPerG.protein + (n.carbsG ?? 0) * kcalPerG.carbs + (n.fatG ?? 0) * kcalPerG.fat + (n.alcoholG ?? 0) * kcalPerG.alcohol
    }

    static func roundTo(_ x: Double, _ dp: Int) -> Double {
        let f = pow(10.0, Double(dp))
        return (x * f).rounded(.toNearestOrAwayFromZero) / f
    }

    /// Parses an amount typed by a person: "1.5", "1,5", "1/2", "1 1/2", "½". nil when not a positive number.
    public static func parseAmount(_ text: String) -> Double? {
        var s = text.trimmingCharacters(in: .whitespaces)
        let vulgar: [Character: Double] = ["¼": 0.25, "½": 0.5, "¾": 0.75, "⅓": 1.0 / 3, "⅔": 2.0 / 3, "⅛": 0.125]
        var extra = 0.0
        if let last = s.last, let v = vulgar[last] {
            extra = v
            s = String(s.dropLast()).trimmingCharacters(in: .whitespaces)
            if s.isEmpty { return v }
        }
        s = s.replacingOccurrences(of: ",", with: ".")
        let parts = s.split(separator: " ", omittingEmptySubsequences: true)
        var total = 0.0
        for p in parts {
            if p.contains("/") {
                let f = p.split(separator: "/")
                guard f.count == 2, let a = Double(f[0]), let b = Double(f[1]), b != 0 else { return nil }
                total += a / b
            } else {
                guard let v = Double(p) else { return nil }
                total += v
            }
        }
        if parts.count > 2 { return nil }
        total += extra
        return total > 0 && total.isFinite ? total : nil
    }

    /// The meal that fits the local time (UX §3.1): before 10:30 breakfast, until 15:00 lunch,
    /// until 17:30 snacks, until 21:30 dinner, else snacks.
    public static func mealForTime(hour: Int, minute: Int) -> MealSlot {
        let m = hour * 60 + minute
        switch m {
        case ..<630: return .breakfast
        case ..<900: return .lunch
        case ..<1050: return .snacks
        case ..<1290: return .dinner
        default: return .snacks
        }
    }

    public static func mealForNow(_ date: Date = Date(), calendar: Calendar = .current) -> MealSlot {
        let c = calendar.dateComponents([.hour, .minute], from: date)
        return mealForTime(hour: c.hour ?? 12, minute: c.minute ?? 0)
    }
}
