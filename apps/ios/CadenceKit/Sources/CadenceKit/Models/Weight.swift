import Foundation

// Body weight (routes/weight.ts, domain.ts WeightSummary): daily readings, a smoothed trend that
// ignores day-to-day water swings, the 28-day rate and an optional goal.

public struct WeightPoint: Codable, Hashable, Sendable {
    public var date: LocalDate
    /// the scale reading that day (nil on days without one)
    public var weightKg: Double?
    public var trendKg: Double

    public init(date: LocalDate, weightKg: Double? = nil, trendKg: Double) {
        self.date = date; self.weightKg = weightKg; self.trendKg = trendKg
    }
}

public enum WeightGoalStatus: String, TolerantEnum {
    case reached
    case onTrack = "on_track"
    case behind
    case wrongDirection = "wrong_direction"
    case noData = "no_data"
    case unknown
}

public struct WeightGoalProgress: Codable, Hashable, Sendable {
    public var targetKg: Double
    public var targetDate: LocalDate?
    public var startKg: Double
    public var startDate: LocalDate
    /// trend − target (positive = still to lose when losing)
    public var remainingKg: Double
    /// 0–100 of the way from start to target, by trend
    public var progressPct: Double
    /// kg/week needed from today's trend to hit the target date
    public var requiredRatePerWeekKg: Double?
    /// when the current 28-day rate reaches the target
    public var projectedDate: LocalDate?
    public var status: WeightGoalStatus
}

public struct WeightReading: Codable, Hashable, Sendable {
    public var date: LocalDate
    public var weightKg: Double
}

/// `GET /api/weight?from&to`.
public struct WeightSummary: Codable, Hashable, Sendable {
    public var today: LocalDate
    public var from: LocalDate
    public var to: LocalDate
    public var latest: WeightReading?
    public var trendKg: Double?
    /// trend change over 7 / 28 days
    public var change7dKg: Double?
    public var change28dKg: Double?
    /// least-squares slope of the trend over the last 28 days, kg per week (negative = losing)
    public var ratePerWeekKg: Double?
    /// logged days in range
    public var entries: Int
    public var series: [WeightPoint]
    public var goal: WeightGoalProgress?
}

/// `PUT /api/weight/:date` body: a reading, or null to remove that day's.
public struct WeightLogInput: Codable, Hashable, Sendable {
    public var weightKg: Nullable<Double>
    public init(weightKg: Double?) { self.weightKg = Nullable(weightKg) }
}

public struct WeightLogResult: Codable, Hashable, Sendable {
    public var date: LocalDate
    public var weightKg: Double?
    /// the dated weight threshold (W/kg) moved with this reading
    public var thresholdUpdated: Bool
}

/// `PUT /api/weight/goal` body. Without `startKg` the server starts from today's trend.
public struct WeightGoalInput: Codable, Hashable, Sendable {
    public var targetKg: Double
    public var targetDate: LocalDate?
    public init(targetKg: Double, targetDate: LocalDate? = nil) {
        self.targetKg = targetKg; self.targetDate = targetDate
    }
}
