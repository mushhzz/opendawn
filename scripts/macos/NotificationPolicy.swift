import CoreFoundation
import Darwin
import Foundation

enum NotificationCommand: Equatable {
    case status, request, disable
    case complete(id: String, needsReview: Bool)

    init?(_ body: Any, trustedMainFrame: Bool) {
        guard trustedMainFrame, let payload = body as? [String: Any], let action = payload["action"] as? String
        else {
            return nil
        }
        switch action {
        case "status" where payload.count == 1: self = .status
        case "request" where payload.count == 1: self = .request
        case "disable" where payload.count == 1: self = .disable
        case "complete" where payload.count == 3:
            guard let id = payload["id"] as? String, Self.validID(id),
                let flag = payload["needsReview"] as? NSNumber,
                CFGetTypeID(flag) == CFBooleanGetTypeID()
            else { return nil }
            self = .complete(id: id, needsReview: flag.boolValue)
        default: return nil
        }
    }

    static func validID(_ id: String) -> Bool {
        id.utf8.count == 36 && UUID(uuidString: id)?.uuidString.lowercased() == id
    }
}

enum NotificationPermission: String {
    case granted, denied, unavailable
    case undecided = "default"
}

struct CompletionAlert {
    let identifier: String
    let needsReview: Bool
    var text: String { needsReview ? "An action is ready for your review." : "Your reply is ready." }
}

/// The UUID only scopes notifications to this checkout. No account, channel or message text is stored here.
struct NotificationPreference {
    private let root: String
    private let marker = "notifications-enabled"

    init(root: String) {
        // Resolve system aliases such as /var once, leaving the workspace
        // itself subject to the same no-link rule as its marker directory.
        let url = URL(fileURLWithPath: root, isDirectory: true)
        if let parent = realpath(url.deletingLastPathComponent().path, nil) {
            defer { free(parent) }
            self.root = String(cString: parent) + "/" + url.lastPathComponent
        } else {
            self.root = root
        }
    }

    // Keep the original checkout marker location. A fresh packaged profile has
    // neither directory. Pin each parent while descending so a link cannot
    // redirect creation, lookup or removal outside the chosen workspace.
    private func openDirectory(create: Bool = false) -> Int32? {
        let flags = O_RDONLY | O_CLOEXEC | O_DIRECTORY | O_NOFOLLOW
        var folder = open(root, O_RDONLY | O_CLOEXEC | O_DIRECTORY | O_NOFOLLOW_ANY)
        guard folder >= 0 else { return nil }
        for name in [".local", "mac-build"] {
            var next = openat(folder, name, flags)
            if next < 0 && create && errno == ENOENT {
                if mkdirat(folder, name, 0o700) != 0 && errno != EEXIST {
                    close(folder)
                    return nil
                }
                next = openat(folder, name, flags)
            }
            close(folder)
            guard next >= 0 else { return nil }
            var info = stat()
            guard fstat(next, &info) == 0, info.st_uid == getuid() else {
                close(next)
                return nil
            }
            folder = next
        }
        return folder
    }

    func scope() -> String? {
        guard let folder = openDirectory() else { return nil }
        defer { close(folder) }
        return scope(in: folder)
    }

    private func scope(in folder: Int32) -> String? {
        let descriptor = openat(folder, marker, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        guard descriptor >= 0 else { return nil }
        defer { close(descriptor) }
        var info = stat()
        guard fstat(descriptor, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1,
            info.st_uid == getuid(), info.st_size == 36
        else { return nil }
        var bytes = [UInt8](repeating: 0, count: 36)
        guard read(descriptor, &bytes, 36) == 36 else { return nil }
        let value = String(decoding: bytes, as: UTF8.self)
        return NotificationCommand.validID(value) ? value : nil
    }

    func enable() throws -> String {
        let failure = LauncherError("Couldn’t store the notification setting in this workspace.")
        guard let folder = openDirectory(create: true) else { throw failure }
        defer { close(folder) }
        if let existing = scope(in: folder) { return existing }
        let descriptor = openat(folder, marker, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard descriptor >= 0 else { throw failure }
        defer { close(descriptor) }
        let token = UUID().uuidString.lowercased()
        let length = token.withCString { write(descriptor, $0, 36) }
        guard length == 36 else {
            unlinkat(folder, marker, 0)
            throw failure
        }
        return token
    }

    func disable(_ previous: String?) throws {
        guard let previous, let folder = openDirectory() else { return }
        defer { close(folder) }
        guard scope(in: folder) == previous else { return }
        if unlinkat(folder, marker, 0) != 0 && errno != ENOENT {
            throw LauncherError("Couldn’t remove this workspace’s notification setting.")
        }
    }
}

@MainActor
protocol NotificationDelivery {
    func permission() async -> NotificationPermission
    func askPermission() async -> NotificationPermission
    func deliver(_ alert: CompletionAlert) async throws
    func clear(scope: String) async
}

/// The real transport is never instantiated by --check or the headless test runner.
@MainActor
final class CompletionNotifications {
    private let preference: NotificationPreference
    private let delivery: NotificationDelivery
    private var scope: String?
    private var recent = [String]()
    private var times = [TimeInterval]()
    private var asking = false
    private var version = 0

    init(preference: NotificationPreference, delivery: NotificationDelivery) {
        self.preference = preference
        self.delivery = delivery
        self.scope = preference.scope()
    }

    private func status(_ permission: NotificationPermission) -> [String: Any] {
        ["permission": permission.rawValue, "enabled": permission == .granted && scope != nil]
    }

    static func prefix(_ scope: String) -> String { "local.opendawn.reply." + scope + "." }

    func messageID(for identifier: String) -> String? {
        guard let scope, identifier.hasPrefix(Self.prefix(scope)) else { return nil }
        let id = String(identifier.dropFirst(Self.prefix(scope).count))
        return NotificationCommand.validID(id) ? id : nil
    }

    func handle(
        _ command: NotificationCommand,
        hidden: () -> Bool,
        confirm: () async -> Bool,
        now: TimeInterval = ProcessInfo.processInfo.systemUptime
    ) async throws -> [String: Any] {
        switch command {
        case .status: return status(await delivery.permission())
        case .disable:
            version += 1
            let old = scope
            try preference.disable(old)
            scope = nil
            recent.removeAll()
            times.removeAll()
            if let old { await delivery.clear(scope: old) }
            return status(await delivery.permission())
        case .request:
            let generation = version
            guard !asking, !hidden() else { return status(await delivery.permission()) }
            asking = true
            defer { asking = false }
            var permission = await delivery.permission()
            guard permission == .undecided || (permission == .granted && scope == nil),
                generation == version, !hidden(), await confirm(), generation == version, !hidden()
            else { return status(permission) }
            if permission == .undecided { permission = await delivery.askPermission() }
            if generation == version && permission == .granted { scope = try preference.enable() }
            return status(permission)
        case .complete(let id, let needsReview):
            let skipped = ["delivered": false]
            guard let scope, hidden(), !recent.contains(id), NotificationCommand.validID(id),
                await delivery.permission() == .granted,
                self.scope == scope, hidden(), !recent.contains(id)
            else { return skipped }
            times.removeAll(where: { now - $0 >= 10 })
            guard times.count < 5 else { return skipped }
            recent.append(id)
            if recent.count > 256 { recent.removeFirst() }
            times.append(now)
            let alert = CompletionAlert(identifier: Self.prefix(scope) + id, needsReview: needsReview)
            do {
                try await delivery.deliver(alert)
                if self.scope != scope {
                    await delivery.clear(scope: scope)
                    return skipped
                }
                return ["delivered": true]
            } catch {
                recent.removeAll(where: { $0 == id })
                return skipped
            }
        }
    }
}
