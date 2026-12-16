import AppKit
import CryptoKit
import ServiceManagement
import WebKit

@MainActor
private final class MacSystem: MacPreferenceDriver {
    private let key: String
    private let packaged: Bool
    private var sleepToken: NSObjectProtocol?

    init(root: String, packaged: Bool) {
        self.packaged = packaged
        let folder =
            ProcessInfo.processInfo.environment["OPENDAWN_DATA_DIR"].flatMap { $0.isEmpty ? nil : $0 } ?? ".data"
        let base = URL(fileURLWithPath: root, isDirectory: true)
        let directory = URL(fileURLWithPath: folder, isDirectory: true, relativeTo: base).standardizedFileURL
        let digest = SHA256.hash(data: Data(directory.path.utf8))
        key = "OpenDawnMacOptions.v1." + Data(digest).base64EncodedString()
    }

    var options: MacOptions {
        get {
            guard let data = UserDefaults.standard.data(forKey: key),
                let saved = try? JSONDecoder().decode(MacOptions.self, from: data)
            else { return MacOptions() }
            return saved
        }
        set {
            if let data = try? JSONEncoder().encode(newValue) {
                UserDefaults.standard.set(data, forKey: key)
            }
        }
    }

    var login: MacLogin {
        guard packaged else { return .developer }
        let path = Bundle.main.bundleURL.resolvingSymlinksInPath()
        let readOnly = try? path.resourceValues(forKeys: [.volumeIsReadOnlyKey]).volumeIsReadOnly
        if path.pathComponents.contains("AppTranslocation") || readOnly == true {
            return .temporary
        }
        switch SMAppService.mainApp.status {
        case .enabled: return .on
        case .notRegistered: return .off
        case .requiresApproval: return .pending
        case .notFound: return .unavailable
        @unknown default: return .unavailable
        }
    }

    func registerLogin(_ enabled: Bool) throws {
        if enabled {
            try SMAppService.mainApp.register()
        } else {
            try SMAppService.mainApp.unregister()
        }
    }

    func manageLogin() {
        SMAppService.openSystemSettingsLoginItems()
    }

    func holdIdleSleep(_ enabled: Bool) {
        if enabled, sleepToken == nil {
            sleepToken = ProcessInfo.processInfo.beginActivity(
                options: [.idleSystemSleepDisabled], reason: "Finishing work in OpenDawn")
        } else if !enabled, let token = sleepToken {
            ProcessInfo.processInfo.endActivity(token)
            sleepToken = nil
        }
    }
}

/// Mac settings stay out of workspace data, exports and HTTP APIs. The native
/// launcher queries one activity bit even with its window closed, only by opt-in.
@MainActor
final class NativeMacPreferences: NSObject, WKScriptMessageHandlerWithReply {
    private static let name = "opendawnMacPreferences"
    private static let world = WKContentWorld.world(name: "OpenDawnMacPreferenceGesture")
    private let root: String
    private let workspace: WorkspacePolicy
    private let policy: MacPreferencePolicy
    private let show: (Bool, String) -> Void
    private weak var view: WKWebView?
    private var watcher: Task<Void, Never>?
    private var changing = false

    init(root: String, web: Endpoint, packaged: Bool, show: @escaping (Bool, String) -> Void) {
        self.root = root
        workspace = WorkspacePolicy(endpoint: web)
        policy = MacPreferencePolicy(MacSystem(root: root, packaged: packaged))
        self.show = show
        super.init()
    }

    static func configure(_ configuration: WKWebViewConfiguration) {
        configuration.userContentController.addUserScript(
            WKUserScript(
                source: MacPreferenceAction.gestureScript,
                injectionTime: .atDocumentStart, forMainFrameOnly: true, in: world))
    }

    func attach(_ view: WKWebView) {
        self.view = view
        view.configuration.userContentController.addScriptMessageHandler(
            self, contentWorld: .page, name: Self.name)
        render()
    }

    func detach() {
        view?.configuration.userContentController.removeScriptMessageHandler(
            forName: Self.name, contentWorld: .page)
        view = nil
        watcher?.cancel()
        watcher = nil
        policy.stop()
        show(policy.options.menu, "")
    }

    func render() {
        show(policy.options.menu, policy.label)
        guard view != nil, policy.options.usesActivity else {
            watcher?.cancel()
            watcher = nil
            return
        }
        guard watcher == nil else { return }
        let web = workspace.endpoint
        watcher = Task { @MainActor [weak self, root] in
            while !Task.isCancelled {
                let valid = await WorkspaceIdentity.verify(root: root, web: web)
                let work = valid ? await web.opendawnWork() : nil
                guard !Task.isCancelled, let self else { return }
                self.policy.sample(work)
                self.show(self.policy.options.menu, self.policy.label)
                do { try await Task.sleep(for: .seconds(4)) } catch { return }
            }
        }
    }

    private func visible(_ view: WKWebView, url: URL) -> Bool {
        guard view === self.view, view.url == url, !view.isLoading,
            let window = view.window, window.isKeyWindow, window.isVisible,
            !window.isMiniaturized, window.attachedSheet == nil
        else { return false }
        return NSApp.isActive && !NSApp.isHidden
    }

    private func confirm(_ action: MacPreferenceAction, in window: NSWindow) async -> Bool {
        let add = action == .addLogin
        let alert = NSAlert()
        alert.messageText = add ? "Open OpenDawn at login?" : "Remove OpenDawn from Login Items?"
        alert.informativeText =
            add
            ? "Each time you log in, macOS will open this app and its local workspace. You can turn this off in Settings."
            : "This copy of OpenDawn will no longer start when you log in. Your workspace will stay on this Mac."
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: add ? "Open at Login" : "Remove")
        return await alert.beginSheetModal(for: window) == .alertSecondButtonReturn
    }

    func userContentController(
        _ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        let frame = message.frameInfo
        let origin = frame.securityOrigin
        let trusted =
            frame.isMainFrame
            && workspace.isLocalOrigin(scheme: origin.protocol, host: origin.host, port: origin.port)
        guard message.name == Self.name, let view, message.webView === view, let url = view.url,
            workspace.isWorkspace(url), let action = MacPreferenceAction(message.body, trusted: trusted)
        else { return replyHandler(nil, "Unavailable") }
        if action == .read {
            Task { @MainActor in
                guard await WorkspaceIdentity.verify(root: root, web: workspace.endpoint),
                    view === self.view, view.url == url
                else { return replyHandler(nil, "Unavailable") }
                replyHandler(policy.snapshot, nil)
            }
            return
        }
        guard !changing, visible(view, url: url), let window = view.window else {
            return replyHandler(nil, "Unavailable")
        }
        changing = true
        Task { @MainActor in
            defer { changing = false }
            let ticket =
                try? await view.callAsyncJavaScript(
                    "return globalThis.opendawnTakeMacGesture?.() ?? ''", arguments: [:], in: frame,
                    contentWorld: Self.world)
                as? String
            guard action.accepts(ticket, foreground: visible(view, url: url)),
                await WorkspaceIdentity.verify(root: root, web: workspace.endpoint), visible(view, url: url)
            else { return replyHandler(nil, "Unavailable") }
            var confirmed = false
            if action.needsConfirmation {
                confirmed = await confirm(action, in: window)
                if confirmed {
                    guard await WorkspaceIdentity.verify(root: root, web: workspace.endpoint),
                        visible(view, url: url)
                    else { return replyHandler(nil, "Unavailable") }
                }
            }
            let issue = policy.apply(
                action, ticket: ticket, foreground: visible(view, url: url), confirmed: confirmed)
            render()
            var response = policy.snapshot
            if let issue { response["issue"] = issue }
            replyHandler(response, nil)
        }
    }
}
