import Foundation
import QuickLook
import UniformTypeIdentifiers

private func attachmentData(_ content: String) throws -> Data {
    let limit = A2aTaskDelegate.maxResponseBytes
    guard content.utf8.count <= (limit + 2) / 3 * 4, let data = Data(base64Encoded: content), data.count <= limit else {
        throw QcaFailure(code: "invalid_attachment", message: "Invalid attachment. Choose a file up to 8 MiB.", status: 0)
    }
    return data
}

actor A2aArtifactCache {
    private let root: URL

    init(root: URL = URL.cachesDirectory.appendingPathComponent("A2aArtifacts", isDirectory: true)) {
        self.root = root
    }

    func remove(_ bot: String) {
        try? FileManager.default.removeItem(at: root.appendingPathComponent(A2aPin.sha256Hex(Data(bot.utf8))))
    }

    func access(bot: String, run: String, revision: String, content: String?) throws -> [String: Any] {
        guard !run.isEmpty, !revision.isEmpty, run.utf8.count <= 2048, revision.utf8.count <= 2048 else {
            throw QcaFailure(code: "invalid_attachment", message: "Missing attachment reference. Reopen the task.", status: 0)
        }
        let directory = root.appendingPathComponent(A2aPin.sha256Hex(Data(bot.utf8)), isDirectory: true)
        let url = directory.appendingPathComponent(A2aPin.sha256Hex(try JSONEncoder().encode([run, revision])))
        let fm = FileManager.default
        guard let content else {
            guard let data = try? Data(contentsOf: url), data.count <= A2aTaskDelegate.maxResponseBytes else { return [:] }
            try? fm.setAttributes([.modificationDate: Date()], ofItemAtPath: url.path)
            return ["contentBase64": data.base64EncodedString()]
        }
        let data = try attachmentData(content)
        do {
            try fm.createDirectory(at: directory, withIntermediateDirectories: true)
            var options: Data.WritingOptions = [.atomic]
            #if os(iOS)
            options.insert(.completeFileProtection)
            #endif
            try data.write(to: url, options: options)
            let keys: Set<URLResourceKey> = [.contentModificationDateKey, .fileSizeKey]
            let entries = try fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(keys)).map {
                ($0, try $0.resourceValues(forKeys: keys))
            }.sorted { ($0.1.contentModificationDate ?? .distantPast) > ($1.1.contentModificationDate ?? .distantPast) }
            var total = 0
            for (index, entry) in entries.enumerated() {
                total += entry.1.fileSize ?? 0
                if total > 64 * 1024 * 1024 || index >= 256 { try fm.removeItem(at: entry.0) }
            }
        } catch {
            throw QcaFailure(code: "unavailable", message: "Could not cache this attachment. Free device storage and retry.", status: 0)
        }
        return [:]
    }
}

@MainActor
final class A2aFiles: NSObject, UIDocumentPickerDelegate, QLPreviewControllerDataSource, @preconcurrency QLPreviewControllerDelegate {
    let cache = A2aArtifactCache()
    private var selection: CheckedContinuation<[URL], Never>?
    private var preview: NSURL?
    struct Upload: Sendable {
        let bot: String, name: String, mime: String, data: Data
        let handle = UUID().uuidString.lowercased()
        let created = Date()
    }
    private var uploads: [Upload] = []
    private nonisolated static let maxDraftBytes = A2aTaskDelegate.maxResponseBytes

    func remove(_ bot: String) async {
        uploads.removeAll { $0.bot == bot }
        await cache.remove(bot)
    }

    func pick(_ presenter: UIViewController?) async throws -> [URL] {
        guard selection == nil, let presenter, presenter.viewIfLoaded?.window != nil, presenter.presentedViewController == nil else {
            throw QcaAttachment.failure("Close the open sheet and select files again.")
        }
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.data], asCopy: false)
        picker.allowsMultipleSelection = true
        picker.delegate = self
        return await withCheckedContinuation { continuation in
            selection = continuation
            presenter.present(picker, animated: true)
        }
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        selection?.resume(returning: urls)
        selection = nil
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        documentPicker(controller, didPickDocumentsAt: [])
    }

    nonisolated static func prepare(_ bot: String, _ urls: [URL]) throws -> [Upload] {
        guard urls.count <= 8 else { throw QcaAttachment.failure("Choose up to eight files per message.") }
        var size = 0
        return try urls.map { url in
            let data = try QcaAttachment.readFile(url)
            size += data.count
            guard !data.isEmpty, size <= maxDraftBytes else { throw QcaAttachment.failure("Choose non-empty files totaling at most 8 MiB.") }
            return Upload(bot: bot, name: url.lastPathComponent,
                          mime: UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream", data: data)
        }
    }

    func stage(_ picked: [Upload]) -> [[String: Any]] {
        uploads.removeAll { $0.created.timeIntervalSinceNow < -1800 }
        uploads.append(contentsOf: picked)
        while uploads.count > 32 || uploads.reduce(0, { $0 + $1.data.count }) > 4 * Self.maxDraftBytes { uploads.removeFirst() }
        return picked.map { ["handle": $0.handle, "name": $0.name, "mediaType": $0.mime, "sizeBytes": $0.data.count] }
    }

    func read(_ bot: String, _ handles: [String], release: Bool) throws -> [[String: Any]] {
        guard handles.count <= 8, Set(handles).count == handles.count else { throw QcaAttachment.failure("Choose up to eight distinct files.") }
        if release {
            uploads.removeAll { $0.bot == bot && handles.contains($0.handle) }
            return []
        }
        var size = 0
        return try handles.map { handle in
            guard let file = uploads.first(where: { $0.bot == bot && $0.handle == handle && $0.created.timeIntervalSinceNow >= -1800 }) else {
                throw QcaAttachment.failure("This attachment expired. Select it again.")
            }
            size += file.data.count
            guard size <= Self.maxDraftBytes else { throw QcaAttachment.failure("Select at most 8 MiB of files per message.") }
            return ["name": file.name, "mediaType": file.mime, "contentBase64": file.data.base64EncodedString()]
        }
    }

    func show(_ presenter: UIViewController?, name: String, action: String, content: String) throws {
        guard let presenter, presenter.viewIfLoaded?.window != nil, presenter.presentedViewController == nil,
              preview == nil, action == "preview" || action == "save" else {
            throw QcaAttachment.failure("Close the open sheet and try the attachment again.")
        }
        let data = try attachmentData(content)
        let safe = !name.isEmpty && !name.hasPrefix(".") && name.utf8.count <= 240 &&
            name.rangeOfCharacter(from: CharacterSet(charactersIn: "/\\:").union(.controlCharacters)) == nil
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let file = folder.appendingPathComponent(safe ? name : "attachment", isDirectory: false)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
            try data.write(to: file, options: [.atomic, .completeFileProtection])
        } catch {
            try? FileManager.default.removeItem(at: folder)
            throw QcaAttachment.failure("Could not prepare this file. Free device storage and retry.")
        }
        if action == "preview" {
            guard QLPreviewController.canPreview(file as NSURL) else {
                try? FileManager.default.removeItem(at: folder)
                throw QcaAttachment.failure("Preview is unavailable for this file type. Save the file to open it in another app.")
            }
            preview = file as NSURL
            let controller = QLPreviewController()
            controller.dataSource = self
            controller.delegate = self
            presenter.present(controller, animated: true)
        } else {
            let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = presenter.view
            sheet.popoverPresentationController?.sourceRect = presenter.view.bounds
            sheet.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: folder) }
            presenter.present(sheet, animated: true)
        }
    }

    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { preview == nil ? 0 : 1 }
    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { preview! }
    func previewControllerDidDismiss(_ controller: QLPreviewController) {
        if let preview { try? FileManager.default.removeItem(at: (preview as URL).deletingLastPathComponent()) }
        preview = nil
    }
}
