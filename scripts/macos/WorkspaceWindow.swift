import AppKit
import UniformTypeIdentifiers
import WebKit

/// Own one regular, resizable workspace window throughout the launcher process.
@MainActor
final class WorkspaceWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate,
    WKDownloadDelegate, WKScriptMessageHandlerWithReply
{
    let window: NSWindow
    private let view: WKWebView
    private let microphoneWorld = WKContentWorld.world(name: "OpenDawnMicrophone")
    private let folderWorld = WKContentWorld.world(name: "OpenDawnFolder")
    private static let folderHandler = "opendawnFolderPicker"
    private var folderRequest: UUID?
    private weak var folderPanel: NSOpenPanel?
    private let policy: WorkspacePolicy
    private let root: String
    private let notifications: NativeNotifications
    private let apple: NativeAppleSources
    private let incoming: NativeFiles
    private let textTools: NativeTextTools
    private let preferences: NativeMacPreferences
    private let retry: () -> Void
    private let handoff: () -> Void
    private var needsLoad = true
    private var narrowFrame: CGRect?
    private var downloads = [ObjectIdentifier: WKDownload]()
    private var closing = false

    init(
        root: String, web: Endpoint, notifications: NativeNotifications, apple: NativeAppleSources,
        incoming: NativeFiles, preferences: NativeMacPreferences,
        retry: @escaping () -> Void, handoff: @escaping () -> Void
    ) {
        self.root = root
        self.policy = WorkspacePolicy(endpoint: web)
        self.notifications = notifications
        self.apple = apple
        self.incoming = incoming
        self.textTools = NativeTextTools(root: root, web: web)
        self.preferences = preferences
        self.retry = retry
        self.handoff = handoff
        let configuration = WKWebViewConfiguration()
        // The long-lived web view retains session state between hide and reopen. SQLite owns persistent data.
        configuration.websiteDataStore = .nonPersistent()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        FinderPage.configure(configuration)
        NativeTextTools.configure(configuration)
        NativeMacPreferences.configure(configuration)
        configuration.userContentController.addUserScript(
            WKUserScript(
                source: WorkspacePolicy.microphoneGestureScript,
                injectionTime: .atDocumentStart, forMainFrameOnly: true, in: microphoneWorld))
        configuration.userContentController.addUserScript(
            WKUserScript(
                source: WorkspacePolicy.folderGestureScript,
                injectionTime: .atDocumentStart, forMainFrameOnly: true, in: folderWorld))
        // Let loopback completion events arrive when hidden without asking macOS to stay awake.
        if #available(macOS 14.0, *) { configuration.preferences.inactiveSchedulingPolicy = .throttle }
        view = WKWebView(frame: .zero, configuration: configuration)
        let visible = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1440, height: 900)
        let initial = NSRect(
            x: 0, y: 0, width: min(1500, visible.width * 0.93), height: min(960, visible.height * 0.90))
        window = NSWindow(
            contentRect: initial, styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered, defer: false)
        super.init()
        window.delegate = self
        window.title = "OpenDawn"
        window.titlebarAppearsTransparent = true
        window.collectionBehavior = [.fullScreenPrimary]
        window.contentMinSize = NSSize(width: 360, height: 460)
        window.isReleasedWhenClosed = false
        window.isRestorable = false
        window.contentView = view
        window.initialFirstResponder = view
        window.center()
        view.navigationDelegate = self
        view.uiDelegate = self
        view.allowsBackForwardNavigationGestures = true
        view.allowsLinkPreview = false
        notifications.attach(view)
        apple.attach(view)
        textTools.attach(view)
        preferences.attach(view)
        view.configuration.userContentController.addScriptMessageHandler(
            self, contentWorld: .page, name: Self.folderHandler)
        NotificationCenter.default.addObserver(
            self, selector: #selector(workspaceHidden), name: NSApplication.didHideNotification, object: NSApp)
        for name in [
            NSWorkspace.willSleepNotification, NSWorkspace.screensDidSleepNotification,
            NSWorkspace.sessionDidResignActiveNotification,
        ] {
            NSWorkspace.shared.notificationCenter.addObserver(
                self, selector: #selector(endVoiceSession), name: name, object: nil)
        }
    }

    var browserURL: URL { policy.browserURL(for: view.url) }
    var visible: Bool { window.isVisible && !window.isMiniaturized && !NSApp.isHidden }

    /// The command only opens the opt-in panel. It does not authorize audio capture.
    func showVoiceChat() {
        guard !closing, window.attachedSheet == nil else { return }
        if !visible { present(reload: false) }
        guard let url = view.url, policy.isWorkspace(url) else { return }
        window.makeKeyAndOrderFront(nil)
        view.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('opendawn-open-voice'))",
            arguments: [:], in: nil, in: .page, completionHandler: nil)
    }

    func present(reload: Bool) {
        apple.resume()
        if window.isMiniaturized { window.deminiaturize(nil) }
        NSApp.unhide(nil)
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(view)
        // Do not reload on ordinary reopen. Drafts, scroll position, unsaved edits and chat history stay put.
        if needsLoad || reload {
            notifications.navigating()
            needsLoad = false
            view.load(URLRequest(url: browserURL, cachePolicy: .reloadIgnoringLocalCacheData))
        }
        notifications.deliverClick()
        incoming.present(in: window, on: FinderPage(view: view, policy: policy)) { [root, policy] in
            await WorkspaceIdentity.verify(root: root, web: policy.endpoint)
        }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard sender.attachedSheet == nil else { return false }
        textTools.cancel()
        incoming.cancel()
        cancelFolderPicker()
        interruptVoice(end: false)
        sender.orderOut(nil)
        return false
    }

    func hide() {
        guard window.attachedSheet == nil else { return }
        textTools.cancel()
        incoming.cancel()
        cancelFolderPicker()
        interruptVoice(end: false)
        window.orderOut(nil)
    }

    func windowWillMiniaturize(_ notification: Notification) {
        textTools.cancel()
        incoming.cancel()
        cancelFolderPicker()
        interruptVoice(end: false)
    }
    func windowDidChangeOcclusionState(_ notification: Notification) {
        if !closing && !window.occlusionState.contains(.visible) { interruptVoice(end: false) }
    }
    @objc private func workspaceHidden(_ notification: Notification) {
        textTools.cancel()
        incoming.cancel()
        cancelFolderPicker()
        interruptVoice(end: false)
    }
    @objc private func endVoiceSession(_ notification: Notification) {
        textTools.cancel()
        incoming.cancel()
        cancelFolderPicker()
        interruptVoice(end: true)
    }

    private func interruptVoice(end: Bool) {
        if view.microphoneCaptureState != .none {
            view.setMicrophoneCaptureState(.none, completionHandler: nil)
        }
        guard let url = view.url, policy.isWorkspace(url) else { return }
        view.callAsyncJavaScript(
            "document.dispatchEvent(new Event('opendawn-release-microphone')); window.dispatchEvent(new Event(action))",
            arguments: ["action": end ? "opendawn-end-voice" : "opendawn-pause-voice"],
            in: nil, in: .page, completionHandler: nil)
    }

    func adjustZoom(_ delta: CGFloat) {
        view.pageZoom = delta == 0 ? 1 : min(2, max(0.65, view.pageZoom + delta))
    }

    func toggleWidth() {
        guard let bounds = window.screen?.visibleFrame, !window.styleMask.contains(.fullScreen) else {
            return
        }
        var frame = window.frame
        if let previous = narrowFrame, abs(frame.width - bounds.width) < 2 {
            frame.size.width = min(previous.width, bounds.width)
            frame.origin.x = max(bounds.minX, min(previous.minX, bounds.maxX - frame.width))
            narrowFrame = nil
        } else {
            narrowFrame = frame
            frame.origin.x = bounds.minX
            frame.size.width = bounds.width
        }
        window.setFrame(frame, display: true, animate: true)
    }

    func stop() {
        closing = true
        incoming.cancel()
        NotificationCenter.default.removeObserver(self)
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        interruptVoice(end: true)
        notifications.detach()
        apple.detach()
        textTools.detach()
        preferences.detach()
        view.configuration.userContentController.removeScriptMessageHandler(
            forName: Self.folderHandler, contentWorld: .page)
        cancelFolderPicker()
        if let sheet = window.attachedSheet { window.endSheet(sheet, returnCode: .cancel) }
        view.stopLoading()
        for download in downloads.values { download.cancel(nil) }
        downloads.removeAll()
        view.navigationDelegate = nil
        view.uiDelegate = nil
        window.orderOut(nil)
    }

    private func trusted(_ frame: WKFrameInfo) -> Bool {
        let origin = frame.securityOrigin
        return frame.isMainFrame
            && policy.isLocalOrigin(scheme: origin.protocol, host: origin.host, port: origin.port)
    }

    private func ask(_ title: String, _ detail: String, action: String, perform: @escaping () -> Void) {
        guard !closing, visible, window.attachedSheet == nil else { return }
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = detail
        alert.addButton(withTitle: action)
        alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: window) { [weak self] result in
            guard let self, !self.closing, result == .alertFirstButtonReturn else { return }
            perform()
        }
    }

    private func browserOption(_ title: String, _ detail: String) {
        ask(title, detail, action: "Open in Browser", perform: handoff)
    }

    private func loadingFailed() {
        needsLoad = true
        guard !closing, visible, window.attachedSheet == nil else { return }
        let alert = NSAlert()
        alert.messageText = "Couldn’t load OpenDawn"
        alert.informativeText = "Retry the local workspace or open it in your default browser."
        alert.addButton(withTitle: "Retry")
        alert.addButton(withTitle: "Open in Browser")
        alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: window) { [weak self] result in
            guard let self, !self.closing else { return }
            switch result {
            case .alertFirstButtonReturn: self.retry()
            case .alertSecondButtonReturn: self.handoff()
            default: break
            }
        }
    }

    private func external(_ url: URL, consent: Bool) {
        guard !closing, visible else { return }
        let launch = { [weak self] in
            if !NSWorkspace.shared.open(url) {
                self?.browserOption("Couldn’t open the link", "Check your default browser and try again.")
            }
        }
        if consent {
            ask(
                "Continue with Google in your browser?",
                "Sign in at accounts.google.com. After consent, your connected account will appear in OpenDawn.",
                action: "Continue", perform: launch)
        } else {
            launch()
        }
    }

    private func decision(for action: WKNavigationAction) -> WorkspacePolicy.Navigation {
        guard let url = action.request.url, !closing else { return .block }
        return policy.route(
            url, trustedMainSource: trusted(action.sourceFrame),
            targetIsMain: action.targetFrame?.isMainFrame, link: action.navigationType == .linkActivated,
            download: action.shouldPerformDownload, method: action.request.httpMethod)
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        let result = decision(for: action)
        switch result {
        case .workspace, .preview: decisionHandler(.allow)
        case .download: decisionHandler(.download)
        case .external, .googleConsent:
            decisionHandler(.cancel)
            if let url = action.request.url { external(url, consent: result == .googleConsent) }
        case .block: decisionHandler(.cancel)
        }
    }

    // Some WebKit versions deliver target="_blank" directly to the UI delegate. Never create a second web view.
    func webView(
        _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
        for action: WKNavigationAction, windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        let route = decision(for: action)
        if route == .external || route == .googleConsent, let url = action.request.url {
            external(url, consent: route == .googleConsent)
        }
        return nil
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor navigation: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        guard !closing, let url = navigation.response.url else { return decisionHandler(.cancel) }
        if !navigation.isForMainFrame {
            let preview = ["about:srcdoc", "about:blank"].contains(url.absoluteString)
            return decisionHandler(preview ? .allow : .cancel)
        }
        guard policy.isWorkspace(url), navigation.canShowMIMEType,
            let response = navigation.response as? HTTPURLResponse, response.statusCode == 200,
            response.mimeType?.lowercased() == "text/html"
        else {
            decisionHandler(.cancel)
            if policy.isWorkspace(url) { loadingFailed() }
            return
        }
        decisionHandler(.allow)
    }

    func webView(
        _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
        withError error: Error
    ) {
        let failure = error as NSError
        if failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled { return }
        // WebKit reports a deliberately cancelled external navigation as a policy-change interruption.
        if failure.domain == "WebKitErrorDomain" && failure.code == 102 { return }
        loadingFailed()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if (error as? URLError)?.code != .cancelled { loadingFailed() }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        textTools.cancel(redact: false)
        incoming.cancel()
        cancelFolderPicker()
        loadingFailed()
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        textTools.cancel()
        incoming.cancelReview()
        cancelFolderPicker()
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { notifications.navigating() }

    func webView(
        _ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        completionHandler(.cancelAuthenticationChallenge, nil)
    }

    func webView(
        _ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        guard webView === view, type == .microphone, trusted(frame),
            let url = view.url, policy.isWorkspace(url), visible, !closing,
            policy.isLocalOrigin(scheme: origin.protocol, host: origin.host, port: origin.port)
        else { return decisionHandler(.deny) }
        // Confirm the gesture in the isolated world, then recheck the document and
        // window in case a navigation or dismissal raced the permission request.
        view.callAsyncJavaScript(
            "return globalThis.opendawnAllowsMicrophone?.() === true",
            arguments: [:], in: frame, in: microphoneWorld
        ) { [weak self, weak webView] result in
            guard let self, let webView, webView === self.view, webView.url == url,
                case .success(let answer) = result,
                self.policy.canAskForMicrophone(
                    workspace: webView.url, trustedMainFrame: self.trusted(frame),
                    microphoneOnly: type == .microphone,
                    foreground: !self.closing && self.visible && NSApp.isActive
                        && self.window.isKeyWindow && self.window.attachedSheet == nil,
                    scheme: origin.protocol, host: origin.host, port: origin.port,
                    explicitAction: answer as? Bool == true)
            else { return decisionHandler(.deny) }
            // WebKit and macOS own the prompt and revocation. Never pre-grant capture.
            decisionHandler(.prompt)
        }
    }

    private func cancelFolderPicker() {
        folderRequest = nil
        if let sheet = folderPanel, window.attachedSheet === sheet {
            window.endSheet(sheet, returnCode: .cancel)
        }
        folderPanel = nil
    }

    private var canPresentFolderPicker: Bool {
        !closing && visible && NSApp.isActive && window.isKeyWindow && window.attachedSheet == nil
            && !view.isLoading
    }

    /// This separate, gesture-bound panel fills in a path for review. File uploads never use it.
    func userContentController(
        _ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        let frame = message.frameInfo
        let unavailable = "Choose a folder from the active OpenDawn window."
        guard message.name == Self.folderHandler, message.webView === view, trusted(frame),
            let url = view.url, policy.isWorkspace(url), canPresentFolderPicker, folderRequest == nil
        else { return replyHandler(nil, unavailable) }
        let request = UUID()
        folderRequest = request
        view.callAsyncJavaScript(
            "return globalThis.opendawnTakeFolderGesture?.() ?? ''",
            arguments: [:], in: frame, in: folderWorld
        ) { [weak self] answer in
            guard let self, self.folderRequest == request else {
                return replyHandler(["status": "cancelled"], nil)
            }
            guard case .success(let gesture) = answer, self.view.url == url,
                let purpose = self.policy.folderRequest(
                    message.body, workspace: url, trustedMainFrame: self.trusted(frame),
                    foreground: self.canPresentFolderPicker, gesture: gesture as? String)
            else {
                self.folderRequest = nil
                return replyHandler(nil, unavailable)
            }
            let panel = NSOpenPanel()
            self.folderPanel = panel
            panel.canChooseFiles = false
            panel.canChooseDirectories = true
            panel.canCreateDirectories = false
            panel.allowsMultipleSelection = false
            panel.treatsFilePackagesAsDirectories = false
            panel.resolvesAliases = false
            panel.prompt = "Choose"
            panel.message = purpose == .project
                ? "Choose a project folder. Review the path in OpenDawn before choosing files to share."
                : "Choose a folder for the Local folder plugin. Review the path in OpenDawn before connecting."
            panel.beginSheetModal(for: self.window) { [weak self] result in
                guard let self, self.folderRequest == request else {
                    return replyHandler(["status": "cancelled"], nil)
                }
                self.folderRequest = nil
                self.folderPanel = nil
                let current = !self.closing && self.visible && NSApp.isActive && !self.view.isLoading
                    && self.view.url == url && message.webView === self.view && self.trusted(frame)
                replyHandler(
                    WorkspacePolicy.folderReply(
                        accepted: result == .OK, current: current,
                        selection: current && result == .OK ? panel.urls : []), nil)
            }
        }
    }

    func webView(
        _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void
    ) {
        guard trusted(frame), visible, !closing, !parameters.allowsDirectories,
            window.attachedSheet == nil
        else {
            return completionHandler(nil)
        }
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.canCreateDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.resolvesAliases = false
        panel.message = "Choose regular files up to 15 MB each to share with OpenDawn."
        panel.beginSheetModal(for: window) { [weak self] result in
            guard let self, !self.closing, result == .OK else { return completionHandler(nil) }
            guard panel.urls.allSatisfy(WorkspacePolicy.uploadable) else {
                completionHandler(nil)
                self.ask(
                    "Choose a different file",
                    "Choose a nonempty file up to 15 MB. Folders, aliases and symbolic links are unavailable.",
                    action: "OK", perform: {})
                return
            }
            completionHandler(panel.urls)
        }
    }

    func webView(
        _ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload
    ) {
        guard !closing, let url = navigationAction.request.url, policy.isDownload(url),
            trusted(navigationAction.sourceFrame)
        else { return download.cancel(nil) }
        downloads[ObjectIdentifier(download)] = download
        download.delegate = self
    }

    func download(
        _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
        completionHandler: @escaping (URL?) -> Void
    ) {
        let key = ObjectIdentifier(download)
        guard !closing, visible, window.attachedSheet == nil, downloads[key] != nil,
            let source = download.originalRequest?.url ?? response.url, policy.isDownload(source),
            response.url.map({ policy.isDownload($0) }) ?? (source.scheme == "blob"),
            (response as? HTTPURLResponse).map({ $0.statusCode == 200 }) ?? (source.scheme == "blob"),
            let ext = WorkspacePolicy.fileExtension(suggestedFilename)
        else {
            downloads.removeValue(forKey: key)
            completionHandler(nil)
            browserOption("Download unavailable", "Try downloading this file in your browser.")
            return
        }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.canCreateDirectories = true
        panel.canSelectHiddenExtension = false
        panel.isExtensionHidden = false
        panel.allowsOtherFileTypes = false
        if let type = UTType(filenameExtension: ext) { panel.allowedContentTypes = [type] }
        panel.message =
            "Choose a new file name. OpenDawn never replaces existing files or opens downloads."
        panel.beginSheetModal(for: window) { [weak self] result in
            guard let self, !self.closing, result == .OK, let destination = panel.url else {
                self?.downloads.removeValue(forKey: key)
                completionHandler(nil)
                return
            }
            guard WorkspacePolicy.canSave(destination, expectedExtension: ext) else {
                self.downloads.removeValue(forKey: key)
                completionHandler(nil)
                self.ask(
                    "Choose a new file name",
                    "Keep the original extension and choose a name that doesn’t already exist.",
                    action: "OK", perform: {})
                return
            }
            completionHandler(destination)
        }
    }

    func download(
        _ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void
    ) {
        decisionHandler(.cancel)
    }

    func download(
        _ download: WKDownload, didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        completionHandler(.cancelAuthenticationChallenge, nil)
    }

    func downloadDidFinish(_ download: WKDownload) {
        downloads.removeValue(forKey: ObjectIdentifier(download))
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        guard downloads.removeValue(forKey: ObjectIdentifier(download)) != nil else { return }
        browserOption(
            "Download failed", "Choose another destination or download this file in your browser.")
    }
}
