import Darwin
import Foundation

enum FinderChecks {
    @MainActor static func run(root: String) async throws {
        func check(_ value: Bool, _ message: String) throws {
            if !value { throw LauncherError("Finder test failed: " + message) }
        }
        func reject(_ issue: FinderIssue, _ action: () async throws -> Void) async throws {
            do {
                try await action()
                throw LauncherError("Missing Finder rejection.")
            } catch let error as FinderIssue {
                try check(error == issue, "Wrong failure for an invalid request.")
            }
        }
        let base = URL(fileURLWithPath: root, isDirectory: true).appendingPathComponent("finder", isDirectory: true)
        try FileManager.default.createDirectory(at: base, withIntermediateDirectories: false)
        func file(_ name: String, _ text: String = "Test file") throws -> URL {
            let url = base.appendingPathComponent(name)
            try Data(text.utf8).write(to: url)
            return url
        }
        let first = try file("Garden & Café #1.txt", "A small example.")
        let second = try file("Budget.csv", "Date,Amount\n2026-10-14,30")
        let endpoint = Endpoint(port: 4417, isOllama: false)
        let policy = WorkspacePolicy(endpoint: endpoint)
        func draft(
            _ label: String = "Synthetic conversation", remaining: Any = 8, url: URL = endpoint.url,
            token: String = UUID().uuidString
        ) -> FinderDestination? {
            FinderDestination(
                ["label": label, "remaining": remaining, "token": token], url: url, policy: policy)
        }
        guard let destination = draft(), let other = draft(), let full = draft(remaining: 1) else {
            throw LauncherError("Valid Finder destination rejected.")
        }
        for invalid in [
            draft(""), draft("Misleading\nAttach"), draft("Test\u{202e}"), draft(remaining: 1.5),
            draft(remaining: true), draft(remaining: -1), draft(remaining: 9), draft(token: "abc"),
            draft(url: URL(string: "http://127.0.0.1:4418/")!), draft(url: URL(string: "https://example.org/")!),
            draft(url: endpoint.url.appendingPathComponent("api/health")),
        ] {
            try check(invalid == nil, "Invalid receiver or workspace URL.")
        }
        let inbox = FinderInbox()
        inbox.receive([first, second])
        try check(inbox.hasPending, "Cold open was lost before a window was available.")
        guard let cold = try await inbox.next() else { throw LauncherError("Missing pending batch.") }
        try check(!inbox.hasPending, "A processed batch was left in the queue.")
        var deliveries = 0
        var observed: [FinderSummary] = []
        var bytes: [FinderPayload] = []
        func deliver(_ files: [FinderPayload]) async -> Bool {
            deliveries += 1
            bytes = files
            return true
        }
        try await cold.review(
            for: destination,
            confirm: {
                observed = $0
                return true
            }, current: { destination }, deliver: deliver)
        try check(
            observed == [
                FinderSummary(name: first.lastPathComponent, size: 16),
                FinderSummary(name: second.lastPathComponent, size: 25),
            ], "The review must contain the exact names and byte counts.")
        try check(deliveries == 1 && bytes.map(\.file) == observed, "Reviewed files were not delivered once.")
        for (url, payload) in zip([first, second], bytes) {
            let contents = try Data(contentsOf: url)
            try check(Data(base64Encoded: payload.data) == contents, "Wrong file bytes.")
            let json = try JSONSerialization.data(withJSONObject: payload.body)
            try check(
                Set(payload.body.keys) == ["name", "size", "data"]
                    && !String(decoding: json, as: UTF8.self).contains(root),
                "A path or unexpected metadata reached the web page.")
        }
        try await reject(.inactive) {
            try await cold.review(
                for: destination, confirm: { _ in true }, current: { destination }, deliver: deliver)
        }
        let declined = try FinderRequest([try file("Decline.txt")])
        try FileManager.default.removeItem(at: base.appendingPathComponent("Decline.txt"))
        // Deleting the file first makes an accidental read even on rejection observable.
        try await declined.review(
            for: destination, confirm: { _ in false }, current: { destination }, deliver: deliver)
        try await reject(.inactive) {
            try await declined.review(
                for: destination, confirm: { _ in true }, current: { destination }, deliver: deliver)
        }
        try await reject(.full) {
            try await FinderRequest([first, second]).review(
                for: full, confirm: { _ in true }, current: { full }, deliver: deliver)
        }
        for switchAt in [1, 2] {
            var attempts = 0
            try await reject(.inactive) {
                try await FinderRequest([first]).review(
                    for: destination, confirm: { _ in true },
                    current: {
                        attempts += 1
                        return attempts < switchAt ? destination : other
                    }, deliver: deliver)
            }
        }
        let changed = try file("Altered.txt", "00000")
        for replace in [true, false] {
            let held = try FinderRequest([first, changed])
            try Data((replace ? "11111" : "22222").utf8).write(to: changed, options: replace ? .atomic : [])
            if !replace {
                try FileManager.default.setAttributes(
                    [.modificationDate: Date(timeIntervalSince1970: 100)], ofItemAtPath: changed.path)
            }
            try await reject(.changed) {
                try await held.review(
                    for: destination, confirm: { _ in true }, current: { destination }, deliver: deliver)
            }
        }
        let cancelled = Task { @MainActor in
            try await FinderRequest([first]).review(
                for: destination,
                confirm: { _ in
                    withUnsafeCurrentTask { $0?.cancel() }
                    return true
                },
                current: { destination }, deliver: deliver)
        }
        do {
            try await cancelled.value
            throw LauncherError("Cancelled request survived.")
        } catch is CancellationError {}
        try check(deliveries == 1, "A denied, cancelled, stale or changed request delivered bytes.")

        let link = base.appendingPathComponent("Link.txt")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: first)
        let hard = try file("Original.txt")
        try FileManager.default.linkItem(at: hard, to: base.appendingPathComponent("Hard.txt"))
        let pipe = base.appendingPathComponent("Pipe.txt")
        try check(mkfifo(pipe.path, 0o600) == 0, "Cannot create synthetic pipe.")
        let parent = base.appendingPathComponent("Redirected")
        try FileManager.default.createSymbolicLink(at: parent, withDestinationURL: base)
        let hidden = try file(".hidden.txt")
        let bad = try file("Disguised\u{202e}file.txt")
        let script = try file("Run.command")
        for url in [
            base, link, hard, pipe, hidden, bad, script, endpoint.url,
            URL(string: first.absoluteString + "?query")!,
        ] {
            try await reject(.unsupported) { _ = try FinderRequest([url]) }
        }
        try await reject(.changed) {
            try await FinderRequest([parent.appendingPathComponent(first.lastPathComponent)]).review(
                for: destination, confirm: { _ in true }, current: { destination }, deliver: deliver)
        }
        let empty = try file("Empty.txt", "")
        let large = try file("Large.txt")
        let amount = off_t(WorkspacePolicy.uploadLimit)
        try check(truncate(large.path, amount + 1) == 0, "Cannot create oversize fixture.")
        for urls in [[], [first, first], [empty], [large], Array(repeating: first, count: 9)] {
            try await reject(.limits) { _ = try FinderRequest(urls) }
        }
        let large2 = try file("Large2.txt")
        try check(truncate(large.path, amount) == 0 && truncate(large2.path, amount) == 0, "Size limit fixture.")
        _ = try FinderRequest([large, large2])
        try await reject(.limits) { _ = try FinderRequest([large, large2, first]) }
        for _ in 0..<5 { inbox.receive([first]) }
        for _ in 0..<4 { try check(try await inbox.next() != nil, "Dropped a queued request.") }
        try await reject(.queued) { _ = try await inbox.next() }
        inbox.receive([first])
        inbox.clear()
        try check(try await inbox.next() == nil, "Discarded request came back.")
        print("Finder handoff metadata, consent, identity, cancellation and draft checks passed.")
    }
}
