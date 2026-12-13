import Foundation

// What the diary shows, computed from `NutritionDay` without SwiftUI (UX spec §0.4, §2): number
// formatting, the calories ring, macro bars, entry lines and source copy, the review banner.

// MARK: - Formatting

public enum NutritionFormat {
    /// "1,240" (whole kcal, grouped); "—" when unknown.
    public static func kcal(_ v: Double?) -> String { Format.number(v) }

    /// "92 g" (whole grams).
    public static func grams(_ v: Double?) -> String {
        guard let v else { return Format.placeholder }
        return Format.number(v) + Format.unitSpace + "g"
    }

    /// A nutrient amount with its unit, rounded by size: "8.4 mg", "420 mg", "12 µg", "0.4 g".
    public static func value(_ v: Double?, _ key: NutrientKey) -> String {
        guard let v else { return Format.placeholder }
        return number(v, key) + (key == .kcal ? Format.unitSpace + "kcal" : Format.unitSpace + key.unit.rawValue)
    }

    /// The number alone (same rounding as `value`).
    public static func number(_ v: Double, _ key: NutrientKey) -> String {
        if key == .kcal { return Format.number(v) }
        if v != 0 && abs(v) < 10 { return Format.number(v, decimals: 1, trim: true) }
        return Format.number(v)
    }

    /// Water: "1.25 L" (metric, up to 2 decimals) or "42 fl oz" (imperial).
    public static func water(_ ml: Double?, units: UnitSystem = .metric) -> String {
        guard let ml else { return Format.placeholder }
        if units == .imperial { return Format.number(ml / 29.5735) + Format.unitSpace + "fl oz" }
        return Format.number(ml / 1000, decimals: 2, trim: true) + Format.unitSpace + "L"
    }

    /// "1.25 / 2.5 L" (target optional).
    public static func waterProgress(_ ml: Double, target: Double?, units: UnitSystem = .metric) -> String {
        guard let target else { return water(ml, units: units) }
        if units == .imperial {
            return Format.number(ml / 29.5735) + " / " + water(target, units: units)
        }
        return Format.number(ml / 1000, decimals: 2, trim: true) + " / " + water(target, units: units)
    }

    /// Amount as people say it: "200 g", "1 banana", "2 cups", "1.5 × Tbsp (32 g)", "2 servings".
    public static func amount(quantity: Double, unit: String) -> String {
        let q = Format.number(quantity, decimals: 2, trim: true)
        let u = unit.trimmingCharacters(in: .whitespaces)
        let lower = u.lowercased()
        if ["g", "ml", "oz", "kg", "lb"].contains(lower) { return q + Format.unitSpace + lower }
        if lower == "serving" || lower == "servings" { return q + " " + (quantity == 1 ? "serving" : "servings") }
        if quantity == 1 { return u }
        // "1 cup" → "2 cups"; labels that are not "1 <word>" read "2 × <label>"
        let parts = u.split(separator: " ", maxSplits: 1).map(String.init)
        if parts.count == 2, parts[0] == "1", parts[1].allSatisfy({ $0.isLetter }) {
            return q + " " + (quantity > 1 ? plural(parts[1]) : parts[1])
        }
        return q + " \u{00D7} " + u
    }

    static func plural(_ word: String) -> String {
        let w = word.lowercased()
        if w.hasSuffix("s") || w.hasSuffix("x") || w.hasSuffix("ch") || w.hasSuffix("sh") { return word + "es" }
        if w.hasSuffix("y"), let before = w.dropLast().last, !"aeiou".contains(before) { return String(word.dropLast()) + "ies" }
        return word + "s"
    }

    /// The unit as a picker row: "1 container (150 g)", "g", "oz".
    public static func unitOption(_ unit: String, food: PortionSource) -> String {
        let lower = unit.lowercased()
        if lower == "serving" {
            guard let s = food.servings.first else { return "serving" }
            return food.servingOnly == true ? s.label : "serving: " + s.label
        }
        if ["g", "ml", "oz"].contains(lower) {
            switch lower {
            case "g": return "grams (g)"
            case "oz": return "ounces (oz)"
            default: return "millilitres (ml)"
            }
        }
        if food.servingOnly != true, let g = NutritionMath.unitGrams(food, unit), !unit.contains("(") {
            return unit + " (" + Format.number(g, decimals: 1, trim: true) + Format.unitSpace + "g)"
        }
        return unit
    }

    /// "P 34 · C 52 · F 9 g"
    public static func macroLine(_ n: Nutrients) -> String {
        "P \(Format.number(n.proteinG ?? 0)) \u{00B7} C \(Format.number(n.carbsG ?? 0)) \u{00B7} F \(Format.number(n.fatG ?? 0))\(Format.unitSpace)g"
    }

    /// Local "HH:MM" of an ISO instant.
    public static func localTime(_ iso: IsoInstant, timeZone: TimeZone = .current) -> String? {
        guard let d = Instant.parse(iso) else { return nil }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        let c = cal.dateComponents([.hour, .minute], from: d)
        guard let h = c.hour, let m = c.minute else { return nil }
        return Format.clock(String(format: "%02d:%02d", h, m))
    }

    /// "Today" / "Yesterday" / "Tomorrow" / "Sat 12 Dec".
    public static func dayTitle(_ date: LocalDate, today: LocalDate) -> String {
        guard let d = Day(date), let t = Day(today) else { return date }
        switch t.days(until: d) {
        case 0: return "Today"
        case -1: return "Yesterday"
        case 1: return "Tomorrow"
        default: return Format.dateMedium(date)
        }
    }
}

extension MealSlot {
    public var title: String {
        switch self {
        case .breakfast: return "Breakfast"
        case .lunch: return "Lunch"
        case .dinner: return "Dinner"
        case .snacks, .unknown: return "Snacks"
        }
    }

    public static let ordered: [MealSlot] = [.breakfast, .lunch, .dinner, .snacks]
}

// MARK: - Ring

/// The hero: kcal left of today's budget (target + counted exercise).
public struct CaloriesRingModel: Equatable, Sendable {
    public enum State: Equatable, Sendable { case noTarget, under, over }

    public var state: State
    /// the centre number (remaining, over-run or eaten)
    public var value: Double
    public var label: String
    /// eaten ÷ budget, 0…1
    public var fraction: Double
    /// over-run ÷ budget, 0…1 (second lap)
    public var overFraction: Double
    public var target: Double?
    public var eaten: Double
    public var exercise: Double
    public var budget: Double?

    public init(day: NutritionDay, today: LocalDate) {
        eaten = day.totals.kcal ?? 0
        exercise = day.exercise.countedKcal
        target = day.targets?.kcal
        budget = day.budgetKcal ?? target
        let future = (Day(day.date).map { d in Day(today).map { $0 < d } ?? false }) ?? false
        guard let budget, budget > 0 else {
            state = .noTarget; value = eaten; label = "kcal eaten"; fraction = 0; overFraction = 0
            return
        }
        let remaining = budget - eaten
        fraction = min(1, max(0, eaten / budget))
        if remaining < 0 {
            state = .over; value = -remaining; label = "kcal over"
            overFraction = min(1, -remaining / budget)
        } else {
            state = .under; value = remaining; label = future ? "kcal left to plan" : "kcal left"
            overFraction = 0
        }
    }

    /// "2,100 target − 1,020 food + 160 exercise"
    public var equation: String? {
        guard let target else { return nil }
        var s = "\(Format.number(target)) target \(Format.minus) \(Format.number(eaten)) food"
        if exercise > 0 { s += " + \(Format.number(exercise)) exercise" }
        return s
    }

    public var accessibilityLabel: String {
        switch state {
        case .noTarget:
            return "\(Format.number(eaten)) calories eaten. No target set."
        case .under, .over:
            let head = state == .over ? "\(Format.number(value)) calories over." : "\(Format.number(value)) calories left."
            return head + " Target \(Format.number(target)), eaten \(Format.number(eaten)), exercise \(Format.number(exercise))."
        }
    }
}

// MARK: - Macro bars

public struct MacroBar: Equatable, Sendable, Identifiable {
    public var key: NutrientKey
    public var eaten: Double
    public var target: Double?
    public var id: String { key.rawValue }

    public var fraction: Double { guard let target, target > 0 else { return 0 }; return min(1, eaten / target) }
    /// over the target (protein never counts as "over")
    public var isOver: Bool { guard let target, key != .proteinG else { return false }; return eaten > target }

    /// "92 / 166 g" or "92 g" without a target; " · over" past the target.
    public var valueText: String {
        let e = Format.number(eaten)
        guard let target else { return e + Format.unitSpace + "g" }
        return "\(e) / \(Format.number(target))\(Format.unitSpace)g" + (isOver ? Format.dot + "over" : "")
    }

    public var accessibilityLabel: String {
        guard let target else { return "\(key.label), \(Format.number(eaten)) grams" }
        return "\(key.label), \(Format.number(eaten)) of \(Format.number(target)) grams" + (isOver ? ", over" : "")
    }

    public static func bars(_ day: NutritionDay) -> [MacroBar] {
        let t = day.targets
        return [
            MacroBar(key: .proteinG, eaten: day.totals.proteinG ?? 0, target: t?.proteinG),
            MacroBar(key: .carbsG, eaten: day.totals.carbsG ?? 0, target: t?.carbsG),
            MacroBar(key: .fatG, eaten: day.totals.fatG ?? 0, target: t?.fatG),
            MacroBar(key: .fiberG, eaten: day.totals.fiberG ?? 0, target: t?.fiberG),
        ]
    }
}

// MARK: - Entries

/// The small source glyph after an entry's kcal.
public enum EntryBadge: Equatable, Sendable {
    case none, agentUnreviewed, agentReviewed, barcode
}

extension FoodEntry {
    public var isAgent: Bool { source == .agent }
    public var needsReview: Bool { source == .agent && reviewedAt == nil }

    public var badge: EntryBadge {
        switch source {
        case .agent: return reviewedAt == nil ? .agentUnreviewed : .agentReviewed
        case .barcode: return .barcode
        default: return .none
        }
    }

    public var amountText: String {
        kind == .quick ? "" : NutritionFormat.amount(quantity: quantity, unit: unit)
    }

    /// Row line 2: "200 g · Fage · estimated".
    public var detailLine: String {
        var parts: [String] = []
        if kind == .quick {
            parts.append(quantity == 1 ? "Quick add" : NutritionFormat.amount(quantity: quantity, unit: "serving"))
        } else {
            parts.append(amountText)
        }
        if let brand, !brand.isEmpty { parts.append(brand) }
        if estimated { parts.append("estimated") }
        return parts.joined(separator: Format.dot)
    }

    /// "Logged by Claude Code · 12:41 · not reviewed", "Added by you · 08:12", "Scanned · 08:12".
    public func sourceLine(timeZone: TimeZone = .current) -> String {
        let t = time.map { Format.clock($0) } ?? NutritionFormat.localTime(createdAt, timeZone: timeZone)
        var parts: [String]
        switch source {
        case .agent:
            parts = ["Logged by " + (sourceName ?? "an agent")]
        case .barcode: parts = ["Scanned"]
        case .quickAdd: parts = ["Quick add"]
        case .copy: parts = ["Copied"]
        case .meal: parts = ["From a saved meal"]
        case .manual, .unknown: parts = ["Added by you"]
        }
        if let t { parts.append(t) }
        if source == .agent { parts.append(reviewedAt == nil ? "not reviewed" : "reviewed") }
        return parts.joined(separator: Format.dot)
    }

    /// "Greek yogurt, 2%, 200 grams, 146 calories, Breakfast. Logged by Claude Code, not reviewed."
    public var accessibilityLabel: String {
        var s = name
        if kind != .quick {
            let a = amountText.replacingOccurrences(of: Format.unitSpace + "g", with: " grams")
                .replacingOccurrences(of: Format.unitSpace + "ml", with: " millilitres")
            s += ", " + a
        }
        s += ", \(Format.number(nutrients.kcal ?? 0)) calories, \(meal.title)."
        if estimated { s += " Estimated." }
        if source == .agent {
            s += " Logged by \(sourceName ?? "an agent"), \(reviewedAt == nil ? "not reviewed" : "reviewed")."
        } else if source == .barcode {
            s += " Scanned barcode."
        }
        return s
    }
}

extension NutritionDay {
    public var allEntries: [FoodEntry] { meals.flatMap(\.entries) }
    public var unreviewedEntries: [FoodEntry] { allEntries.filter(\.needsReview) }
    public func meal(_ slot: MealSlot) -> MealDay? { meals.first { $0.meal == slot } }
}

// MARK: - Review banner

public struct ReviewBannerModel: Equatable, Sendable {
    public var title: String
    public var message: String

    /// nil when nothing waits for review.
    public init?(day: NutritionDay, today: LocalDate) {
        let pending = day.unreviewedEntries
        guard !pending.isEmpty else { return nil }
        let agentEntries = day.allEntries.filter(\.isAgent)
        let names = Set(agentEntries.compactMap(\.sourceName))
        let who = names.count == 1 ? names.first! : "Agents"
        let n = agentEntries.count
        let when = day.date == today ? "today" : "on " + Format.dayMonth(day.date)
        title = "\(who) logged \(n) \(n == 1 ? "item" : "items") \(when)"
        let estimated = pending.contains(where: \.estimated)
        message = "\(pending.count) not reviewed yet." + (estimated ? " Check the amounts, especially anything marked estimated." : " Check the amounts.")
    }
}

// MARK: - Empty day

public struct EmptyDayCopy: Equatable, Sendable {
    public var title: String
    public var message: String

    public init(date: LocalDate, today: LocalDate) {
        let d = Day(date), t = Day(today)
        let offset = (d != nil && t != nil) ? t!.days(until: d!) : 0
        if offset == 0 {
            title = "Nothing logged yet today"
            message = "Add your first meal, or ask your agent to log it for you."
        } else if offset > 0 {
            title = "Nothing planned for " + Format.dayMonth(date)
            message = "Plan meals ahead to see what\u{2019}s left."
        } else {
            title = "Nothing logged on " + Format.dayMonth(date)
            message = "Fill it in from memory or copy another day."
        }
    }
}
