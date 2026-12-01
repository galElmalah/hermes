import SwiftUI
import CadenceKit

/// Trends → Peaks (web /trends/peaks, phone-sized): best power per duration (rides) or fastest time
/// per distance (runs) for a range against all-time, and for runs the race predictions (Riegel from
/// the range's best efforts, each naming the effort it comes from).
@MainActor
struct PeaksSection: View {
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @State private var sport: Sport = .run
    @State private var period: PeakPeriod = .ninetyDays
    @State private var peaks: [Sport: Remote<PeaksTrend>] = [:]

    private static let sports: [Sport] = [.run, .bike]

    var body: some View {
        let c = Theme.colors(accent)
        let remote = peaks[sport]
        let data = remote?.value
        let range = data?.range(period.rawValue)
        let predictions = sport == .run ? RacePredictionsModel(efforts: range?.efforts ?? [], rangeLabel: period.label, units: model.units) : nil
        CollapsibleSection(.trendsPeaks, title: "Peaks", summary: predictions?.tiles.first.map { "\($0.label) \($0.time)" }) {
            VStack(alignment: .leading, spacing: Theme.Space.m) {
                Picker("Sport", selection: $sport) {
                    ForEach(PeaksSection.sports, id: \.self) { s in Text(s.label).tag(s) }
                }
                .pickerStyle(.segmented)
                Picker("Range", selection: $period) {
                    ForEach(PeakPeriod.allCases) { p in Text(p.label).tag(p) }
                }
                .pickerStyle(.segmented)
                if data == nil && (remote?.isFirstLoad ?? true) {
                    LoadingBlock()
                } else if let predictions {
                    RacePredictionsView(model: predictions)
                }
                if let data, let records = RecordsModel(sport: sport, range: range, other: data.range("all"), today: data.today, units: model.units) {
                    Text(records.description)
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg3)
                    RecordsTable(records: records, bestTitle: period.label, otherTitle: "All-time")
                } else if data != nil {
                    Text("No best efforts recorded in this range.")
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg3)
                }
                NavigationLink(value: Route.athlete(sport: sport)) {
                    HStack(spacing: 2) {
                        Text(sport == .run ? "Running profile and race calculator" : "Power profile and calculator")
                        Image(systemName: "chevron.right").font(.caption2.weight(.semibold))
                    }
                    .font(Theme.Typography.bodySmall)
                }
            }
        }
        .task(id: LoadKey(sport: sport, version: model.dataVersion)) { await load() }
    }

    private struct LoadKey: Hashable {
        var sport: Sport
        var version: Int
    }

    private func load() async {
        guard let client = model.client else { return }
        let s = sport
        let remote = peaks[s] ?? Remote<PeaksTrend>()
        if peaks[s] == nil { peaks[s] = remote }
        let ranges = PeakPeriod.keys
        await remote.load(cached: { client.cached(Endpoints.peaks(sport: s, ranges: ranges)) },
                          fetch: { try await client.peaks(sport: s, ranges: ranges) })
    }
}

/// Four quiet figures (5 km → marathon), each naming the effort it comes from (linked), and the VDOT.
@MainActor
struct RacePredictionsView: View {
    let model: RacePredictionsModel
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let c = Theme.colors(accent)
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            HStack(alignment: .firstTextBaseline) {
                Text("Race predictions")
                    .font(Theme.Typography.body.weight(.semibold))
                    .foregroundStyle(c.fg1)
                Spacer(minLength: Theme.Space.xs)
                Text(model.vdotText)
                    .font(Theme.Typography.caption.monospacedDigit())
                    .foregroundStyle(c.fg3)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: Theme.Space.m, alignment: .topLeading),
                                     count: typeSize.isAccessibilitySize ? 1 : 2),
                      alignment: .leading, spacing: Theme.Space.m) {
                ForEach(model.tiles) { t in
                    NavigationLink(value: Route.activity(id: t.activityId)) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(t.label).font(Theme.Typography.label).foregroundStyle(c.fg3)
                            Text(t.time).font(Theme.Typography.statMedium).foregroundStyle(c.fg1)
                            Text(t.basis)
                                .font(Theme.Typography.caption)
                                .foregroundStyle(c.fg2)
                                .underline(color: c.line3)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("race-prediction-\(t.label)")
                }
            }
            Text(model.description)
                .font(Theme.Typography.caption)
                .foregroundStyle(c.fg3)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(Theme.Space.m)
        .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("race-predictions")
    }
}
