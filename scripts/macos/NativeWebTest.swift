import AppKit
import Foundation
import WebKit

private func fail(_ text: String) -> Never {
    FileHandle.standardError.write(Data(("Native WebKit test failed during " + text + ".\n").utf8))
    exit(1)
}

private struct Fixture: Decodable {
    let port: UInt16
    let secret: String
    let prompt: String
    let middle: String
    let last: String
    let hostedServices: Int
}

/// The view has no NSWindow. Test the production push-only file receiver with a
/// synthetic decision. No native panels, notification or Apple bridge.
@MainActor
private final class WebCheck: NSObject, WKNavigationDelegate, WKUIDelegate {
    private let fixture: Fixture
    private let policy: WorkspacePolicy
    private let rules: WKContentRuleListStore
    private var view: WKWebView?
    private var stage = "local content rules"
    private var checkingBlock = false
    private var blocked = false

    init(_ input: Fixture, rulesFolder: URL) {
        fixture = input
        policy = WorkspacePolicy(endpoint: Endpoint(port: input.port, isOllama: false))
        rules = WKContentRuleListStore(url: rulesFolder)
    }

    func start() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 32) { [weak self] in
            fail((self?.stage ?? "unknown step") + " (timeout)")
        }
        // Only this origin may load resources. Rules and website state are
        // private to the temporary harness. No default rule store is touched.
        let list = """
            [
              {"trigger":{"url-filter":".*"},"action":{"type":"block"}},
              {"trigger":{"url-filter":"^http://127[.]0[.]0[.]1:\(fixture.port)/"},"action":{"type":"ignore-previous-rules"}}
            ]
            """
        rules.compileContentRuleList(forIdentifier: "opendawn-loopback", encodedContentRuleList: list) { rule, error in
            guard let rule, error == nil else { fail("local content rules") }
            self.load(rule)
        }
    }

    private func load(_ rule: WKContentRuleList) {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.preferences.isFraudulentWebsiteWarningEnabled = false
        configuration.preferences.isElementFullscreenEnabled = false
        configuration.allowsAirPlayForMediaPlayback = false
        configuration.mediaTypesRequiringUserActionForPlayback = .all
        configuration.applicationNameForUserAgent = "OpenDawnNativeTest/" + fixture.secret
        if #available(macOS 14.0, *) { configuration.preferences.inactiveSchedulingPolicy = .throttle }
        configuration.userContentController.add(rule)
        FinderPage.configure(configuration)
        configuration.userContentController.addUserScript(
            WKUserScript(
                source: WorkspacePolicy.microphoneGestureScript, injectionTime: .atDocumentStart,
                forMainFrameOnly: true, in: WKContentWorld.world(name: "OpenDawnTestGestures")))
        let script = """
            window.__nativeCheckError = false
            addEventListener('error', () => { window.__nativeCheckError = true })
            addEventListener('unhandledrejection', () => { window.__nativeCheckError = true })
            """
        configuration.userContentController.addUserScript(
            WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 1320, height: 840), configuration: configuration)
        view = web
        web.allowsLinkPreview = false
        web.navigationDelegate = self
        web.uiDelegate = self
        guard !web.configuration.websiteDataStore.isPersistent, web.window == nil else { fail("view isolation") }
        let other = URL(string: "http://127.0.0.1:\(fixture.port == 1 ? 2 : 1)/")!
        guard policy.route(other, trustedMainSource: true, targetIsMain: true, link: false, download: false) == .block
        else { fail("cross-port navigation check") }
        stage = "production document load"
        web.load(URLRequest(url: policy.endpoint.url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8))
    }

    private func checkIsolation() {
        guard NSApp.activationPolicy() == .prohibited, !NSApp.isActive,
            !NSApp.windows.contains(where: { $0.isVisible }), view?.window == nil
        else { fail("prohibited activation policy") }
    }

    private func step(_ name: String, body: String, next: @escaping () -> Void) {
        checkIsolation()
        stage = name
        let script = """
            (() => {
                if (location.origin !== 'http://127.0.0.1:\(fixture.port)' || window.__nativeCheckError !== false)
                  throw Error('unexpected state')
                const find = selector => document.querySelector(selector)
                const log = find('.chat [role="log"]')?.textContent ?? ''
                const nav = name => [...document.querySelectorAll('.nav-top button')].find(b => b.textContent.trim() === name)
                \(body)
            })()
            """
        view?.evaluateJavaScript(script) { result, error in
            guard error == nil, let ready = result as? Bool else {
                fail(name + " (page script or origin check)")
            }
            if ready {
                next()
            } else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.10) {
                    self.step(name, body: body, next: next)
                }
            }
        }
    }

    private func quote(_ value: String) -> String {
        String(decoding: try! JSONEncoder().encode(value), as: UTF8.self)
    }

    private func compose() {
        step("sidebar and composer layout", body: """
            const input = find('.chat .composer textarea')
            const side = find('.workspace .sidebar.open[aria-label="Navigation"]')
            if (!input || !side || !nav('Everything') || !nav('Make') || find('.offline')) return false
            if (document.title !== 'OpenDawn' || input.placeholder !== 'Message OpenDawn') return false
            if (!window.opendawnFileDraft?.destination()) return false
            if (input.getBoundingClientRect().width < 80 || side.getBoundingClientRect().width < 80) return false
            const glyphs = ['sidebar','everything','tasks','make','devices','news','mic','voice']
            for (const name of glyphs) {
                const svg = find('svg.opendawn-control.control-' + name)
                if (!svg || svg.viewBox.baseVal.width <= 0 || svg.viewBox.baseVal.height <= 0) return false
                const rect = svg.getBoundingClientRect(), art = svg.getBBox()
                if (rect.width !== 18 || rect.height !== 18 || art.width <= 0 || art.height <= 0) return false
            }
            if (!side.querySelector('img[src="/wordmark.svg"][alt="OpenDawn"]')) return false
            if ([...document.images].some(img => !img.complete || !img.naturalWidth)) return false
            const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
            set.call(input, \(quote(fixture.prompt)))
            input.dispatchEvent(new InputEvent('input', {bubbles:true, inputType:'insertText', data:input.value}))
            return true
            """) {
            print("PASS  System WKWebView laid out the OpenDawn sidebar, composer and eight vector controls.")
            self.attachFile()
        }
    }

    private func attachFile() {
        stage = "Finder attachment handoff"
        checkIsolation()
        Task { @MainActor in
            guard let view, let temp = ProcessInfo.processInfo.environment["TMPDIR"] else { fail(stage) }
            let page = FinderPage(view: view, policy: policy)
            guard let draft = await page.destination(), draft.remaining == 8 else { fail(stage) }
            let name = "Finder review.txt"
            let file = URL(fileURLWithPath: temp, isDirectory: true).appendingPathComponent(name)
            let content = Data("Local Finder attachment.".utf8)
            do {
                try content.write(to: file, options: .withoutOverwriting)
                for decision in [false, true] {
                    let request = try FinderRequest([file])
                    var sent = false
                    try await request.review(
                        for: draft,
                        confirm: { items in
                            guard items == [FinderSummary(name: name, size: content.count)] else { fail(self.stage) }
                            return decision
                        },
                        current: { await page.destination() },
                        deliver: { items in
                            self.checkIsolation()
                            guard decision, !sent else { fail(self.stage) }
                            sent = await page.deliver(items, to: draft)
                            guard sent, !(await page.deliver(items, to: draft)) else { fail(self.stage) }
                            return true
                        })
                    guard sent == decision else { fail(stage) }
                }
            } catch { fail(stage) }
            self.step("removable Finder attachment", body: """
                const remove = find('.chat .composer button[aria-label="Remove Finder review.txt"]')
                if (!remove || window.opendawnFileDraft?.destination()?.remaining !== 7) return false
                if (find('.chat .composer textarea').value !== \(quote(fixture.prompt))) throw Error('draft changed')
                remove.click()
                return true
                """) {
                self.step("attachment removal before Send", body: """
                    return !find('.chat .composer .file-block') && window.opendawnFileDraft?.destination()?.remaining === 8
                    """) {
                    print("PASS  Finder refusal, approval, replay rejection and draft removal worked without sending.")
                    self.send()
                }
            }
        }
    }

    private func send() {
        step("message submission", body: """
            const send = find('.chat button[aria-label="Send message"]')
            if (!send || send.disabled) return false
            send.click()
            return true
            """) {
            self.partial()
        }
    }

    private func partial() {
        step("intermediate reply over SSE", body: """
            if (!log.includes(\(quote(fixture.middle)))) return false
            if (log.includes(\(quote(fixture.last)))) throw Error('reply finished early')
            fetch('/api/native-continue', {method:'POST',headers:{'X-OpenDawn':'1'}}).then(r=>{
                if (!r.ok) window.__nativeCheckError = true
            })
            return true
            """) {
            print("PASS  The middle reply marker rendered before the final chunk was released.")
            self.finalReply()
        }
    }

    private func finalReply() {
        step("final reply", body: """
            if (!log.includes(\(quote(fixture.last))) || find('.chat .stop-btn')) return false
            window.dispatchEvent(new KeyboardEvent('keydown', {key:',',metaKey:true,bubbles:true}))
            return true
            """) {
            self.settings()
        }
    }

    private func settings() {
        step("Settings", body: """
            const close = find('[role="dialog"] button[aria-label="Close dialog"]')
            if (!close || !find('.pref-nav[aria-label="Settings"]')) return false
            const plugins = [...document.querySelectorAll('.pref-nav-item')].find(b => b.textContent.trim().startsWith('Plugins'))
            if (!plugins) return false
            plugins.click()
            return true
            """) {
            self.oauthDirectory()
        }
    }

    private func oauthDirectory() {
        step("OAuth shortcut in Settings", body: """
            const shortcut = [...document.querySelectorAll('.settings-plugin')].find(b => b.textContent.includes('Connect with OAuth'))
            if (!shortcut || shortcut.getBoundingClientRect().width < 80) return false
            shortcut.click()
            return true
            """) {
            self.step("OAuth catalog in Plugins", body: """
                const close = find('[role="dialog"] button[aria-label="Close plugins"]')
                const active = find('.dp-filter-bar button[aria-pressed="true"]')
                if (!close || active?.textContent.trim() !== 'OAuth') return false
                const rows = [...document.querySelectorAll('.dp-grid .dp-hosted-mark')].map(mark => mark.closest('button'))
                if (!rows.length || rows.length !== \(self.fixture.hostedServices)) return false
                if (rows.some(b => !b || !b.textContent.trim() || b.getBoundingClientRect().width < 80)) return false
                const groups = [...document.querySelectorAll('.dp-direct-group')]
                const ready = groups.find(group => group.querySelector('h3')?.textContent === 'Direct sign-in')
                const setup = groups.find(group => group.querySelector('h3')?.textContent === 'Requires app registration')
                if (!ready || !setup?.textContent.includes('Slack')) return false
                const direct = [...ready.querySelectorAll('button')].map(b => b.textContent)
                if (!['Gmail', 'Google Drive', 'Google Calendar'].every(name => direct.some(text => text.startsWith(name)))) return false
                close.click()
                return true
                """) {
                print("PASS  Settings → Plugins opened OAuth with Google, all \(self.fixture.hostedServices) hosted services and registration options.")
                self.make()
            }
        }
    }

    private func make() {
        step("opening Make", body: """
            if (find('[role="dialog"]') || !nav('Make')) return false
            nav('Make').click()
            return true
            """) {
            self.backToChat()
        }
    }

    private func backToChat() {
        step("Make navigation", body: """
            if (location.pathname !== '/make' || !find('.make-view') || !nav('Everything')) return false
            for (const name of ['doc', 'slides']) {
                const img = find('.make-view .make-art img[src="/make-' + name + '.svg"]')
                if (!img?.complete || !img.naturalWidth || !img.naturalHeight) return false
            }
            nav('Everything').click()
            return true
            """) {
            self.tryBlockedPath()
        }
    }

    private func tryBlockedPath() {
        step("return to chat", body: """
            return location.pathname === '/' && log.includes(\(quote(fixture.last)))
            """) {
            print("PASS  Settings opened and closed. Make and chat navigation retained the reply.")
            self.stage = "navigation rejection"
            self.checkingBlock = true
            self.view?.load(URLRequest(url: self.policy.endpoint.url.appendingPathComponent("api/health")))
        }
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        let frame = action.sourceFrame
        let origin = frame.securityOrigin
        let trusted = frame.isMainFrame && policy.isLocalOrigin(scheme: origin.protocol, host: origin.host, port: origin.port)
        let route = policy.route(url, trustedMainSource: trusted, targetIsMain: action.targetFrame?.isMainFrame,
            link: action.navigationType == .linkActivated, download: action.shouldPerformDownload, method: action.request.httpMethod)
        if !checkingBlock && route == .workspace && url == policy.endpoint.url {
            return decisionHandler(.allow)
        }
        decisionHandler(.cancel)
        guard checkingBlock, !blocked, route == .block, url == policy.endpoint.url.appendingPathComponent("api/health")
        else { fail("unexpected navigation") }
        blocked = true
        DispatchQueue.main.async {
            self.step("retained chat after blocked API navigation", body: """
                return location.pathname === '/' && log.includes(\(self.quote(self.fixture.last)))
                """) {
                self.checkIsolation()
                print("PASS  The native policy rejected an API document navigation and retained the workspace.")
                self.view?.stopLoading()
                self.view = nil
                exit(0)
            }
        }
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        let http = response.response as? HTTPURLResponse
        guard response.isForMainFrame, response.canShowMIMEType, http?.statusCode == 200,
            http?.url == policy.endpoint.url, http?.mimeType == "text/html",
            http?.value(forHTTPHeaderField: "Content-Security-Policy")?.split(separator: ";")
                .contains(where: { $0.trimmingCharacters(in: .whitespaces) == "connect-src 'self'" }) == true
        else {
            decisionHandler(.cancel)
            fail("production HTML, HTTP status or content policy")
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !checkingBlock, webView.url == policy.endpoint.url else { fail("document URL") }
        compose()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let reason = error as NSError
        if blocked && ((reason.domain == NSURLErrorDomain && reason.code == NSURLErrorCancelled)
            || (reason.domain == "WebKitErrorDomain" && reason.code == 102)) { return }
        fail(stage + " (WebKit navigation error \(reason.code))")
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { fail(stage) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { fail("WebKit content process") }

    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        completionHandler(.cancelAuthenticationChallenge, nil)
        fail("unexpected authentication request")
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
        fail("unexpected media request")
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
        for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        fail("unexpected auxiliary window request")
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        completionHandler()
        fail("unexpected page alert")
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        completionHandler(false)
        fail("unexpected page confirmation")
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        completionHandler(nil)
        fail("unexpected page prompt")
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        completionHandler(nil)
        fail("unexpected file request")
    }
}

@main
private struct NativeWebTest {
    @MainActor static func main() {
        let bytes = FileHandle.standardInput.readDataToEndOfFile()
        guard bytes.count < 4096, let input = try? JSONDecoder().decode(Fixture.self, from: bytes),
            input.port > 0, input.secret.count == 48, input.secret.allSatisfy({ $0.isHexDigit }),
            let home = ProcessInfo.processInfo.environment["HOME"], home.hasPrefix("/private/tmp/opendawn-native-web."),
            home == ProcessInfo.processInfo.environment["CFFIXED_USER_HOME"],
            let temp = ProcessInfo.processInfo.environment["TMPDIR"]
        else { fail("fixture configuration") }
        // Foundation canonicalizes /private/tmp and may select a system-managed
        // directory for NSTemporaryDirectory(). Use only explicit fixture paths.
        let homeURL = URL(fileURLWithPath: home, isDirectory: true)
        let root = homeURL.deletingLastPathComponent()
        guard URL(fileURLWithPath: NSHomeDirectory()).resolvingSymlinksInPath().path == homeURL.resolvingSymlinksInPath().path,
            URL(fileURLWithPath: temp).standardizedFileURL.path == root.appendingPathComponent("tmp").standardizedFileURL.path
        else { fail("fixture directory isolation") }
        let app = NSApplication.shared
        // An unbundled executable can already be prohibited. AppKit can
        // return false for a redundant activation policy request.
        if app.activationPolicy() != .prohibited { app.setActivationPolicy(.prohibited) }
        guard app.activationPolicy() == .prohibited, !app.isActive else {
            fail("background activation policy")
        }
        let version = Bundle(for: WKWebView.self).object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "system"
        print("Running WebKit " + version + " on " + ProcessInfo.processInfo.operatingSystemVersionString)
        let directory = root.appendingPathComponent("rules", isDirectory: true)
        let check = WebCheck(input, rulesFolder: directory)
        withExtendedLifetime(check) {
            check.start()
            RunLoop.main.run()
        }
        fail("unexpected run loop termination")
    }
}
