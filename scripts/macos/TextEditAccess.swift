import AppKit
import ApplicationServices

/// A handle is retained only until the editor closes or the one-shot grant
/// expires. AX objects stay in this process and never enter WebKit.
struct TextEditElement: Equatable {
    fileprivate let object: AXUIElement
    static func == (lhs: Self, rhs: Self) -> Bool { CFEqual(lhs.object, rhs.object) }
}

@MainActor
struct TextEditAccess: SelectionDriver {
    typealias Handle = TextEditElement
    private typealias Target = SelectionTarget<Handle>

    // Probe only on an explicit user action. Never pass a prompting option.
    var permitted: Bool { AXIsProcessTrusted() }

    private func frontmost() throws -> TextEditIdentity {
        guard let running = NSWorkspace.shared.frontmostApplication,
            let identity = TextEditIdentity(
                pid: running.processIdentifier, launched: running.launchDate,
                bundle: running.bundleIdentifier, executable: running.executableURL?.standardizedFileURL.path,
                frontmost: running.isActive && !running.isTerminated && !running.isHidden)
        else { throw SelectionIssue.changed }
        return identity
    }

    private func attribute(_ target: AXUIElement, _ name: String, optional: Bool = false) throws -> CFTypeRef? {
        var object: CFTypeRef?
        let result = AXUIElementCopyAttributeValue(target, name as CFString, &object)
        if optional && (result == .noValue || result == .attributeUnsupported) { return nil }
        guard result == .success, let object else { throw SelectionIssue.unsupported }
        return object
    }

    private func string(_ element: AXUIElement, _ name: String) throws -> String {
        guard let value = try attribute(element, name) as? String else { throw SelectionIssue.unsupported }
        return value
    }

    private func bool(_ element: AXUIElement, _ name: String, allowMissing: Bool = false) throws -> Bool {
        guard let raw = try attribute(element, name, optional: allowMissing) else { return false }
        guard CFGetTypeID(raw) == CFBooleanGetTypeID(), let value = raw as? Bool else {
            throw SelectionIssue.unsupported
        }
        return value
    }

    private func element(_ parent: AXUIElement, _ name: String, pid: pid_t) throws -> Handle {
        guard let raw = try attribute(parent, name), CFGetTypeID(raw) == AXUIElementGetTypeID()
        else { throw SelectionIssue.unsupported }
        let reference = raw as! AXUIElement
        var owner: pid_t = 0
        guard AXUIElementGetPid(reference, &owner) == .success, owner == pid,
            AXUIElementSetMessagingTimeout(reference, 0.4) == .success
        else { throw SelectionIssue.changed }
        return Handle(object: reference)
    }

    private func range(_ raw: CFTypeRef?) throws -> NSRange {
        guard let raw, CFGetTypeID(raw) == AXValueGetTypeID() else { throw SelectionIssue.unsupported }
        let value = raw as! AXValue
        var r = CFRange()
        guard AXValueGetType(value) == .cfRange, AXValueGetValue(value, .cfRange, &r),
            r.location >= 0, (1...SelectionCommand.selectionLimit).contains(r.length),
            r.location <= Int.max - r.length
        else { throw SelectionIssue.unsupported }
        return NSRange(location: r.location, length: r.length)
    }

    private func selection(_ field: AXUIElement) throws -> NSRange {
        let first = try range(attribute(field, kAXSelectedTextRangeAttribute))
        if let multiple = try attribute(field, kAXSelectedTextRangesAttribute, optional: true) {
            guard let values = multiple as? [AnyObject], values.count == 1,
                try range(values[0]) == first
            else { throw SelectionIssue.unsupported }
        }
        return first
    }

    private func writable(_ field: AXUIElement, _ name: String) -> Bool {
        var yes = DarwinBoolean(false)
        return AXUIElementIsAttributeSettable(field, name as CFString, &yes) == .success && yes.boolValue
    }

    /// Inspect just the frontmost TextEdit document's focused text area.
    /// Never request a list of windows, screen contents, a title, a path or
    /// the value of the field. Even on replacement, validate the identity
    /// and range before asking the application for the selected substring.
    func read(matching expected: SelectionTarget<Handle>?) throws -> TextInspection<Handle> {
        guard permitted else { throw SelectionIssue.permission }
        let identity = try frontmost()
        if let expected, expected.app != identity { throw SelectionIssue.changed }
        let app = AXUIElementCreateApplication(identity.pid)
        guard AXUIElementSetMessagingTimeout(app, 0.4) == .success, try bool(app, kAXFrontmostAttribute)
        else { throw SelectionIssue.changed }
        let window = try element(app, kAXFocusedWindowAttribute, pid: identity.pid)
        let field = try element(app, kAXFocusedUIElementAttribute, pid: identity.pid)
        if let expected, expected.window != window || expected.field != field { throw SelectionIssue.changed }
        let area = field.object
        guard try string(window.object, kAXRoleAttribute) == kAXWindowRole,
            try string(window.object, kAXSubroleAttribute) == kAXStandardWindowSubrole,
            try element(area, kAXWindowAttribute, pid: identity.pid) == window,
            try string(area, kAXRoleAttribute) == kAXTextAreaRole
        else { throw SelectionIssue.unsupported }
        let subrole = try attribute(area, kAXSubroleAttribute, optional: true)
        guard subrole == nil || (subrole as? String) == "AXUnknown" else { throw SelectionIssue.unsupported }
        let sensitive = NSAccessibility.Attribute.containsProtectedContent.rawValue
        for element in [app, window.object, area] where try bool(element, sensitive, allowMissing: true) {
            throw SelectionIssue.unsupported
        }
        let editableSelection = writable(area, kAXSelectedTextAttribute)
        // Probe writability only. Never request or set the whole-field value.
        let editable = editableSelection || writable(area, kAXValueAttribute)
        guard
            let target = try Target(
                app: identity, window: window, field: field, range: selection(area), role: kAXTextAreaRole,
                subrole: subrole as? String, protected: false,
                enabled: bool(area, kAXEnabledAttribute), focused: bool(area, kAXFocusedAttribute),
                editable: editable, singleSelection: true, canReplace: editableSelection)
        else { throw SelectionIssue.unsupported }
        if let expected, target != expected { throw SelectionIssue.changed }
        guard permitted, try frontmost() == identity,
            let inspected = try TextInspection(target: target, original: string(area, kAXSelectedTextAttribute)),
            try selection(area) == target.range, try frontmost() == identity
        else { throw SelectionIssue.changed }
        return inspected
    }

    /// No simulated keys, general AX actions, cursor movement, clipboard
    /// operations or retries. A failed write can have an uncertain outcome.
    func replace(_ current: TextInspection<Handle>, with text: String) throws {
        let target = current.target
        let field = target.field.object
        guard target.canReplace, permitted, try frontmost() == target.app,
            writable(field, kAXSelectedTextAttribute), try bool(field, kAXFocusedAttribute),
            try selection(field) == target.range,
            try string(field, kAXSelectedTextAttribute).utf8.elementsEqual(current.original.utf8),
            try frontmost() == target.app
        else { throw SelectionIssue.changed }
        guard
            AXUIElementSetAttributeValue(field, kAXSelectedTextAttribute as CFString, text as CFString) == .success
        else { throw SelectionIssue.uncertain }
    }
}
