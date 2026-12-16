import Darwin
import Foundation

/// The native window is a client for one verified OpenDawn endpoint, never a general-purpose browser.
/// This file has no AppKit dependency so all routing and file decisions are testable without opening a window.
struct WorkspacePolicy {
    let endpoint: Endpoint
    private var base: String { endpoint.url.absoluteString }

    enum Navigation: Equatable {
        case workspace, preview, download, external, googleConsent, block
    }

    func isLocalOrigin(scheme: String, host: String, port: Int) -> Bool {
        scheme == "http" && host == "127.0.0.1" && port == Int(endpoint.port)
    }

    /// Both the requesting document and the resource origin must belong to this exact instance.
    func canAskForMicrophone(
        workspace: URL?, trustedMainFrame: Bool, microphoneOnly: Bool, foreground: Bool,
        scheme: String, host: String, port: Int, explicitAction: Bool
    ) -> Bool {
        guard let workspace, isWorkspace(workspace), trustedMainFrame, microphoneOnly,
            foreground, explicitAction
        else { return false }
        return isLocalOrigin(scheme: scheme, host: host, port: port)
    }

    /// Runs only in the main frame, in a named WKContentWorld invisible to page scripts.
    /// A trusted button click can start one dictation or a bounded hands-free conversation.
    /// Page events can revoke the authorization but cannot create it.
    static let microphoneGestureScript = #"""
        (() => {
          if (window.top !== window) return
          let gesture
          const forget = () => { gesture = undefined }
          window.addEventListener('click', event => {
            if (!event.isTrusted || document.hidden || event.button !== 0) return
            const button = event.target?.closest?.('button[data-opendawn-mic]')
            if (!button || button.disabled || !button.getClientRects().length) return
            const mode = button.dataset.opendawnMic
            if (mode !== 'call' && mode !== 'dictation') return
            gesture = { mode, since: performance.now(), created: Date.now() }
          }, true)
          document.addEventListener('visibilitychange', () => { if (document.hidden) forget() })
          window.addEventListener('pagehide', forget)
          document.addEventListener('opendawn-release-microphone', forget, true)
          globalThis.opendawnAllowsMicrophone = () => {
            const ticket = gesture
            if (!ticket || document.hidden || document.documentElement.dataset.opendawnMicRequest !== ticket.mode) return false
            if (ticket.mode === 'dictation') forget()
            const age = Math.max(performance.now() - ticket.since, Date.now() - ticket.created)
            return age >= 0 && age < (ticket.mode === 'dictation' ? 30000 : 3600000)
          }
        })()
        """#

    /// A click on a visible picker button can open one sheet for that specific form.
    /// The page cannot mint gestures in this isolated content world.
    static let folderGestureScript = #"""
        (() => {
          if (window.top !== window) return
          let gesture
          const forget = () => { gesture = undefined }
          window.addEventListener('click', event => {
            forget()
            if (!event.isTrusted || document.hidden || event.button !== 0) return
            const button = event.target?.closest?.('button[data-opendawn-folder]')
            if (!button || button.matches(':disabled') || !button.getClientRects().length) return
            const purpose = button.dataset.opendawnFolder
            if (purpose !== 'plugin' && purpose !== 'project') return
            gesture = { button, purpose, since: performance.now(), created: Date.now() }
          }, true)
          document.addEventListener('visibilitychange', () => { if (document.hidden) forget() })
          window.addEventListener('pagehide', forget)
          globalThis.opendawnTakeFolderGesture = () => {
            const ticket = gesture
            forget()
            if (!ticket || document.hidden || !ticket.button.isConnected) return ''
            const age = Math.max(performance.now() - ticket.since, Date.now() - ticket.created)
            return age >= 0 && age < 3000 ? ticket.purpose : ''
          }
        })()
        """#

    enum FolderPurpose: String { case plugin, project }

    func folderRequest(
        _ body: Any, workspace: URL?, trustedMainFrame: Bool, foreground: Bool, gesture: String?
    ) -> FolderPurpose? {
        guard let workspace, isWorkspace(workspace), trustedMainFrame, foreground,
            let fields = body as? [String: String], fields.count == 2, fields["action"] == "choose",
            let purpose = fields["purpose"], purpose == gesture
        else { return nil }
        return FolderPurpose(rawValue: purpose)
    }

    /// Check metadata for the single user-selected directory. Never enumerate it, read its contents,
    /// accept a page-supplied path, or hand the page a file URL or persistent access token.
    static func folderReply(accepted: Bool, current: Bool, selection: [URL]) -> [String: String] {
        guard accepted, current else { return ["status": "cancelled"] }
        let invalid = ["status": "invalid"]
        guard selection.count == 1, let url = selection.first, url.isFileURL,
            (url.host ?? "").isEmpty, url.query == nil, url.fragment == nil
        else { return invalid }
        let path = url.path
        guard path.hasPrefix("/"), path != "/", path.utf16.count <= 2048,
            path.trimmingCharacters(in: .whitespacesAndNewlines) == path,
            !path.split(separator: "/").contains(".."),
            !path.unicodeScalars.contains(where: {
                $0.properties.generalCategory == .control || $0.properties.isBidiControl
                    || $0.value == 0x2028 || $0.value == 0x2029
            }),
            let info = try? url.resourceValues(forKeys: [
                .isDirectoryKey, .isSymbolicLinkKey, .isAliasFileKey, .isPackageKey,
            ]),
            info.isDirectory == true, info.isSymbolicLink != true, info.isAliasFile != true,
            info.isPackage != true
        else { return invalid }
        return ["status": "selected", "path": path]
    }

    private func localComponents(_ url: URL) -> URLComponents? {
        guard url.absoluteString.hasPrefix(base),
            let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
            parts.user == nil, parts.password == nil, let port = parts.port,
            isLocalOrigin(scheme: parts.scheme ?? "", host: parts.host ?? "", port: port)
        else { return nil }
        return parts
    }

    private func isIdentifier(_ value: String) -> Bool {
        !value.isEmpty && value.utf8.count <= 180
            && value.utf8.allSatisfy {
                (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45
                    || $0 == 95
            }
    }

    func isWorkspace(_ url: URL) -> Bool {
        guard let parts = localComponents(url) else { return false }
        let path = parts.percentEncodedPath
        if ["/", "/make", "/tasks", "/settings"].contains(path) { return true }
        let fields = path.split(separator: "/", omittingEmptySubsequences: false)
        return fields.count == 3 && fields[0].isEmpty
            && ["channel", "task", "make", "session"].contains(String(fields[1]))
            && isIdentifier(String(fields[2]))
    }

    /// Handoff preserves an open project or channel, never a callback, arbitrary query, fragment or blob.
    func browserURL(for current: URL?) -> URL {
        guard let current, isWorkspace(current), var parts = localComponents(current) else {
            return endpoint.url
        }
        let channel = parts.queryItems?.first(where: { $0.name == "channel" })?.value
        parts.queryItems = nil
        parts.fragment = nil
        if let channel, isIdentifier(channel) {
            parts.queryItems = [URLQueryItem(name: "channel", value: channel)]
        }
        return parts.url ?? endpoint.url
    }

    func isDownload(_ url: URL) -> Bool {
        let blob = "blob:" + base
        if url.absoluteString.hasPrefix(blob) {
            return UUID(uuidString: String(url.absoluteString.dropFirst(blob.count))) != nil
        }
        guard let parts = localComponents(url) else { return false }
        if parts.percentEncodedPath == "/api/export" { return true }
        let fields = parts.percentEncodedPath.split(separator: "/", omittingEmptySubsequences: false)
        guard fields.count >= 4, fields[0].isEmpty, fields[1] == "api", isIdentifier(String(fields[3]))
        else {
            return false
        }
        return (fields.count == 4 && fields[2] == "attachments")
            || (fields.count == 5 && fields[2] == "artifacts" && fields[4] == "download")
    }

    private func isGoogleConsent(_ parts: URLComponents) -> Bool {
        // URLSearchParams encodes spaces as '+' while URLComponents preserves plus signs.
        var form = parts
        form.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%20")
        guard parts.scheme == "https", parts.host == "accounts.google.com", parts.port == nil,
            parts.percentEncodedPath == "/o/oauth2/v2/auth", parts.fragment == nil,
            let items = form.queryItems, items.count == 9
        else { return false }
        var values = [String: String]()
        for item in items {
            guard let value = item.value, !value.isEmpty, values[item.name] == nil else { return false }
            values[item.name] = value
        }
        guard values["client_id"] != nil,
            values["redirect_uri"] == base + "api/connectors/google/callback",
            values["response_type"] == "code", values["access_type"] == "offline",
            values["prompt"] == "select_account consent", values["code_challenge_method"] == "S256",
            let state = values["state"], state.count == 43, isIdentifier(state),
            let challenge = values["code_challenge"], challenge.count == 43, isIdentifier(challenge),
            let scopes = values["scope"]?.split(separator: " ").map(String.init)
        else { return false }
        let allowed: Set<String> = [
            "openid", "email", "https://www.googleapis.com/auth/gmail.readonly",
            "https://www.googleapis.com/auth/gmail.send",
            "https://www.googleapis.com/auth/gmail.modify",
            "https://www.googleapis.com/auth/drive.readonly",
            "https://www.googleapis.com/auth/calendar.events.owned.readonly",
            "https://www.googleapis.com/auth/calendar.events.owned",
        ]
        return scopes.contains("openid") && scopes.contains("email")
            && scopes.count > 2 && Set(scopes).isSubset(of: allowed)
    }

    private func publicLink(_ parts: URLComponents) -> Bool {
        guard let scheme = parts.scheme, scheme == "https" || scheme == "http", parts.port == nil,
            let host = parts.host?.lowercased(), host.contains("."), !host.contains(":"),
            let suffix = host.split(separator: ".").last,
            suffix.first?.isLetter == true,
            ![
                "localhost", "local", "internal", "home", "lan", "onion", "arpa", "invalid", "test",
                "example", "corp",
            ]
            .contains(String(suffix))
        else { return false }
        return true
    }

    func route(
        _ url: URL, trustedMainSource: Bool, targetIsMain: Bool?, link: Bool, download: Bool,
        method: String? = "GET"
    ) -> Navigation {
        guard method == nil || method == "GET" else { return .block }
        if targetIsMain == false {
            return ["about:srcdoc", "about:blank"].contains(url.absoluteString) ? .preview : .block
        }
        if targetIsMain == true && isWorkspace(url) && !download { return .workspace }
        guard trustedMainSource else { return .block }
        if isDownload(url) { return download || link ? .download : .block }
        guard !download, url.absoluteString.utf8.count <= 8192,
            let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
            parts.user == nil, parts.password == nil
        else { return .block }
        if parts.host == "accounts.google.com" && parts.percentEncodedPath == "/o/oauth2/v2/auth" {
            return isGoogleConsent(parts) ? .googleConsent : .block
        }
        // Open only this one-use handoff in the system browser. It still
        // needs a separate POST from the originating workspace click.
        let launch = "api/connectors/mcp/oauth/launch/"
        if link, targetIsMain == nil, localComponents(url) != nil,
            parts.query == nil, parts.fragment == nil,
            url.absoluteString.hasPrefix(base + launch) {
            let id = String(url.absoluteString.dropFirst((base + launch).count))
            return id.utf8.count == 43 && isIdentifier(id) ? .external : .block
        }
        return link && publicLink(parts) ? .external : .block
    }

    static let uploadLimit = 15 * 1024 * 1024

    /// Both the standard upload panel and Finder handoff check these metadata limits.
    static func uploadable(_ url: URL) -> Bool {
        guard url.isFileURL, (url.host ?? "").isEmpty,
            let info = try? url.resourceValues(forKeys: [
                .isRegularFileKey, .isSymbolicLinkKey, .isAliasFileKey, .isPackageKey, .fileSizeKey,
            ]),
            info.isRegularFile == true, info.isSymbolicLink != true, info.isAliasFile != true,
            info.isPackage != true, let bytes = info.fileSize
        else { return false }
        return (1...uploadLimit).contains(bytes)
    }

    private static let allowedExtensions: Set<String> = [
        "txt", "md", "markdown", "csv", "tsv", "org", "rst", "vtt", "srt", "eml", "ics", "pdf", "docx",
        "xlsx", "pptx", "json", "html", "htm", "svg", "png", "jpg", "jpeg", "webp", "gif", "heic",
        "mp4", "mov", "webm", "mp3", "wav", "m4a",
    ]

    static func fileExtension(_ name: String) -> String? {
        let forbidden = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "/\\:"))
        let ext = (name as NSString).pathExtension.lowercased()
        guard name.utf8.count <= 240, !name.hasPrefix("."),
            name == name.trimmingCharacters(in: .whitespacesAndNewlines),
            name.rangeOfCharacter(from: forbidden) == nil, allowedExtensions.contains(ext)
        else { return nil }
        return ext
    }

    /// WKDownload requires a new destination. Never replace existing files, even dangling symbolic links.
    static func canSave(_ url: URL, expectedExtension: String) -> Bool {
        guard url.isFileURL, (url.host ?? "").isEmpty,
            fileExtension(url.lastPathComponent) == expectedExtension
        else { return false }
        var info = stat()
        guard lstat(url.deletingLastPathComponent().path, &info) == 0,
            info.st_mode & S_IFMT == S_IFDIR
        else { return false }
        return url.withUnsafeFileSystemRepresentation { path in
            guard let path else { return false }
            return lstat(path, &info) == -1 && errno == ENOENT
        }
    }
}
