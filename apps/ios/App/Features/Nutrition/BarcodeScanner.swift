import SwiftUI
import AVFoundation
import VisionKit
import CadenceKit

/// Barcode scan (UX spec §3.4): VisionKit's DataScannerViewController full screen, a close button,
/// a torch, a neutral guide and "Point at a barcode". The first code found is looked up (custom
/// foods → Open Food Facts → USDA branded, server-side). Found → the serving picker; unknown →
/// "Create it once and it will scan next time". Devices without the scanner (simulator, no Neural
/// Engine) or without camera access get `BarcodeEntrySheet` instead.
@MainActor
struct BarcodeScannerView: View {
    enum Phase: Equatable {
        case scanning
        case lookingUp(String)
        case notFound(String)
        case failed(String)
    }

    static var isSupported: Bool { DataScannerViewController.isSupported }
    /// supported and the camera may be used
    static var isAvailable: Bool { DataScannerViewController.isSupported && DataScannerViewController.isAvailable }

    let onFound: (Food) -> Void
    let onCreate: (String) -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.hermesAccent) private var accent
    @State private var phase: Phase = .scanning
    @State private var torch = false
    @State private var matched = 0

    var body: some View {
        let c = Theme.colors(accent)
        ZStack {
            DataScannerRepresentable(scanning: phase == .scanning) { code in found(code) }
                .ignoresSafeArea()
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(Color.white.opacity(0.7), lineWidth: 1)
                .frame(width: 280, height: 160)
                .accessibilityHidden(true)
            VStack {
                HStack {
                    chromeButton("xmark", label: "Close") { dismiss() }
                    Spacer()
                    if hasTorch {
                        chromeButton(torch ? "flashlight.on.fill" : "flashlight.off.fill", label: "Torch") { toggleTorch() }
                    }
                }
                .padding(.horizontal, Theme.Space.gutter)
                Spacer()
                bottom(c)
                    .padding(.horizontal, Theme.Space.gutter)
                    .padding(.bottom, Theme.Space.l)
            }
        }
        .background(Color.black)
        .sensoryFeedback(.success, trigger: matched)
        .onDisappear { setTorch(false) }
    }

    @ViewBuilder
    private func bottom(_ c: ThemeColors) -> some View {
        switch phase {
        case .scanning:
            Text("Point at a barcode")
                .font(Theme.Typography.bodySmall)
                .foregroundStyle(c.fg1)
                .padding(.horizontal, Theme.Space.m)
                .padding(.vertical, Theme.Space.xs)
                .background(c.surface1, in: Capsule())
        case .lookingUp(let code):
            card(c) {
                HStack(spacing: Theme.Space.s) {
                    ProgressView()
                    Text("Looking up \(code)\u{2026}").foregroundStyle(c.fg1)
                }
            }
        case .notFound(let code):
            card(c) {
                VStack(alignment: .leading, spacing: Theme.Space.s) {
                    Text("No match for \(code)").font(Theme.Typography.title3).foregroundStyle(c.fg1)
                    Text("Create it once and it will scan next time.").font(Theme.Typography.bodySmall).foregroundStyle(c.fg2)
                    HStack {
                        Button("Create food") { onCreate(code); dismiss() }.buttonStyle(PrimaryButtonStyle())
                        Button("Scan again") { phase = .scanning }.buttonStyle(.bordered).tint(c.fg1).frame(minHeight: 50)
                    }
                }
            }
        case .failed(let code):
            card(c) {
                VStack(alignment: .leading, spacing: Theme.Space.s) {
                    Text("Couldn\u{2019}t look this up. Check your connection.").foregroundStyle(c.fg1)
                    HStack {
                        Button("Try again") { lookup(code) }.buttonStyle(.bordered).tint(c.fg1)
                        Button("Scan again") { phase = .scanning }.buttonStyle(.borderless).foregroundStyle(c.fg2)
                    }
                }
            }
        }
    }

    private func card<Content: View>(_ c: ThemeColors, @ViewBuilder _ content: () -> Content) -> some View {
        content()
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Theme.Space.card)
            .background(c.surface1, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
    }

    private func chromeButton(_ symbol: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .foregroundStyle(.white)
                .frame(width: 44, height: 44)
                .background(.ultraThinMaterial, in: Circle())
        }
        .accessibilityLabel(Text(label))
    }

    private func found(_ raw: String) {
        let code = raw.filter(\.isNumber)
        guard phase == .scanning, (6...14).contains(code.count) else { return }
        matched += 1
        lookup(code)
    }

    private func lookup(_ code: String) {
        phase = .lookingUp(code)
        Task {
            guard let client = model.client else { phase = .failed(code); return }
            do {
                let food = try await client.barcode(code)
                onFound(food)
                dismiss()
            } catch let e as APIError {
                if case .server(_, _, let status) = e, status == 404 { phase = .notFound(code) } else { phase = .failed(code) }
            } catch {
                phase = .failed(code)
            }
        }
    }

    private var hasTorch: Bool { AVCaptureDevice.default(for: .video)?.hasTorch ?? false }

    private func toggleTorch() {
        torch.toggle()
        setTorch(torch)
    }

    private func setTorch(_ on: Bool) {
        guard let device = AVCaptureDevice.default(for: .video), device.hasTorch else { return }
        try? device.lockForConfiguration()
        device.torchMode = on ? .on : .off
        device.unlockForConfiguration()
    }
}

/// VisionKit's scanner: EAN-13/8, UPC-E and Code 128, one item at a time, highlighting on.
@MainActor
private struct DataScannerRepresentable: UIViewControllerRepresentable {
    let scanning: Bool
    let onCode: (String) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let vc = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.ean13, .ean8, .upce, .code128])],
                                           qualityLevel: .balanced, recognizesMultipleItems: false,
                                           isHighFrameRateTrackingEnabled: false, isHighlightingEnabled: true)
        vc.delegate = context.coordinator
        return vc
    }

    func updateUIViewController(_ vc: DataScannerViewController, context: Context) {
        context.coordinator.onCode = onCode
        if scanning {
            if !vc.isScanning { try? vc.startScanning() }
        } else if vc.isScanning {
            vc.stopScanning()
        }
    }

    static func dismantleUIViewController(_ vc: DataScannerViewController, coordinator: Coordinator) {
        vc.stopScanning()
    }

    func makeCoordinator() -> Coordinator { Coordinator(onCode: onCode) }

    @MainActor
    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var onCode: (String) -> Void
        init(onCode: @escaping (String) -> Void) { self.onCode = onCode }

        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            for item in addedItems {
                if case .barcode(let b) = item, let v = b.payloadStringValue {
                    onCode(v)
                    return
                }
            }
        }

        func dataScanner(_ dataScanner: DataScannerViewController, didTapOn item: RecognizedItem) {
            if case .barcode(let b) = item, let v = b.payloadStringValue { onCode(v) }
        }
    }
}

/// Fallback without the camera scanner: type the digits (and, when camera access is off, a way to
/// Settings).
@MainActor
struct BarcodeEntrySheet: View {
    let onFound: (Food) -> Void
    let onCreate: (String) -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.hermesAccent) private var accent
    @State private var code = ""
    @State private var state: String? = nil
    @State private var notFound: String? = nil
    @State private var busy = false
    @FocusState private var focused: Bool

    var body: some View {
        let c = Theme.colors(accent)
        NavigationStack {
            Form {
                if BarcodeScannerView.isSupported && !BarcodeScannerView.isAvailable {
                    Section {
                        VStack(alignment: .leading, spacing: Theme.Space.xs) {
                            Text("Camera access is off").font(Theme.Typography.title3).foregroundStyle(c.fg1)
                            Text("Turn it on in Settings to scan barcodes.").font(Theme.Typography.bodySmall).foregroundStyle(c.fg2)
                            Button("Open Settings") {
                                if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                            }
                            .font(Theme.Typography.bodySmall.weight(.semibold))
                        }
                    }
                    .listRowBackground(c.surface1)
                }
                Section {
                    TextField("Barcode digits", text: $code)
                        .keyboardType(.numberPad)
                        .font(Theme.Typography.statMedium)
                        .focused($focused)
                        .accessibilityIdentifier("barcode-entry")
                } footer: {
                    Text(footer).foregroundStyle(c.fg3)
                }
                .listRowBackground(c.surface1)
                if let code = notFound {
                    Section {
                        Button("Create food with \(code)") { onCreate(code); dismiss() }
                    }
                    .listRowBackground(c.surface1)
                }
            }
            .scrollContentBackground(.hidden)
            .background(c.canvas)
            .navigationTitle("Enter barcode")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Looking up\u{2026}" : "Look up") { lookup() }
                        .disabled(!(6...14).contains(code.filter(\.isNumber).count) || busy)
                }
            }
            .onAppear { focused = true }
        }
    }

    private var footer: String {
        if let state { return state }
        return BarcodeScannerView.isSupported ? "The digits under the bars, 6\u{2013}14 of them." : "This device can\u{2019}t scan with the camera. Type the digits under the bars."
    }

    private func lookup() {
        let digits = code.filter(\.isNumber)
        busy = true
        notFound = nil
        state = nil
        Task {
            defer { busy = false }
            guard let client = model.client else { return }
            do {
                let food = try await client.barcode(digits)
                onFound(food)
                dismiss()
            } catch let e as APIError {
                if case .server(_, _, let status) = e, status == 404 {
                    state = "No match for \(digits). Create it once and it will scan next time."
                    notFound = digits
                } else {
                    state = "Couldn\u{2019}t look this up. Check your connection."
                }
            } catch {}
        }
    }
}
