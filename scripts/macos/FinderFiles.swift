import CoreFoundation
import Darwin
import Foundation

enum FinderIssue: LocalizedError {
    case limits, unsupported, changed, full, inactive, queued

    var errorDescription: String? {
        switch self {
        case .limits:
            return
                "Choose up to eight nonempty files with different names. Attach up to 15 MB per file and 30 MB at once."
        case .unsupported:
            return
                "Choose local text, PDF, Office, PNG, JPEG or WebP files. Folders, links, hidden files and online-only items can’t be attached this way."
        case .changed:
            return "A file changed or could no longer be read. Check the originals and open them again."
        case .full:
            return "This draft would have more than eight files. Remove an attachment or open fewer files."
        case .inactive:
            return
                "Open a conversation, close any dialogs and wait for uploads to finish. Then open the files again."
        case .queued:
            return
                "Too many files were opened at once. Finish the current reviews, then open the remaining files again."
        }
    }
}

/// The web page may describe its active draft. It never supplies paths to open.
struct FinderDestination: Equatable {
    let url: URL
    let token: String
    let label: String
    let remaining: Int

    init?(_ body: Any?, url: URL, policy: WorkspacePolicy) {
        guard policy.isWorkspace(url), let value = body as? [String: Any], value.count == 3,
            let token = value["token"] as? String, UUID(uuidString: token) != nil,
            let label = value["label"] as? String, !label.isEmpty, label.utf16.count <= 240,
            !label.unicodeScalars.contains(where: {
                $0.properties.isBidiControl || $0.properties.generalCategory == .control
                    || $0.value == 0x2028 || $0.value == 0x2029
            }),
            let slots = value["remaining"] as? NSNumber, CFGetTypeID(slots) != CFBooleanGetTypeID(),
            let remaining = value["remaining"] as? Int, (0...8).contains(remaining)
        else { return nil }
        self.url = url
        self.token = token
        self.label = label
        self.remaining = remaining
    }
}

struct FinderSummary: Equatable, Sendable {
    let name: String
    let size: Int
}

struct FinderPayload: Sendable {
    let file: FinderSummary
    let data: String
    var body: [String: Any] { ["name": file.name, "size": file.size, "data": data] }
}

/// Keep the original URL inside the native process. Snapshot metadata only, before showing the sheet.
private struct FinderFile: Sendable {
    private static let supported: Set<String> = [
        "txt", "md", "markdown", "csv", "tsv", "json", "html", "htm", "pdf",
        "docx", "xlsx", "pptx", "png", "jpg", "jpeg", "webp", "eml", "ics",
    ]
    private let url: URL
    private let before: stat
    let summary: FinderSummary

    init(_ url: URL) throws {
        let name = url.lastPathComponent
        guard url.isFileURL, url.baseURL == nil, (url.host ?? "").isEmpty,
            url.query == nil, url.fragment == nil, url.path.hasPrefix("/"),
            !url.path.utf8.contains(0), !url.path.split(separator: "/").contains(".."),
            name.utf16.count <= 180, let ext = WorkspacePolicy.fileExtension(name),
            Self.supported.contains(ext), !name.contains("\u{2028}"), !name.contains("\u{2029}")
        else { throw FinderIssue.unsupported }
        var info = stat()
        guard lstat(url.path, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1,
            info.st_flags & UInt32(SF_DATALESS | UF_HIDDEN) == 0
        else { throw FinderIssue.unsupported }
        guard (1...WorkspacePolicy.uploadLimit).contains(Int(info.st_size)) else { throw FinderIssue.limits }
        guard WorkspacePolicy.uploadable(url),
            (try? url.resourceValues(forKeys: [.volumeIsLocalKey]).volumeIsLocal) == true
        else { throw FinderIssue.unsupported }
        self.url = url
        before = info
        summary = FinderSummary(name: name, size: Int(info.st_size))
    }

    private func same(_ info: stat) -> Bool {
        info.st_mode == before.st_mode && info.st_nlink == 1 && info.st_uid == before.st_uid
            && info.st_dev == before.st_dev && info.st_ino == before.st_ino && info.st_size == before.st_size
            && info.st_mtimespec.tv_sec == before.st_mtimespec.tv_sec
            && info.st_mtimespec.tv_nsec == before.st_mtimespec.tv_nsec
            && info.st_ctimespec.tv_sec == before.st_ctimespec.tv_sec
            && info.st_ctimespec.tv_nsec == before.st_ctimespec.tv_nsec
    }

    func verify() throws {
        var info = stat()
        guard lstat(url.path, &info) == 0, same(info) else { throw FinderIssue.changed }
    }

    func readApproved() throws -> FinderPayload {
        try Task.checkCancellation()
        try verify()
        let fd = open(url.path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW_ANY | O_NONBLOCK)
        guard fd >= 0 else { throw FinderIssue.changed }
        defer { close(fd) }
        var info = stat()
        guard fstat(fd, &info) == 0, same(info) else { throw FinderIssue.changed }
        var bytes = Data(count: summary.size)
        try bytes.withUnsafeMutableBytes { raw in
            guard let start = raw.baseAddress else { throw FinderIssue.changed }
            var offset = 0
            while offset < raw.count {
                try Task.checkCancellation()
                let n = read(fd, start.advanced(by: offset), min(256 * 1024, raw.count - offset))
                if n < 0 && errno == EINTR { continue }
                guard n > 0 else { throw FinderIssue.changed }
                offset += n
            }
        }
        guard fstat(fd, &info) == 0, same(info) else { throw FinderIssue.changed }
        try verify()
        return FinderPayload(file: summary, data: bytes.base64EncodedString())
    }
}

/// A request is consumed even on denial or a stale draft. No file contents reach the page until
/// all files have been checked, reviewed, read and verified together.
final class FinderRequest {
    private let files: [FinderFile]
    @MainActor private var consumed = false

    init(_ urls: [URL]) throws {
        guard (1...8).contains(urls.count) else { throw FinderIssue.limits }
        files = try urls.map(FinderFile.init)
        guard Set(files.map { $0.summary.name.lowercased() }).count == files.count,
            files.reduce(0, { $0 + $1.summary.size }) <= 2 * WorkspacePolicy.uploadLimit
        else { throw FinderIssue.limits }
    }

    @MainActor func review(
        for draft: FinderDestination,
        confirm: ([FinderSummary]) async -> Bool,
        current: () async -> FinderDestination?,
        deliver: ([FinderPayload]) async -> Bool
    ) async throws {
        guard !consumed else { throw FinderIssue.inactive }
        consumed = true
        try Task.checkCancellation()
        guard draft.remaining >= files.count else { throw FinderIssue.full }
        guard await confirm(files.map(\.summary)) else { return }
        try Task.checkCancellation()
        guard await current() == draft else { throw FinderIssue.inactive }
        try Task.checkCancellation()
        let reader = Task.detached(priority: .userInitiated) { [files] in
            let payload = try files.map { try $0.readApproved() }
            for file in files { try file.verify() }
            return payload
        }
        let payload = try await withTaskCancellationHandler(
            operation: {
                try await reader.value
            }, onCancel: { reader.cancel() })
        try Task.checkCancellation()
        guard await current() == draft, !Task.isCancelled, await deliver(payload) else {
            throw FinderIssue.inactive
        }
    }
}

/// Finder can deliver open events before applicationDidFinishLaunching. Keep only a bounded
/// number of pending batches in memory and do metadata work away from the AppKit thread.
@MainActor
final class FinderInbox {
    private var waiting = [Task<FinderRequest, Error>]()
    private var overflow = false

    var hasPending: Bool { !waiting.isEmpty || overflow }

    func receive(_ urls: [URL]) {
        guard waiting.count < 4 else {
            overflow = true
            return
        }
        let candidates = urls.count <= 8 ? urls : []
        waiting.append(Task.detached(priority: .userInitiated) { try FinderRequest(candidates) })
    }

    func next() async throws -> FinderRequest? {
        if !waiting.isEmpty {
            let item = waiting.removeFirst()
            let request = try await item.value
            try Task.checkCancellation()
            return request
        }
        if overflow {
            overflow = false
            throw FinderIssue.queued
        }
        return nil
    }

    func clear() {
        for item in waiting { item.cancel() }
        waiting.removeAll()
        overflow = false
    }
}
