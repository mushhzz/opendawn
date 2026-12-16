import Foundation

/// Purely local fake. The headless test binary does not link UserNotifications or instantiate NSApplication.
@MainActor
private final class SyntheticDelivery: NotificationDelivery {
    var permissionValue = NotificationPermission.undecided
    var askCount = 0
    var sent = [CompletionAlert]()
    var cleared = [String]()
    var fail = false

    func permission() async -> NotificationPermission { permissionValue }
    func askPermission() async -> NotificationPermission {
        askCount += 1
        permissionValue = .granted
        return .granted
    }
    func deliver(_ alert: CompletionAlert) async throws {
        if fail { throw LauncherError("Synthetic refusal") }
        sent.append(alert)
    }
    func clear(scope: String) async { cleared.append(scope) }
}

enum NotificationChecks {
    @MainActor static func run(root: String) async throws {
        func check(_ ok: Bool, _ description: String) throws {
            if !ok { throw LauncherError("Notification fixture failed: " + description) }
        }
        let id = UUID().uuidString.lowercased()
        let complete: [String: Any] = ["action": "complete", "id": id, "needsReview": true]
        try check(
            NotificationCommand(complete, trustedMainFrame: true) == .complete(id: id, needsReview: true),
            "Valid completion")
        try check(NotificationCommand(complete, trustedMainFrame: false) == nil, "Untrusted frame")
        let invalid: [[String: Any]] = [
            ["action": "request", "text": "test"],
            ["action": "complete", "id": id, "needsReview": 1],
            ["action": "complete", "id": "../../other", "needsReview": false],
            ["action": "complete", "id": id, "needsReview": true, "title": "untrusted"],
            ["action": "complete", "id": id, "body": "private"],
            ["action": "shell"],
        ]
        for body in invalid {
            try check(NotificationCommand(body, trustedMainFrame: true) == nil, "Invalid command accepted.")
        }
        let files = FileManager.default
        let profile = URL(fileURLWithPath: root, isDirectory: true).appendingPathComponent("Notification profile")
        try files.createDirectory(
            at: profile, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? files.removeItem(at: profile) }
        let local = profile.appendingPathComponent(".local")
        let build = local.appendingPathComponent("mac-build")
        let marker = build.appendingPathComponent("notifications-enabled")
        let preference = NotificationPreference(root: profile.path)
        func rejectLink() throws {
            try check(preference.scope() == nil, "Followed a linked notification path.")
            var rejected = false
            do { _ = try preference.enable() } catch { rejected = true }
            try check(rejected, "Enabled through a linked notification path.")
            try preference.disable(id)
        }
        let fake = SyntheticDelivery()
        let service = CompletionNotifications(preference: preference, delivery: fake)
        var approvals = 0
        func run(
            _ command: NotificationCommand, hidden: Bool = false, consent: Bool = false, now: TimeInterval = 1
        ) async throws -> [String: Any] {
            try await service.handle(
                command, hidden: { hidden },
                confirm: {
                    approvals += 1
                    return consent
                }, now: now)
        }
        func completeID(_ id: String, hidden: Bool = true, at time: TimeInterval = 1) async throws -> Bool {
            let reply = try await run(.complete(id: id, needsReview: true), hidden: hidden, now: time)
            return reply["delivered"] as? Bool == true
        }

        let initial = try await run(.status)
        try check(
            initial["permission"] as? String == "default" && initial["enabled"] as? Bool == false,
            "Opt-in should start off.")
        try check(try await !completeID(id), "Default opt-in delivered a notification.")
        _ = try await run(.request, hidden: true, consent: true)
        try check(approvals == 0 && fake.askCount == 0, "Automatic permission request.")
        _ = try await run(.request)
        try check(approvals == 1 && fake.askCount == 0, "Cancelled sheet prompted for system permission.")
        fake.permissionValue = .denied
        _ = try await run(.request, consent: true)
        try check(!files.fileExists(atPath: local.path), "Created marker folders before consent.")
        fake.permissionValue = .undecided
        let opted = try await run(.request, consent: true)
        try check(opted["enabled"] as? Bool == true && fake.askCount == 1, "Explicit consent did not stick.")
        for url in [local, build, marker] {
            let mode = try files.attributesOfItem(atPath: url.path)[.posixPermissions] as? NSNumber
            try check(
                mode?.intValue == (url == marker ? 0o600 : 0o700),
                "Unexpected permissions for " + url.lastPathComponent)
        }
        let activeScope = preference.scope()
        try check(activeScope != nil, "Missing checkout opt-in.")
        _ = try await run(.request, consent: true)
        try check(approvals == 2 && fake.askCount == 1, "Duplicated permission prompt.")
        try check(try await !completeID(id, hidden: false), "Foreground delivery.")
        try check(try await completeID(id), "Hidden delivery.")
        try check(try await !completeID(id), "Duplicate delivery.")
        let receipt = fake.sent[0]
        try check(receipt.text == "An action is ready for your review.", "Unexpected review payload.")
        try check(service.messageID(for: receipt.identifier) == id, "Lost click target.")
        try check(service.messageID(for: receipt.identifier + "/redirect") == nil, "Invalid click target.")
        let restarted = CompletionNotifications(preference: preference, delivery: fake)
        try check(restarted.messageID(for: receipt.identifier) == id, "Cold-start click target.")
        for _ in 0..<4 {
            try check(try await completeID(UUID().uuidString.lowercased()), "Overly restrictive burst limit.")
        }
        try check(try await !completeID(UUID().uuidString.lowercased()), "Unbounded alert flood.")
        let replyID = UUID().uuidString.lowercased()
        fake.fail = true
        try check(try await !completeID(replyID, at: 12), "Failed delivery reported success.")
        fake.fail = false
        let sent = try await run(.complete(id: replyID, needsReview: false), hidden: true, now: 13)
        try check(
            sent["delivered"] as? Bool == true && fake.sent.last?.text == "Your reply is ready.", "Reply retry.")
        fake.permissionValue = .denied
        try check(try await !completeID(UUID().uuidString.lowercased(), at: 15), "OS revocation ignored.")
        _ = try await run(.request, consent: true)
        try check(fake.askCount == 1, "Denied permission prompted again.")
        let disabled = try await run(.disable)
        try check(disabled["enabled"] as? Bool == false && preference.scope() == nil, "Opt-out failed.")
        try check(
            service.messageID(for: receipt.identifier) == nil && fake.cleared.first == activeScope,
            "Stale alert state after opt-out.")
        fake.permissionValue = .granted
        try check(try await !completeID(id), "Global permission bypassed checkout opt-in.")
        _ = try await run(.request, consent: true)
        try check(preference.scope() != activeScope, "Re-enabled stale click scope.")
        _ = try await run(.disable)

        // A previously built checkout can have preexisting shared-readable directories.
        try files.setAttributes([.posixPermissions: 0o755], ofItemAtPath: build.path)
        try Data(id.utf8).write(to: marker)
        try check(try preference.enable() == id, "Lost the existing checkout scope.")
        for directory in [build, local, profile] {
            let moved = directory.appendingPathExtension("moved")
            try files.moveItem(at: directory, to: moved)
            try files.createSymbolicLink(at: directory, withDestinationURL: moved)
            try rejectLink()
            try files.removeItem(at: directory)
            try files.moveItem(at: moved, to: directory)
            try check(preference.scope() == id, "Changed an opt-in through a linked folder.")
        }
        try preference.disable(id)
        let unrelated = profile.appendingPathComponent("other-marker")
        try Data(id.utf8).write(to: unrelated)
        try files.createSymbolicLink(at: marker, withDestinationURL: unrelated)
        try rejectLink()
        try check(try Data(contentsOf: unrelated) == Data(id.utf8), "Modified an unrelated file.")

        let empty = profile.appendingPathComponent("empty")
        try files.createDirectory(at: empty, withIntermediateDirectories: false)
        try files.moveItem(at: local, to: profile.appendingPathComponent("old"))
        try files.createSymbolicLink(at: local, withDestinationURL: empty)
        try rejectLink()
        try check(try files.contentsOfDirectory(atPath: empty.path).isEmpty, "Created a folder through a link.")
    }
}
