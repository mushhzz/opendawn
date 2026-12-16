import AppKit
import WebKit

/// One short-lived selection from one system app. WebKit cannot ask for
/// arbitrary AX attributes, app identifiers, keystrokes or a document.
@MainActor
final class NativeTextTools: NSObject, WKScriptMessageHandlerWithReply {
    private static let name = "opendawnTextEdit"
    private static let world = WKContentWorld.world(name: "OpenDawnTextSelectionGesture")

    private struct Operation {
        let id: UUID
        let url: URL
        let command: SelectionCommand
        let reply: (Any?, String?) -> Void
    }

    private let policy: WorkspacePolicy
    private let root: String
    private let flow = TextSelectionFlow(TextEditAccess())
    private weak var webView: WKWebView?
    private var operation: Operation?
    private var panel: SelectionPanel?
    private var panelTimer: Task<Void, Never>?
    private var grantTimer: Task<Void, Never>?
    private var grantURL: URL?

    init(root: String, web: Endpoint) {
        self.policy = WorkspacePolicy(endpoint: web)
        self.root = root
        super.init()
    }

    static func configure(_ configuration: WKWebViewConfiguration) {
        configuration.userContentController.addUserScript(
            WKUserScript(
                source: SelectionCommand.gestureScript,
                injectionTime: .atDocumentStart, forMainFrameOnly: true, in: world))
    }

    func attach(_ view: WKWebView) {
        webView = view
        view.configuration.userContentController.addScriptMessageHandler(
            self, contentWorld: .page, name: Self.name)
    }

    func detach() {
        cancel()
        webView?.configuration.userContentController.removeScriptMessageHandler(
            forName: Self.name, contentWorld: .page)
        webView = nil
    }

    private func revoke() {
        grantTimer?.cancel()
        grantTimer = nil
        grantURL = nil
        flow.clear()
    }

    private func finish(_ result: [String: Any], keepGrant: Bool = false) {
        let reply = operation?.reply
        operation = nil
        panelTimer?.cancel()
        panelTimer = nil
        panel?.dismiss()
        panel = nil
        if !keepGrant { revoke() }
        reply?(result, nil)
    }

    func cancel(redact: Bool = true) {
        finish(SelectionIssue.cancelled.reply)
        if redact, let view = webView, let url = view.url, policy.isWorkspace(url) {
            view.callAsyncJavaScript(
                "window.dispatchEvent(new Event('opendawn-clear-selection'))", arguments: [:],
                in: nil, in: .page, completionHandler: nil)
        }
    }

    private func visible(_ url: URL, active: Bool = false) -> Bool {
        guard let view = webView, view.url == url, !view.isLoading, policy.isWorkspace(url),
            let window = view.window, !NSApp.isHidden, window.isVisible, !window.isMiniaturized,
            window.attachedSheet == nil
        else { return false }
        return !active || (NSApp.isActive && window.isKeyWindow)
    }

    /// Check the private workspace identity every time the native panel
    /// opens and again at each user decision. Resuming after navigation,
    /// cancellation or a replaced localhost server cannot complete an action.
    private func verified(_ id: UUID, active: Bool = false) async -> Bool {
        guard let op = operation, op.id == id, visible(op.url, active: active),
            await WorkspaceIdentity.verify(root: root, web: policy.endpoint),
            operation?.id == id, visible(op.url, active: active)
        else {
            if operation?.id == id { finish(SelectionIssue.unavailable.reply) }
            return false
        }
        return true
    }

    func userContentController(
        _ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        let frame = message.frameInfo
        let origin = frame.securityOrigin
        let trusted =
            frame.isMainFrame
            && policy.isLocalOrigin(scheme: origin.protocol, host: origin.host, port: origin.port)
        guard message.name == Self.name, let view = webView, message.webView === view,
            let url = view.url, policy.isWorkspace(url),
            let command = SelectionCommand(message.body, trusted: trusted)
        else { return replyHandler(SelectionIssue.unavailable.reply, nil) }
        if command == .cancel {
            cancel(redact: false)
            return replyHandler(SelectionIssue.cancelled.reply, nil)
        }
        guard operation == nil, visible(url, active: true) else {
            return replyHandler(SelectionIssue.unavailable.reply, nil)
        }
        let id = UUID()
        operation = Operation(id: id, url: url, command: command, reply: replyHandler)
        view.callAsyncJavaScript(
            "return globalThis.opendawnTakeTextGesture?.() ?? ''",
            arguments: [:], in: frame, in: Self.world
        ) { [weak self] result in
            guard let self, self.operation?.id == id else { return }
            guard case .success(let value) = result,
                command.accepts(gesture: value as? String, foreground: self.visible(url, active: true))
            else { return self.finish(SelectionIssue.unavailable.reply) }
            Task { @MainActor [weak self] in
                guard let self, await self.verified(id, active: true) else { return }
                self.present(id)
            }
        }
    }

    private func present(_ id: UUID) {
        guard let op = operation, op.id == id, let parent = webView?.window else { return }
        guard flow.permitted else { return finish(SelectionIssue.permission.reply) }
        let page: SelectionPanel.Page
        switch op.command {
        case .capture:
            revoke()
            page = .capture
        case .apply:
            guard op.url == grantURL else { return finish(SelectionIssue.expired.reply) }
            do {
                page = .replace(try flow.review(op.command))
            } catch {
                return finish(((error as? SelectionIssue) ?? .unavailable).reply)
            }
        case .cancel: return cancel(redact: false)
        }
        let sheet = SelectionPanel(page, parent: parent)
        panel = sheet
        sheet.onCancel = { [weak self] in
            guard let self, self.operation?.id == id else { return }
            self.finish(SelectionIssue.cancelled.reply, keepGrant: self.flow.hasGrant)
        }
        sheet.onAction = { [weak self, weak sheet] in
            guard let self, let sheet, self.operation?.id == id else { return }
            sheet.busy(true)
            Task { @MainActor [weak self] in
                guard let self, await self.verified(id) else { return }
                self.proceed(id)
            }
        }
        panelTimer = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .seconds(90)) } catch { return }
            guard let self, self.operation?.id == id else { return }
            self.finish(SelectionIssue.expired.reply)
        }
        sheet.present()
    }

    private func proceed(_ id: UUID) {
        guard let op = operation, op.id == id, let panel else { return }
        do {
            switch panel.page {
            case .capture:
                let original = try flow.inspect()
                panel.show(.preview(original))
            case .preview:
                let reply = try flow.share()
                grantURL = op.url
                grantTimer = Task { @MainActor [weak self] in
                    do { try await Task.sleep(for: .seconds(300)) } catch { return }
                    self?.cancel()
                }
                finish(reply, keepGrant: true)
                // The "Use in OpenDawn" button returns to our own editor.
                NSApp.activate(ignoringOtherApps: true)
                webView?.window?.makeKeyAndOrderFront(nil)
            case .replace(let review):
                try flow.confirm(review)
                finish(["status": "replaced"])
            }
        } catch {
            let issue = (error as? SelectionIssue) ?? .unavailable
            if case .capture = panel.page, issue == .changed || issue == .unsupported {
                panel.retry(
                    issue == .changed
                        ? "Bring the original Apple TextEdit app to the front before clicking Read Selection."
                        : "Select one editable passage in a TextEdit document. Or cancel and paste the text in OpenDawn."
                )
                return
            }
            finish(issue.reply)
        }
    }
}
