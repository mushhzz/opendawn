import AppKit
import WebKit

/// The page can configure access. Only an independently verified review from the private channel
/// can ask for a final, one-item confirmation.
@MainActor
final class NativeAppleSources: NSObject, WKScriptMessageHandlerWithReply {
    private static let name = "opendawnApple"
    private let policy: WorkspacePolicy
    private let session: AppleSession
    private weak var webView: WKWebView?

    init(root: String, web: Endpoint) {
        policy = WorkspacePolicy(endpoint: web)
        session = AppleSession(root: root, port: web.port, reader: EventKitReader())
        super.init()
        session.confirmCreation = { [weak self] item in
            guard let self else { return .unavailable }
            let event = item.grant.service == .calendar
            return await self.confirmItem(
                title: event ? "Create this event?" : "Create this reminder?",
                details: "Check the destination and details. The item may sync to other devices or people sharing this destination.",
                preview: item.preview, button: event ? "Create Event" : "Create Reminder")
        }
        session.confirmChange = { [weak self] change in
            guard let self else { return .unavailable }
            let event = change.receipt.original.grant.service == .calendar
            let name = event ? "Event" : "Reminder"
            let verb = change.removing ? "Delete" : "Reschedule"
            return await self.confirmItem(
                title: verb + " this local " + name.lowercased() + "?",
                details: change.removing ? "This removes one item created by OpenDawn. OpenDawn cannot undo a deletion."
                    : "Check the original time and the new time for this one item.",
                preview: change.preview, button: verb + " " + name, destructive: change.removing)
        }
    }

    func attach(_ view: WKWebView) {
        detach()
        webView = view
        view.configuration.userContentController.addScriptMessageHandler(
            self, contentWorld: .page, name: Self.name)
        resume()
    }

    func resume() {
        guard webView != nil else { return }
        session.resume()
    }

    func detach() {
        webView?.configuration.userContentController.removeScriptMessageHandler(
            forName: Self.name, contentWorld: .page)
        webView = nil
        session.stop()
    }

    private func confirm(_ service: AppleService) async -> Bool {
        guard let view = webView, let url = view.url, policy.isWorkspace(url), let window = view.window,
            NSApp.isActive, window.isVisible, !window.isMiniaturized, window.attachedSheet == nil
        else { return false }
        let alert = NSAlert()
        alert.messageText = "Connect Apple " + service.label + "?"
        let records = service == .calendar ? "events from your calendars" : "incomplete reminders from your lists"
        alert.informativeText =
            "OpenDawn can read " + records
            + " for searches and briefings while the app is open. Results may be shared with your selected AI provider. macOS requires Full Access to read this data. OpenDawn starts in read-only mode."
        alert.addButton(withTitle: "Continue")
        alert.addButton(withTitle: "Cancel")
        let decision = await alert.beginSheetModal(for: window)
        return decision == .alertFirstButtonReturn && webView === view && view.url == url && window.isVisible
    }

    private func confirmPermission(_ service: AppleService, destination: AppleDestination) async -> Bool {
        guard let view = webView, let url = view.url, policy.isWorkspace(url), let window = view.window,
            NSApp.isActive, window.isVisible, !window.isMiniaturized, window.attachedSheet == nil
        else { return false }
        let alert = NSAlert()
        let noun = service == .calendar ? "events" : "reminders"
        alert.messageText = "Allow new " + noun + " this session?"
        alert.informativeText =
            "OpenDawn can prepare one item at a time in “" + destination.label
            + "”. Each item needs a review in chat and a separate confirmation here. This destination may sync or be shared. For an unchanged local item OpenDawn creates here, you can separately review and confirm a single reschedule or deletion. Quitting turns creation and changes off."
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "Allow for This Session")
        let answer = await alert.beginSheetModal(for: window)
        return answer == .alertSecondButtonReturn && webView === view && view.url == url && NSApp.isActive
            && window.isVisible && !window.isMiniaturized
    }

    private func confirmItem(
        title: String, details: String, preview: String, button: String, destructive: Bool = false
    ) async -> AppleWriteDecision {
        guard !Task.isCancelled, let view = webView, let url = view.url, policy.isWorkspace(url),
            let window = view.window,
            NSApp.isActive, window.isVisible, !window.isMiniaturized, window.attachedSheet == nil
        else { return .unavailable }
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = details + " This confirmation expires in 45 seconds."
        if destructive { alert.alertStyle = .warning }
        let width = max(240, min(460, window.frame.width - 96))
        let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: width, height: 180))
        scroll.hasVerticalScroller = true
        scroll.borderType = .bezelBorder
        let text = NSTextView(frame: NSRect(x: 0, y: 0, width: width - 18, height: 178))
        text.isEditable = false
        text.isSelectable = true
        text.isRichText = false
        text.isAutomaticLinkDetectionEnabled = false
        text.isHorizontallyResizable = false
        text.isVerticallyResizable = true
        text.autoresizingMask = [.width]
        text.textContainer?.widthTracksTextView = true
        text.textContainerInset = NSSize(width: 6, height: 6)
        text.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
        text.string = preview
        scroll.documentView = text
        alert.accessoryView = scroll
        // The default button is deliberately Cancel. Return cannot accidentally save an item.
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: button).hasDestructiveAction = destructive
        let timer = Task { @MainActor in
            do { try await Task.sleep(for: .seconds(45)) } catch { return }
            if window.attachedSheet === alert.window { window.endSheet(alert.window, returnCode: .abort) }
        }
        defer { timer.cancel() }
        let answer = await withTaskCancellationHandler {
            await alert.beginSheetModal(for: window)
        } onCancel: {
            Task { @MainActor in
                if window.attachedSheet === alert.window { window.endSheet(alert.window, returnCode: .cancel) }
            }
        }
        if answer == .abort { return .expired }
        guard answer == .alertSecondButtonReturn, !Task.isCancelled, webView === view, view.url == url,
            NSApp.isActive, window.isVisible, !window.isMiniaturized
        else { return .cancel }
        return .confirm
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
        let service = AppleService.request(message.body, trustedMainFrame: trusted)
        let creation = AppleCreationPermission(message.body, trustedMainFrame: trusted)
        guard message.name == Self.name, let view = webView, view === message.webView,
            let url = view.url, policy.isWorkspace(url), service != nil || creation != nil
        else { return replyHandler(nil, "Unsupported Apple source request.") }
        Task { @MainActor [weak self, weak view] in
            guard let self, let view, self.webView === view, view.url == url else {
                return replyHandler(nil, "The workspace closed.")
            }
            self.resume()
            let result: AppleConsent
            if let service {
                result = await self.session.enable(service) { await self.confirm(service) }
            } else if let creation {
                result = await self.session.configure(creation) { destination in
                    await self.confirmPermission(creation.service, destination: destination)
                }
            } else {
                return replyHandler(nil, "Unsupported Apple source request.")
            }
            replyHandler(result.reply, nil)
        }
    }
}
