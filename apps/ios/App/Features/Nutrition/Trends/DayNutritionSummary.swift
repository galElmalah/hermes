import SwiftUI
import CadenceKit

/// The Calendar day page's Nutrition section (UX spec §10.2): one line of intake vs target and
/// macros, a neutral bar and "3 to review", opening that day's diary. Empty: "Nothing logged" +
/// Add food. Future days only show when something is planned.
@MainActor
struct DayNutritionSummary: View {
    let date: LocalDate
    var isFuture = false
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var remote = Remote<NutritionDay>()

    var body: some View {
        Group {
            if let day = remote.value, !(isFuture && day.entryCount == 0) {
                section(DayNutritionSummaryModel(day))
            } else {
                Color.clear.frame(height: 0)
            }
        }
        .task(id: model.dataVersion) {
            guard let client = model.client else { return }
            let d = date
            await remote.load(cached: { client.cached(Endpoints.nutritionDay(d)) }, fetch: { try await client.nutritionDay(d) })
        }
    }

    private func section(_ m: DayNutritionSummaryModel) -> some View {
        let c = Theme.colors(accent)
        return ScreenSection("Nutrition", actionTitle: "Open", action: { model.push(.nutritionDay(date)) }) {
            if let line = m.line {
                Button {
                    model.push(.nutritionDay(date))
                } label: {
                    VStack(alignment: .leading, spacing: Theme.Space.xs) {
                        Text(line)
                            .font(Theme.Typography.numeric)
                            .foregroundStyle(c.fg2)
                            .fixedSize(horizontal: false, vertical: true)
                        if let p = m.progress { ThinProgressBar(fraction: p) }
                        if let r = m.reviewText {
                            Text(r)
                                .font(Theme.Typography.caption)
                                .foregroundStyle(c.fg3)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .zoomSource(.nutritionDay(date))
                .accessibilityHint(Text("Opens the food diary"))
                .accessibilityIdentifier("day-nutrition-open")
            } else {
                HStack(spacing: Theme.Space.s) {
                    Text("Nothing logged")
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg3)
                    Button {
                        model.openAddFood(date: date)
                    } label: {
                        Label("Add food", systemImage: "plus")
                            .font(Theme.Typography.bodySmall)
                    }
                    .buttonStyle(.borderless)
                    .foregroundStyle(c.fg2)
                }
            }
        }
    }
}
