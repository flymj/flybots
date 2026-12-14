import Foundation
import CryptoKit
import ImageIO
import UniformTypeIdentifiers
#if canImport(UIKit)
import UIKit
import PhotosUI
import WebKit
#endif

enum QcaAttachmentSelection {
    case file(URL)
    case photo(name: String, data: Data)
}

/// Only a session-scoped handle and display metadata reach JavaScript.
@MainActor
final class QcaAttachment {
    nonisolated static let maxPerDraft = 4
    static let maxPending = 12

    let id = UUID().uuidString.lowercased()
    let sessionId: String
    let region: QcaRegion
    let name: String
    let data: Data
    let imageType: String?
    let uploadType: String
    var fileId: String?
    var mountPath: String?

    init(selection: QcaAttachmentSelection, sessionId: String, region: QcaRegion) throws {
        self.sessionId = sessionId
        self.region = region
        let name: String
        let contents: Data
        switch selection {
        case .file(let url):
            name = url.lastPathComponent
            contents = try Self.readFile(url)
        case .photo(let filename, let bytes):
            name = filename
            contents = bytes
        }
        guard !name.isEmpty, name.utf8.count <= 255,
              !name.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else {
            throw Self.failure("The file name is invalid. Rename the file and select it again.")
        }
        self.name = name
        guard !contents.isEmpty, contents.count <= 8 * 1024 * 1024 else {
            throw Self.failure("Choose a non-empty file up to 8 MiB.")
        }

        let imageType = Self.sniffImage(contents)
        if imageType != nil && contents.count > 3 * 1024 * 1024 {
            throw Self.failure("Choose an image up to 3 MiB.")
        }
        if imageType == nil {
            guard !contents.contains(0), String(data: contents, encoding: .utf8) != nil else {
                throw Self.failure("Choose a UTF-8 text file or a PNG, JPEG, GIF, or WebP image.")
            }
        }
        self.imageType = imageType
        let mime = UTType(filenameExtension: (name as NSString).pathExtension)?.preferredMIMEType ?? ""
        let applicationTypes = ["application/json", "application/xml", "application/javascript", "application/x-yaml", "application/x-toml"]
        uploadType = mime.hasPrefix("text/") || applicationTypes.contains(mime) ? mime : "text/plain"
        data = contents
    }

    func jsObject(previews: QcaImagePreviews?) -> [String: Any] {
        var view: [String: Any] = ["id": id, "name": name, "size": data.count]
        if let image = preview(previews) { view["image"] = image }
        return view
    }

    func preview(_ previews: QcaImagePreviews?) -> [String: Any]? {
        imageType.flatMap { previews?.store(data, mime: $0, region: region) }
    }

    // A stable mount path lets a retry recover a mount after an uncertain response.
    var requestedMountPath: String {
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-")
        let safeName = name.unicodeScalars.map { allowed.contains($0) ? String($0) : "_" }.joined()
        return "/data/workspace/flybots-" + id + "-" + String(safeName.prefix(100))
    }

    nonisolated static func isHandle(_ value: String) -> Bool { UUID(uuidString: value)?.uuidString.lowercased() == value }

    nonisolated static func displayMountNotice(_ text: String) -> String? {
        let prefix = "\n\nFile path: /data/workspace/flybots-"
        guard text.hasPrefix(prefix) else { return nil }
        let resource = text.dropFirst(prefix.count)
        let id = resource.prefix(36)
        let suffix = resource.dropFirst(id.count)
        guard isHandle(String(id)),
              suffix.hasPrefix("-"), QcaIds.matches(String(suffix), "^-[A-Za-z0-9_.-]{1,100}\\z") else { return nil }
        return "\n\nFile: " + suffix.dropFirst()
    }

    nonisolated static func failure(_ message: String) -> QcaFailure {
        QcaFailure(code: "invalid_attachment", message: message, status: 0)
    }

    nonisolated static func readFile(_ url: URL) throws -> Data {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        do {
            let values = try url.resourceValues(forKeys: [.isRegularFileKey])
            guard values.isRegularFile == true else {
                throw Self.failure("Choose a regular text file or image.")
            }
            let file = try FileHandle(forReadingFrom: url)
            defer { try? file.close() }
            return try file.read(upToCount: 8 * 1024 * 1024 + 1) ?? Data()
        } catch let failure as QcaFailure {
            throw failure
        } catch {
            throw Self.failure("Flybots could not read the selected file. Download it in Files and select it again.")
        }
    }

    nonisolated static func sniffImage(_ data: Data) -> String? {
        if data.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) { return "image/png" }
        if data.starts(with: [0xFF, 0xD8, 0xFF]) { return "image/jpeg" }
        if data.starts(with: "GIF87a".utf8) || data.starts(with: "GIF89a".utf8) { return "image/gif" }
        if data.starts(with: "RIFF".utf8) && data.dropFirst(8).starts(with: "WEBP".utf8) { return "image/webp" }
        return nil
    }
}

/// App-private, per-window raster previews. The renderer receives only an
/// opaque handle and dimensions. Cache bytes are never persisted.
final class QcaImagePreviews {
    static let maxImageBytes = 3 * 1024 * 1024
    private static let maxBase64Bytes = (maxImageBytes + 2) / 3 * 4
    private static let maxCacheBytes = 24 * 1024 * 1024
    private static let maxEntries = 128

    private struct Entry {
        let region: QcaRegion
        let png: Data
        let width: Int
        let height: Int

        func metadata(id: String) -> [String: Any] { ["id": id, "width": width, "height": height] }
    }

    // All Swift service calls and WebKit scheme tasks run on the main thread.
    // The lock also protects direct cache lookups if WebKit changes dispatch behavior.
    private let lock = NSLock()
    private let secret = UUID().uuidString
    private var entries: [String: Entry] = [:]
    private var epochs: [QcaRegion: String] = [:]
    private var recency: [String] = []
    private var bytes = 0

    static func isHandle(_ id: String) -> Bool { QcaIds.matches(id, "^[a-f0-9]{64}\\z") }

    func store(source: [String: Any], region: QcaRegion) -> [String: Any]? {
        guard source["type"] as? String == "base64",
              let mime = source["media_type"] as? String,
              let encoded = source["data"] as? String, encoded.utf8.count <= Self.maxBase64Bytes,
              let data = Data(base64Encoded: encoded) else { return nil }
        return store(data, mime: mime, region: region)
    }

    func store(_ data: Data, mime: String, region: QcaRegion) -> [String: Any]? {
        guard data.count <= Self.maxImageBytes, QcaAttachment.sniffImage(data) == mime else { return nil }
        lock.lock()
        defer { lock.unlock() }
        var hash = SHA256()
        hash.update(data: Data((secret + region.rawValue + (epochs[region] ?? "")).utf8))
        hash.update(data: data)
        let id = hash.finalize().map { String(format: "%02x", $0) }.joined()
        if let held = entries[id] {
            touch(id)
            return held.metadata(id: id)
        }
        let options = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, options),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, options) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int,
              width > 0, height > 0, width <= 8_192, height <= 8_192, width * height <= 24_000_000,
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 384,
              ] as CFDictionary) else { return nil }
        let output = NSMutableData()
        guard let writer = CGImageDestinationCreateWithData(output as CFMutableData, UTType.png.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(writer, image, nil)
        guard CGImageDestinationFinalize(writer), output.length <= 1024 * 1024 else { return nil }
        let entry = Entry(region: region, png: output as Data, width: image.width, height: image.height)
        entries[id] = entry
        touch(id)
        bytes += entry.png.count
        while let oldest = recency.first, bytes > Self.maxCacheBytes || recency.count > Self.maxEntries {
            recency.removeFirst()
            bytes -= entries.removeValue(forKey: oldest)?.png.count ?? 0
        }
        return entry.metadata(id: id)
    }

    func png(for id: String) -> Data? {
        lock.lock()
        defer { lock.unlock() }
        guard let entry = entries[id] else { return nil }
        touch(id)
        return entry.png
    }

    func clear(region: QcaRegion) {
        lock.lock()
        defer { lock.unlock() }
        epochs[region] = UUID().uuidString
        recency.removeAll { id in
            guard let entry = entries[id], entry.region == region else { return false }
            entries.removeValue(forKey: id)
            bytes -= entry.png.count
            return true
        }
    }

    private func touch(_ id: String) {
        if let index = recency.firstIndex(of: id) { recency.remove(at: index) }
        recency.append(id)
    }
}

/// Checks the selected SVG is bounded UTF-8 SVG and computes its raster size.
/// WebKit only ever sees it in an image element inside the isolated rasterizer.
final class QcaSVGDocument: NSObject, XMLParserDelegate {
    private(set) var dimensions: (width: Int, height: Int)?
    private var foundRoot = false

    static func size(for data: Data) -> (width: Int, height: Int)? {
        guard !data.isEmpty, data.count <= 512 * 1024,
              let text = String(data: data, encoding: .utf8), !text.contains("\0"),
              text.range(of: "<!DOCTYPE", options: .caseInsensitive) == nil else { return nil }
        let document = QcaSVGDocument()
        let parser = XMLParser(data: data)
        parser.shouldProcessNamespaces = true
        parser.shouldResolveExternalEntities = false
        parser.externalEntityResolvingPolicy = .never
        parser.delegate = document
        return parser.parse() ? document.dimensions : nil
    }

    func parser(_ parser: XMLParser, didStartElement element: String, namespaceURI: String?, qualifiedName: String?, attributes: [String: String]) {
        if element == "script" || element == "foreignObject" || attributes.contains(where: { name, value in
            let local = name.split(separator: ":").last?.lowercased() ?? ""
            return local.hasPrefix("on") || (local == "href" && !value.hasPrefix("#"))
        }) {
            parser.abortParsing()
            return
        }
        if foundRoot { return }
        foundRoot = true
        guard element == "svg", namespaceURI == "http://www.w3.org/2000/svg" || namespaceURI == nil else {
            parser.abortParsing()
            return
        }
        let viewBox = attributes["viewBox"]?.split { $0.isWhitespace || $0 == "," }.compactMap { Double($0) }
        let viewWidth = viewBox?.count == 4 ? viewBox?[2] : nil
        let viewHeight = viewBox?.count == 4 ? viewBox?[3] : nil
        let width = Self.length(attributes["width"]) ?? viewWidth ?? 300
        let height = Self.length(attributes["height"]) ?? viewHeight ?? 150
        guard width.isFinite, height.isFinite, width > 0, height > 0 else { return }
        let scale = 768 / max(width, height)
        let pixelWidth = (width * scale).rounded()
        let pixelHeight = (height * scale).rounded()
        guard pixelWidth.isFinite, pixelHeight.isFinite else { return }
        dimensions = (max(1, Int(pixelWidth)), max(1, Int(pixelHeight)))
    }

    private static func length(_ value: String?) -> Double? {
        guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
        return value.hasSuffix("px") ? Double(value.dropLast(2)) : Double(value)
    }
}

#if canImport(UIKit)
final class QcaImageSchemeHandler: NSObject, WKURLSchemeHandler {
    private let previews: QcaImagePreviews

    init(previews: QcaImagePreviews) { self.previews = previews }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard webView.url?.scheme == "capacitor", webView.url?.host == "localhost",
              task.request.httpMethod == "GET", let url = task.request.url,
              let id = url.path.split(separator: "/").first.map(String.init),
              QcaImagePreviews.isHandle(id), url.absoluteString == "flybots-preview://image/" + id,
              let png = previews.png(for: id),
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
                "Content-Type": "image/png",
                "Content-Length": String(png.count),
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "no-store",
                "Content-Security-Policy": "default-src 'none'; sandbox",
              ]) else {
            task.didFailWithError(URLError(.resourceUnavailable))
            return
        }
        task.didReceive(response)
        task.didReceive(png)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

/// Rasterizes a user-selected SVG as an image in a separate, script-disabled
/// WebKit view. Its CSP allows only the inline image, with no network access.
@MainActor
final class QcaSVGRasterizer: NSObject, WKNavigationDelegate {
    private var view: WKWebView?
    private var navigation: WKNavigation?
    private var continuation: CheckedContinuation<Data, Error>?
    private var timeout: Task<Void, Never>?

    static func prepare(_ selection: QcaAttachmentSelection, in window: UIWindow?) async throws -> QcaAttachmentSelection {
        guard case .file(let url) = selection, url.pathExtension.lowercased() == "svg" else { return selection }
        let bytes = try QcaAttachment.readFile(url)
        guard let size = QcaSVGDocument.size(for: bytes), let window else { throw failure() }
        let data = try await QcaSVGRasterizer().rasterize(bytes, size: size, in: window)
        return .photo(name: url.lastPathComponent, data: data)
    }

    private static func failure() -> QcaFailure {
        QcaAttachment.failure("Flybots could not rasterize this SVG. Choose a self-contained SVG up to 512 KiB, or export a PNG.")
    }

    private func rasterize(_ svg: Data, size: (width: Int, height: Int), in window: UIWindow) async throws -> Data {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        let frame = CGRect(x: 0, y: 0, width: size.width, height: size.height)
        let webView = WKWebView(frame: frame, configuration: configuration)
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.isUserInteractionEnabled = false
        webView.accessibilityElementsHidden = true
        webView.navigationDelegate = self
        window.insertSubview(webView, at: 0)
        view = webView
        let html = """
        <!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
        <style>html,body{margin:0}img{display:block;width:\(size.width)px;height:\(size.height)px;object-fit:contain}</style>
        <img src="data:image/svg+xml;base64,\(svg.base64EncodedString())" alt="">
        """
        return try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation
            navigation = webView.loadHTMLString(html, baseURL: nil)
            timeout = Task { [weak self] in
                try? await Task.sleep(nanoseconds: 6_000_000_000)
                guard !Task.isCancelled else { return }
                self?.finish(.failure(Self.failure()))
            }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.request.url?.absoluteString == "about:blank" ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard navigation == self.navigation else { return }
        let snapshot = WKSnapshotConfiguration()
        snapshot.rect = webView.bounds
        snapshot.snapshotWidth = NSNumber(value: Double(webView.bounds.width))
        webView.takeSnapshot(with: snapshot) { [weak self] image, _ in
            guard let image else { self?.finish(.failure(Self.failure())); return }
            // UIKit's screen scale may exceed 1; explicitly use one pixel per point.
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            let raster = UIGraphicsImageRenderer(size: webView.bounds.size, format: format).pngData { _ in
                image.draw(in: webView.bounds)
            }
            guard raster.count <= QcaImagePreviews.maxImageBytes else { self?.finish(.failure(Self.failure())); return }
            self?.finish(.success(raster))
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish(.failure(Self.failure())) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish(.failure(Self.failure())) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { finish(.failure(Self.failure())) }

    private func finish(_ result: Result<Data, Error>) {
        guard let continuation else { return }
        self.continuation = nil
        timeout?.cancel()
        timeout = nil
        view?.navigationDelegate = nil
        view?.stopLoading()
        view?.removeFromSuperview()
        view = nil
        continuation.resume(with: result)
    }
}

@MainActor
final class QcaAttachmentPicker: NSObject, UIDocumentPickerDelegate, PHPickerViewControllerDelegate {
    private typealias SelectionResult = Result<QcaAttachmentSelection?, QcaFailure>
    private var finish: ((SelectionResult) -> Void)?

    func present(from presenter: UIViewController, photos: Bool, finish: @escaping (Result<QcaAttachmentSelection?, QcaFailure>) -> Void) throws {
        guard self.finish == nil, presenter.viewIfLoaded?.window != nil, presenter.presentedViewController == nil else {
            throw QcaAttachment.failure("The file picker is unavailable. Close any open sheet and try again.")
        }
        self.finish = finish
        let picker: UIViewController
        if photos {
            var configuration = PHPickerConfiguration()
            configuration.filter = .images
            configuration.selectionLimit = 1
            let photos = PHPickerViewController(configuration: configuration)
            photos.delegate = self
            picker = photos
        } else {
            let files = UIDocumentPickerViewController(forOpeningContentTypes: [.data], asCopy: false)
            files.delegate = self
            picker = files
        }
        presenter.present(picker, animated: true)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        complete(.success(urls.first.map(QcaAttachmentSelection.file)))
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        complete(.success(nil))
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let provider = results.first?.itemProvider else { complete(.success(nil)); return }
        let originalName = (provider.suggestedName as NSString?)?.deletingPathExtension ?? "Photo"
        let imageIdentifier = provider.registeredTypeIdentifiers.first { UTType($0)?.conforms(to: .image) == true }
        provider.loadFileRepresentation(forTypeIdentifier: imageIdentifier ?? UTType.image.identifier) { url, _ in
            // The file provider's URL lasts only until this callback returns.
            let jpeg = url.flatMap(Self.photoJPEG)
            Task { @MainActor in
                guard let jpeg else {
                    self.complete(.failure(QcaAttachment.failure("Flybots could not prepare the photo. Try another photo or choose an image from Files.")))
                    return
                }
                self.complete(.success(.photo(name: originalName + ".jpg", data: jpeg)))
            }
        }
    }

    nonisolated private static func photoJPEG(_ url: URL) -> Data? {
        let options = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                       kCGImageSourceCreateThumbnailWithTransform: true,
                       kCGImageSourceThumbnailMaxPixelSize: 2048] as CFDictionary
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { return nil }
        let output = NSMutableData()
        guard let writer = CGImageDestinationCreateWithData(output as CFMutableData, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(writer, image, [kCGImageDestinationLossyCompressionQuality: 0.82] as CFDictionary)
        guard CGImageDestinationFinalize(writer), output.length <= 3 * 1024 * 1024 else { return nil }
        return output as Data
    }

    private func complete(_ result: SelectionResult) {
        let callback = finish
        finish = nil
        callback?(result)
    }
}
#endif
