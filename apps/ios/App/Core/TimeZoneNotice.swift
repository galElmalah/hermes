import SwiftUI
import CadenceKit

/// Shown on Today when the account's time zone is not this iPhone's: one tap fixes it (saved to the
/// server, so the web app and widgets follow); "Keep" hides it for this pair of zones.
@MainActor
struct TimeZoneNotice: View {
    @Environment(AppModel.self) private var model
    @Environment(\.hermesAccent) private var accent
    @AppStorage("tz.keep") private var kept: String = ""

    var body: some View {
        let c = Theme.colors(accent)
        if let s = model.settings {
            let check = TimeZoneCheck(account: s.timezone, device: TimeZone.current.identifier)
            if check.isMismatch(), kept != check.dismissKey {
                VStack(alignment: .leading, spacing: Theme.Space.s) {
                    Label(check.message, systemImage: "globe")
                        .font(Theme.Typography.bodySmall)
                        .foregroundStyle(c.fg1)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: Theme.Space.s) {
                        Button(check.actionTitle) { model.useDeviceTimeZone() }
                            .buttonStyle(.borderedProminent)
                            .accessibilityIdentifier("tz-use-device")
                        Button("Keep \(TimeZoneCheck.city(check.account))") {
                            withAnimation(Theme.Motion.smooth) { kept = check.dismissKey }
                        }
                        .buttonStyle(.bordered)
                        .accessibilityIdentifier("tz-keep")
                    }
                    .controlSize(.small)
                }
                .padding(Theme.Space.m)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(c.surface1, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("tz-notice")
            }
        }
    }
}
