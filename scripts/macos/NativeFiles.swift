import AppKit
import WebKit

/// A one-way delivery channel. The main document has no handler that can request native files.
@MainActor
struct FinderPage {
    let view: WKWebView
    let policy: WorkspacePolicy

    static func configure(_ configuration: WKWebViewConfiguration) {
        configuration.userContentController.addUserScript(
            WKUserScript(
                source: "Object.defineProperty(window, 'opendawnAcceptsMacFiles', {value:true})",
                injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    private func evaluate(_ body: String, at url: URL, with args: [String: Any] = [:]) async -> Any? {
        guard !Task.isCancelled, policy.isWorkspace(url), view.url == url, !view.isLoading else { return nil }
        var arguments = args
        arguments["address"] = url.absoluteString
        arguments["origin"] = "http://127.0.0.1:\(policy.endpoint.port)"
        arguments["attached"] = view.window != nil
        // nil explicitly selects the main frame. Check again inside it in case evaluation was delayed.
        let result = try? await view.callAsyncJavaScript(
            """
            if (top !== window || location.href !== address || location.origin !== origin ||
                (attached && document.hidden)) return null
            """ + "\n" + body,
            arguments: arguments, in: nil, contentWorld: .page)
        guard !Task.isCancelled, view.url == url, !view.isLoading else { return nil }
        return result
    }

    func destination() async -> FinderDestination? {
        guard let url = view.url else { return nil }
        let body = await evaluate("return window.opendawnFileDraft?.destination() ?? null", at: url)
        return FinderDestination(body, url: url, policy: policy)
    }

    func deliver(_ files: [FinderPayload], to draft: FinderDestination) async -> Bool {
        let sent = await evaluate(
            "return window.opendawnFileDraft?.stage(token, files) === true", at: draft.url,
            with: ["token": draft.token, "files": files.map(\.body)])
        return sent as? Bool == true
    }
}

/// Only application(_:open:) enqueues files. A window must be visible, active and displaying
/// the verified workspace before this class can offer a review or pass accepted bytes to WebKit.
@MainActor
final class NativeFiles {
    let inbox = FinderInbox()
    private var worker: Task<Void, Never>?
    private weak var sheet: NSWindow?
    private var reviewing = false

    func cancel() {
        worker?.cancel()
        worker = nil
        reviewing = false
        inbox.clear()
        if let sheet, let parent = sheet.sheetParent { parent.endSheet(sheet, returnCode: .cancel) }
        sheet = nil
    }

    func cancelReview() {
        // The initial load on a cold launch must be allowed to finish before a review can begin.
        if reviewing { cancel() }
    }

    func present(in window: NSWindow, on page: FinderPage, verify: @escaping () async -> Bool) {
        guard inbox.hasPending, worker == nil else { return }
        worker = Task { @MainActor in
            defer {
                if !Task.isCancelled { self.worker = nil }
            }
            while !Task.isCancelled && self.inbox.hasPending {
                var wrongWorkspace = false
                do {
                    guard let request = try await self.inbox.next() else { break }
                    let draft = try await self.ready(in: window, on: page)
                    try Task.checkCancellation()
                    self.reviewing = true
                    defer {
                        if !Task.isCancelled { self.reviewing = false }
                    }
                    try await request.review(
                        for: draft,
                        confirm: { files in
                            guard self.foreground(window, page), page.view.url == draft.url else { return false }
                            let alert = self.review(files, draft: draft)
                            return await self.show(alert, in: window) == .alertFirstButtonReturn
                        },
                        current: {
                            guard self.foreground(window, page) else { return nil }
                            // Check after the sheet and again after reading. A running window can outlive the
                            // server that originally served it, even when its URL has not changed.
                            guard await verify() else {
                                wrongWorkspace = true
                                return nil
                            }
                            guard self.foreground(window, page) else { return nil }
                            return await page.destination()
                        },
                        deliver: { files in
                            guard self.foreground(window, page) else { return false }
                            return await page.deliver(files, to: draft)
                        })
                } catch {
                    guard !Task.isCancelled else { break }
                    let issue = error as? FinderIssue ?? .changed
                    let alert = NSAlert()
                    alert.messageText = "Couldn’t attach files"
                    alert.informativeText = wrongWorkspace
                        ? "The local server could not verify this workspace. Quit OpenDawn and reopen the correct workspace."
                        : issue.localizedDescription
                    alert.addButton(withTitle: "OK")
                    // Metadata checks can fail before WebKit has started on a cold launch.
                    for _ in 0..<40 where !Task.isCancelled && !self.foreground(window, page) {
                        try? await Task.sleep(for: .milliseconds(100))
                    }
                    if self.foreground(window, page) { _ = await self.show(alert, in: window) }
                }
            }
        }
    }

    private func foreground(_ window: NSWindow, _ page: FinderPage) -> Bool {
        guard !Task.isCancelled, page.view.window === window, let url = page.view.url else { return false }
        return NSApp.isActive && !NSApp.isHidden && window.isVisible && !window.isMiniaturized
            && window.isKeyWindow && window.attachedSheet == nil && !page.view.isLoading
            && page.policy.isWorkspace(url)
    }

    private func ready(in window: NSWindow, on page: FinderPage) async throws -> FinderDestination {
        var idle = 0
        // Only poll while handling a Finder event, including when the JS application is still booting.
        for _ in 0..<200 {
            try Task.checkCancellation()
            if foreground(window, page) {
                if let target = await page.destination(), foreground(window, page) { return target }
                idle += 1
                if idle == 40 { break }
            }
            try await Task.sleep(for: .milliseconds(100))
        }
        throw FinderIssue.inactive
    }

    private func show(_ alert: NSAlert, in window: NSWindow) async -> NSApplication.ModalResponse {
        sheet = alert.window
        let answer = await alert.beginSheetModal(for: window)
        if sheet === alert.window { sheet = nil }
        return answer
    }

    private func review(_ files: [FinderSummary], draft: FinderDestination) -> NSAlert {
        let alert = NSAlert()
        alert.messageText =
            files.count == 1 ? "Attach a file to this draft?" : "Attach \(files.count) files to this draft?"
        alert.informativeText = """
            Add to the draft in “\(draft.label)”.

            OpenDawn will read these files and save copies in this workspace. Your selected AI can receive them when you send the message.
            """
        let list = NSStackView()
        list.orientation = .vertical
        list.alignment = .leading
        list.spacing = 9
        for file in files {
            let name = NSTextField(wrappingLabelWithString: file.name)
            name.font = .systemFont(ofSize: 13, weight: .medium)
            name.lineBreakMode = .byCharWrapping
            name.preferredMaxLayoutWidth = 254
            name.widthAnchor.constraint(equalToConstant: 254).isActive = true
            let size = NSTextField(
                labelWithString: ByteCountFormatter.string(fromByteCount: Int64(file.size), countStyle: .binary))
            size.font = .monospacedDigitSystemFont(ofSize: 12, weight: .regular)
            size.textColor = .secondaryLabelColor
            size.toolTip = "\(file.size.formatted()) bytes"
            size.alignment = .right
            size.widthAnchor.constraint(equalToConstant: 86).isActive = true
            let row = NSStackView(views: [name, size])
            row.alignment = .firstBaseline
            list.addArrangedSubview(row)
        }
        let bounds = list.fittingSize
        list.frame.size = bounds
        let scroll = NSScrollView(
            frame: NSRect(x: 0, y: 0, width: bounds.width + 20, height: min(220, bounds.height)))
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = bounds.height > 220
        scroll.documentView = list
        scroll.contentView.scroll(to: NSPoint(x: 0, y: list.isFlipped ? 0 : max(0, bounds.height - 220)))
        alert.accessoryView = scroll
        alert.addButton(withTitle: files.count == 1 ? "Attach file" : "Attach files").keyEquivalent = ""
        alert.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
        // A Return key still held down in Finder must never become approval here.
        alert.window.defaultButtonCell = nil
        return alert
    }
}
