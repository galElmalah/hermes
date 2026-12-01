import Foundation

/// A downloaded file (GPX export): the bytes and the server's file name.
public struct DownloadedFile: Hashable, Sendable {
    public var data: Data
    /// from `Content-Disposition: attachment; filename="…"`
    public var filename: String?
    public var contentType: String?

    public init(data: Data, filename: String?, contentType: String? = nil) {
        self.data = data
        self.filename = filename
        self.contentType = contentType
    }

    /// `attachment; filename="2026-11-12 Cruise intervals 4x8.gpx"` → the name (path separators removed).
    public static func filename(contentDisposition: String?) -> String? {
        guard let cd = contentDisposition, let r = cd.range(of: "filename=") else { return nil }
        var name = String(cd[r.upperBound...])
        if let semi = name.firstIndex(of: ";") { name = String(name[..<semi]) }
        name = name.trimmingCharacters(in: CharacterSet(charactersIn: "\" ")).replacingOccurrences(of: "/", with: "-")
        return name.isEmpty ? nil : name
    }
}
