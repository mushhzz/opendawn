import Foundation

/// All windows and fields are integers in a disposable in-memory editor.
/// This test cannot link to Accessibility, open an app or request a grant.
@MainActor
private final class SyntheticTextEditor: SelectionDriver {
    typealias Handle = Int
    var permitted = true
    var app = TextEditIdentity(
        pid: 420, launched: Date(timeIntervalSince1970: 1_700_000_000),
        bundle: "com.apple.TextEdit", executable: "/System/Applications/TextEdit.app/Contents/MacOS/TextEdit",
        frontmost: true)!
    var window = 3
    var field = 4
    var position = 5
    var role = "AXTextArea"
    var subrole: String?
    var sensitive = false
    var enabled = true
    var focused = true
    var editable = true
    var single = true
    var replaceable = true
    var original = "Review my text 👀"
    var failWrite = false
    var reportedLength: Int?
    var reads = 0
    var attempts = 0
    var writes: [String] = []

    func read(matching expected: SelectionTarget<Int>?) throws -> TextInspection<Int> {
        guard
            let target = SelectionTarget(
                app: app, window: window, field: field,
                range: NSRange(location: position, length: reportedLength ?? original.utf16.count),
                role: role, subrole: subrole, protected: sensitive, enabled: enabled, focused: focused,
                editable: editable, singleSelection: single, canReplace: replaceable)
        else { throw SelectionIssue.unsupported }
        if let expected, target != expected { throw SelectionIssue.changed }
        reads += 1
        guard let checked = TextInspection(target: target, original: original) else {
            throw SelectionIssue.unsupported
        }
        return checked
    }

    func replace(_ current: TextInspection<Int>, with text: String) throws {
        attempts += 1
        if failWrite { throw SelectionIssue.uncertain }
        writes.append(text)
    }
}

@MainActor
enum TextSelectionChecks {
    private struct Failure: LocalizedError {
        let note: String
        var errorDescription: String? { "TextEdit fixture failed. " + note }
    }
    private static func require(_ ok: Bool, _ note: String) throws {
        if !ok { throw Failure(note: note) }
    }
    private static func reject(_ note: String, _ action: () throws -> Void) throws {
        do { try action() } catch is SelectionIssue { return }
        throw Failure(note: note)
    }

    static func run() throws {
        let request = ["action": "capture", "app": "textedit"]
        let capture = SelectionCommand(request, trusted: true)
        try require(capture == .capture, "The TextEdit-only command was rejected.")
        try require(SelectionCommand(request, trusted: false) == nil, "A subframe requested access.")
        try require(capture?.accepts(gesture: "capture", foreground: true) == true, "Missing gesture.")
        try require(capture?.accepts(gesture: "apply", foreground: true) == false, "Another gesture was reused.")
        try require(
            capture?.accepts(gesture: "capture", foreground: false) == false, "Hidden page granted access.")
        for invalid in [
            ["action": "read", "app": "textedit"],
            ["action": "capture", "app": "other"],
            ["action": "capture", "app": "textedit", "pid": "1"],
            ["action": "apply", "app": "textedit", "token": "bad", "text": "Bad"],
            ["action": "apply", "app": "textedit", "token": UUID().uuidString, "text": "OK", "path": "/tmp/file"],
        ] {
            try require(SelectionCommand(invalid, trusted: true) == nil, "A broader bridge request was accepted.")
        }
        let path = "/System/Applications/TextEdit.app/Contents/MacOS/TextEdit"
        let launch = Date(timeIntervalSince1970: 1_700_000_000)
        for (bundle, executable, foreground) in [
            ("com.apple.TextEdit", path, false), ("other.app", path, true),
            ("com.apple.TextEdit", "/tmp/TextEdit", true),
        ] {
            let identity = TextEditIdentity(
                pid: 420, launched: launch, bundle: bundle, executable: executable, frontmost: foreground)
            try require(identity == nil, "An unrelated or background app was accepted.")
        }
        for text in ["", " \n", "A\u{00}B", "A\u{202e}B", "\u{fffc}", String(repeating: "x", count: 4801)] {
            let invalid = ["action": "apply", "app": "textedit", "token": UUID().uuidString, "text": text]
            try require(
                SelectionCommand(invalid, trusted: true) == nil, "Unreviewable text reached the native panel.")
        }
        let restricted: [(SyntheticTextEditor) -> Void] = [
            { $0.permitted = false }, { $0.role = "AXTextField" }, { $0.subrole = "AXSecureTextField" },
            { $0.subrole = "AXSearchField" }, { $0.sensitive = true }, { $0.enabled = false },
            { $0.focused = false }, { $0.editable = false }, { $0.single = false }, { $0.position = Int.max },
            { $0.original = "" }, { $0.original = String(repeating: "x", count: 3201) },
        ]
        for change in restricted {
            let driver = SyntheticTextEditor()
            change(driver)
            let flow = TextSelectionFlow(driver)
            try reject("Unsafe field reached inspection.") { _ = try flow.inspect() }
            try require(driver.reads == 0 && !flow.hasGrant, "Text was read before validating the target.")
        }
        let invalid = SyntheticTextEditor()
        let badFlow = TextSelectionFlow(invalid)
        invalid.reportedLength = 2
        try reject("The reported range did not match the actual selection.") { _ = try badFlow.inspect() }
        let driver = SyntheticTextEditor()
        let flow = TextSelectionFlow(driver)
        try reject("A page could share without a native inspection.") { _ = try flow.share() }
        let preview = try flow.inspect()
        try require(
            !flow.hasGrant && preview == driver.original && driver.reads == 1, "Inspection released a grant.")
        flow.clear()
        try reject("Cancellation did not clear the native preview.") { _ = try flow.share() }

        _ = try flow.inspect()
        let reply = try flow.share(now: launch)
        try require(
            Set(reply.keys) == ["status", "token", "text", "canReplace", "expires"], "Native handle leak.")
        let token = reply["token"] as! String
        let replacement = "Edited text."
        let command = SelectionCommand.apply(token: token, replacement: replacement)
        try reject("A wrong token applied.") {
            _ = try flow.review(.apply(token: UUID().uuidString, replacement: replacement), now: launch)
        }
        try reject("Duplicate share consumed the selection twice.") { _ = try flow.share() }
        try reject("An unchanged proposal was accepted.") {
            _ = try flow.review(.apply(token: token, replacement: preview), now: launch)
        }
        try reject("An expired grant produced a proposal.") {
            _ = try flow.review(command, now: launch.addingTimeInterval(301))
        }
        let review = try flow.review(command, now: launch)
        try require(review.before == preview && review.after == replacement, "Native preview differs.")
        try require(driver.writes.isEmpty && driver.reads == 2, "Preview triggered a background request.")
        try flow.confirm(review, now: launch)
        try require(driver.writes == [replacement] && !flow.hasGrant, "Confirmation failed to consume the grant.")
        try reject("Replacement was replayed.") { try flow.confirm(review, now: launch) }

        let changed: [(SyntheticTextEditor) -> Void] = [
            { $0.permitted = false }, { $0.field += 1 }, { $0.window += 1 }, { $0.position += 1 },
            { $0.replaceable = false }, { $0.focused = false }, { $0.original = "Changed text 👀" },
            { $0.original = "a\u{0323}\u{0301}" },
            {
                $0.app = TextEditIdentity(
                    pid: 420, launched: launch.addingTimeInterval(1), bundle: "com.apple.TextEdit",
                    executable: path, frontmost: true)!
            },
        ]
        for change in changed {
            let editor = SyntheticTextEditor()
            editor.original = "a\u{0301}\u{0323}"
            let transaction = TextSelectionFlow(editor)
            _ = try transaction.inspect()
            let id = try transaction.share()["token"] as! String
            let ticket = try transaction.review(.apply(token: id, replacement: replacement))
            change(editor)
            try reject("A changed target was edited.") { try transaction.confirm(ticket) }
            try require(!transaction.hasGrant && editor.attempts == 0, "Stale selection triggered a write.")
        }
        for failure in ["copy", "cancel", "expiry", "timeout"] {
            let editor = SyntheticTextEditor()
            editor.replaceable = failure != "copy"
            let selection = TextSelectionFlow(editor)
            _ = try selection.inspect()
            let grant = try selection.share(now: launch)
            let work = SelectionCommand.apply(token: grant["token"] as! String, replacement: replacement)
            if !editor.replaceable {
                try require(grant["canReplace"] as? Bool == false, "Copy-only grant claimed write access.")
                try reject("Read-only field could be written.") { _ = try selection.review(work, now: launch) }
                continue
            }
            let proposal = try selection.review(work, now: launch)
            if failure == "cancel" { selection.clear() }
            editor.failWrite = failure == "timeout"
            let time = failure == "expiry" ? launch.addingTimeInterval(300) : launch
            try reject("An invalid confirmation succeeded.") { try selection.confirm(proposal, now: time) }
            try reject("An uncertain write could be retried.") { try selection.confirm(proposal, now: time) }
            try require(editor.attempts == (failure == "timeout" ? 1 : 0), "Unexpected number of writes.")
        }
    }
}
