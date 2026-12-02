import SwiftUI
import CadenceKit

/// Settings → Time zone: the account's zone decides what "today" is, week boundaries and session
/// times on every device. This iPhone's zone first, then every zone by offset; search by city,
/// region or offset. Tapping one saves it and goes back.
@MainActor
struct TimeZoneScreen: View {
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var searching = false
    /// a zone was picked while searching: go back once the search has closed
    @State private var leaving = false
    @State private var options: [TimeZoneOption] = []

    var body: some View {
        let c = Theme.colors(accent)
        let current = model.settings?.timezone ?? ""
        let device = TimeZone.current.identifier
        let shown = TimeZoneList.filter(options, query: query)
        List {
            if query.isEmpty, let d = TimeZoneList.option(device) {
                Section("This iPhone") {
                    row(d, selected: d.identifier == current, c)
                }
                .listRowBackground(c.surface1)
            }
            Section(query.isEmpty ? "All time zones" : "") {
                ForEach(shown) { o in row(o, selected: o.identifier == current, c) }
            }
            .listRowBackground(c.surface1)
        }
        .overlay {
            if !query.isEmpty && shown.isEmpty {
                ContentUnavailableView.search(text: query)
            }
        }
        .listStyle(.insetGrouped)
        .screenBackground()
        .searchable(text: $query, isPresented: $searching, placement: .navigationBarDrawer(displayMode: .always), prompt: "City, region or GMT+2")
        .navigationTitle("Time zone")
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: searching) { _, now in
            if !now && leaving {
                leaving = false
                dismiss()
            }
        }
        .task { options = TimeZoneList.all(including: [current]) }
    }

    private func row(_ o: TimeZoneOption, selected: Bool, _ c: ThemeColors) -> some View {
        Button {
            if !selected { model.setTimeZone(o.identifier) }
            // close the search first, or its field and keyboard stay on the screen we go back to
            if searching {
                leaving = true
                query = ""
                searching = false
            } else {
                dismiss()
            }
        } label: {
            HStack(spacing: Theme.Space.s) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(o.city).foregroundStyle(c.fg1)
                    if !o.region.isEmpty {
                        Text(o.region)
                            .font(Theme.Typography.caption)
                            .foregroundStyle(c.fg3)
                    }
                }
                Spacer(minLength: Theme.Space.s)
                Text(o.offset)
                    .font(Theme.Typography.bodySmall)
                    .monospacedDigit()
                    .foregroundStyle(c.fg3)
                Image(systemName: "checkmark")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(c.accentInk)
                    .opacity(selected ? 1 : 0)
                    .accessibilityHidden(true)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("tz-\(o.identifier)")
    }
}
