import Foundation

/// This file deliberately has no UI, permission or event APIs. The synthetic
/// driver exercises the same inspection, review and one-shot replacement path.
enum SelectionIssue: String, Error {
    case permission, unavailable, unsupported, changed, expired, uncertain, cancelled
    var reply: [String: Any] { ["status": rawValue] }
}

enum SelectionCommand: Equatable {
    case capture
    case apply(token: String, replacement: String)
    case cancel

    static let selectionLimit = 3200
    static let replacementLimit = 4800

    static func valid(_ value: String, limit: Int) -> Bool {
        !value.isEmpty && value.utf16.count <= limit
            && !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !value.unicodeScalars.contains {
                $0.properties.isBidiControl || $0.value == 0xfffc || $0.value == 0x2028 || $0.value == 0x2029
                    || ($0.properties.generalCategory == .control && ![9, 10, 13].contains($0.value))
            }
    }

    init?(_ body: Any, trusted: Bool) {
        guard trusted, let fields = body as? [String: String], fields["app"] == "textedit" else { return nil }
        switch fields["action"] {
        case "capture" where fields.count == 2: self = .capture
        case "cancel" where fields.count == 2: self = .cancel
        case "apply" where fields.count == 4:
            guard let token = fields["token"], UUID(uuidString: token) != nil,
                let text = fields["text"], Self.valid(text, limit: Self.replacementLimit)
            else { return nil }
            self = .apply(token: token, replacement: text)
        default: return nil
        }
    }

    func accepts(gesture: String?, foreground: Bool) -> Bool {
        switch self {
        case .cancel: return true
        case .capture: return foreground && gesture == "capture"
        case .apply: return foreground && gesture == "apply"
        }
    }

    /// Installed in a main-frame-only, isolated WebKit world. This ticket can
    /// open the native panel once. It cannot read a selection or perform a write.
    static let gestureScript = #"""
        (() => {
          if (top !== window) return
          let ticket
          const clear = () => { ticket = undefined }
          window.addEventListener('click', event => {
            clear()
            if (!event.isTrusted || document.hidden || event.button !== 0) return
            const button = event.target?.closest?.('button[data-opendawn-text]')
            if (!button || button.matches(':disabled') || !button.getClientRects().length) return
            const action = button.dataset.opendawnText
            if (action === 'capture' || action === 'apply')
              ticket = {action, button, start:performance.now(), created:Date.now()}
          }, true)
          window.addEventListener('pagehide', clear)
          document.addEventListener('visibilitychange', () => { if (document.hidden) clear() })
          globalThis.opendawnTakeTextGesture = () => {
            const saved = ticket
            clear()
            if (!saved || document.hidden || !saved.button.isConnected) return ''
            const age = Math.max(performance.now() - saved.start, Date.now() - saved.created)
            return age >= 0 && age < 3000 ? saved.action : ''
          }
        })()
        """#
}

struct TextEditIdentity: Equatable {
    let pid: Int32
    let launched: Date

    init?(pid: Int32, launched: Date?, bundle: String?, executable: String?, frontmost: Bool) {
        guard frontmost, pid > 0, let launched, bundle == "com.apple.TextEdit",
            executable == "/System/Applications/TextEdit.app/Contents/MacOS/TextEdit"
        else { return nil }
        self.pid = pid
        self.launched = launched
    }
}

/// These checks run before requesting the selected text, including on
/// replacement. Unsupported fields are never used as a fallback target.
struct SelectionTarget<Handle: Equatable>: Equatable {
    let app: TextEditIdentity
    let window: Handle
    let field: Handle
    let range: NSRange
    let canReplace: Bool

    init?(
        app: TextEditIdentity, window: Handle, field: Handle, range: NSRange, role: String,
        subrole: String?, protected: Bool, enabled: Bool, focused: Bool, editable: Bool,
        singleSelection: Bool, canReplace: Bool
    ) {
        guard role == "AXTextArea", subrole == nil || subrole == "AXUnknown",
            !protected, enabled, focused, editable, singleSelection, range.location >= 0,
            (1...SelectionCommand.selectionLimit).contains(range.length),
            range.location <= Int.max - range.length
        else { return nil }
        self.app = app
        self.window = window
        self.field = field
        self.range = range
        self.canReplace = canReplace
    }
}

struct TextInspection<Handle: Equatable> {
    let target: SelectionTarget<Handle>
    let original: String

    init?(target: SelectionTarget<Handle>, original: String) {
        guard original.utf16.count == target.range.length,
            SelectionCommand.valid(original, limit: SelectionCommand.selectionLimit)
        else { return nil }
        self.target = target
        self.original = original
    }

    func matches(_ current: Self) -> Bool {
        // Swift String equality is canonically equivalent. A byte-for-byte
        // comparison rejects a different combining sequence at the same range.
        target == current.target && original.utf8.elementsEqual(current.original.utf8)
    }
}

@MainActor
protocol SelectionDriver {
    associatedtype Handle: Equatable
    var permitted: Bool { get }
    func read(matching: SelectionTarget<Handle>?) throws -> TextInspection<Handle>
    func replace(_ current: TextInspection<Handle>, with text: String) throws
}

struct TextReview {
    fileprivate let token: String
    let before: String
    let after: String
}

@MainActor
final class TextSelectionFlow<Driver: SelectionDriver> {
    private let driver: Driver
    private var pending: TextInspection<Driver.Handle>?
    private var grant: (selection: TextInspection<Driver.Handle>, token: String, until: Date)?
    init(_ driver: Driver) { self.driver = driver }
    var permitted: Bool { driver.permitted }
    var hasGrant: Bool { grant != nil }

    func clear() {
        pending = nil
        grant = nil
    }

    /// Only the native Read Selection button invokes this. Keep every byte
    /// inside the native preview until the person separately chooses to share.
    func inspect() throws -> String {
        clear()
        guard permitted else { throw SelectionIssue.permission }
        let snapshot = try driver.read(matching: nil)
        pending = snapshot
        return snapshot.original
    }

    func share(now: Date = Date()) throws -> [String: Any] {
        defer { pending = nil }
        guard permitted else { throw SelectionIssue.permission }
        guard let value = pending else { throw SelectionIssue.expired }
        let token = UUID().uuidString
        let until = now.addingTimeInterval(300)
        grant = (value, token, until)
        return [
            "status": "selected", "token": token, "text": value.original,
            "canReplace": value.target.canReplace, "expires": Int64(until.timeIntervalSince1970 * 1000),
        ]
    }

    func review(_ command: SelectionCommand, now: Date = Date()) throws -> TextReview {
        guard permitted else { throw SelectionIssue.permission }
        guard case .apply(let token, let replacement) = command, let grant, grant.token == token,
            grant.until > now
        else { throw SelectionIssue.expired }
        let original = grant.selection.original
        guard grant.selection.target.canReplace, !original.utf8.elementsEqual(replacement.utf8),
            SelectionCommand.valid(replacement, limit: SelectionCommand.replacementLimit)
        else { throw SelectionIssue.unsupported }
        return TextReview(token: token, before: original, after: replacement)
    }

    /// Only invoked by the native Replace Selection control. Consume the
    /// original grant before dispatch, even when the write result is uncertain.
    func confirm(_ review: TextReview, now: Date = Date()) throws {
        let saved = grant
        clear()
        guard permitted else { throw SelectionIssue.permission }
        guard let saved, saved.until > now, saved.token == review.token,
            saved.selection.original.utf8.elementsEqual(review.before.utf8)
        else { throw SelectionIssue.expired }
        let current = try driver.read(matching: saved.selection.target)
        guard current.target.canReplace, saved.selection.matches(current), permitted
        else { throw SelectionIssue.changed }
        try driver.replace(current, with: review.after)
    }
}
