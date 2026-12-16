import AppKit
import UserNotifications
import WebKit

@MainActor
private final class MacNotificationDelivery: NotificationDelivery {
    let center = UNUserNotificationCenter.current()

    func permission() async -> NotificationPermission {
        let settings = await center.notificationSettings()
        switch settings.authorizationStatus {
        case .authorized, .provisional: return .granted
        case .denied: return .denied
        case .notDetermined: return .undecided
        @unknown default: return .unavailable
        }
    }

    func askPermission() async -> NotificationPermission {
        do {
            _ = try await center.requestAuthorization(options: [.alert])
            return await permission()
        } catch {
            return .unavailable
        }
    }

    func deliver(_ alert: CompletionAlert) async throws {
        let content = UNMutableNotificationContent()
        content.title = "OpenDawn"
        content.body = alert.text
        try await center.add(UNNotificationRequest(identifier: alert.identifier, content: content, trigger: nil))
    }

    func clear(scope: String) async {
        let prefix = CompletionNotifications.prefix(scope)
        let delivered = await center.deliveredNotifications()
        let ids = delivered.map(\.request.identifier).filter { $0.hasPrefix(prefix) }
        if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
    }
}

/// The notification bridge accepts only status, explicit opt-in/out and anonymous completion signals.
@MainActor
final class NativeNotifications: NSObject, WKScriptMessageHandlerWithReply, UNUserNotificationCenterDelegate {
    private static let handler = "opendawnNotifications"
    private let policy: WorkspacePolicy
    private let service: CompletionNotifications
    private let openWorkspace: () -> Void
    private weak var webView: WKWebView?
    private var pendingID: String?
    private var listenerReady = false

    init(root: String, web: Endpoint, openWorkspace: @escaping () -> Void) {
        let delivery = MacNotificationDelivery()
        policy = WorkspacePolicy(endpoint: web)
        service = CompletionNotifications(preference: NotificationPreference(root: root), delivery: delivery)
        self.openWorkspace = openWorkspace
        super.init()
        delivery.center.delegate = self
    }

    func attach(_ view: WKWebView) {
        detach()
        webView = view
        view.configuration.userContentController.addScriptMessageHandler(
            self, contentWorld: .page, name: Self.handler)
    }

    func detach() {
        webView?.configuration.userContentController.removeScriptMessageHandler(
            forName: Self.handler, contentWorld: .page)
        webView = nil
        listenerReady = false
    }

    func navigating() { listenerReady = false }

    private var hidden: Bool {
        guard let window = webView?.window else { return false }
        return NSApp.isHidden || window.isMiniaturized || !window.isVisible
    }

    private func confirm() async -> Bool {
        guard let window = webView?.window, NSApp.isActive, !hidden, window.attachedSheet == nil else {
            return false
        }
        let alert = NSAlert()
        alert.messageText = "Allow completion alerts?"
        alert.informativeText =
            "OpenDawn can tell you when a reply or review is ready while the window is hidden. Alerts omit message text and account information."
        alert.addButton(withTitle: "Allow")
        alert.addButton(withTitle: "Cancel")
        return await alert.beginSheetModal(for: window) == .alertFirstButtonReturn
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
        guard message.name == Self.handler, let view = webView, message.webView === view,
            let url = view.url, policy.isWorkspace(url),
            let command = NotificationCommand(message.body, trustedMainFrame: trusted)
        else { return replyHandler(nil, "Unsupported notification request.") }
        Task { @MainActor [weak self, weak view] in
            guard let self, let view, self.webView === view else {
                return replyHandler(nil, "The workspace closed.")
            }
            do {
                let result = try await self.service.handle(
                    command, hidden: { self.hidden }, confirm: { await self.confirm() })
                replyHandler(result, nil)
                if command == .disable { self.pendingID = nil }
                if command == .status && self.webView === view {
                    self.listenerReady = true
                    self.deliverClick()
                }
            } catch {
                replyHandler(nil, "Couldn’t update local notification preferences.")
            }
        }
    }

    /// The app registers its event listener before sending status. Queue cold-start clicks until then.
    func deliverClick() {
        guard listenerReady, let id = pendingID, let view = webView,
            let url = view.url, policy.isWorkspace(url), !hidden
        else { return }
        pendingID = nil
        view.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('opendawn-notification-open', {detail: {id: messageId}}));",
            arguments: ["messageId": id], in: nil, in: .page
        ) { [weak self] result in
            if case .failure = result, self?.pendingID == nil { self?.pendingID = id }
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let identifier = response.notification.request.identifier
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else {
            return completionHandler()
        }
        Task { @MainActor [weak self] in
            defer { completionHandler() }
            guard let self, let id = self.service.messageID(for: identifier) else { return }
            self.pendingID = id
            self.openWorkspace()
            self.deliverClick()
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        let identifier = notification.request.identifier
        Task { @MainActor [weak self] in
            guard let self, self.hidden, self.service.messageID(for: identifier) != nil else {
                return completionHandler([])
            }
            completionHandler([.banner, .list])
        }
    }
}
