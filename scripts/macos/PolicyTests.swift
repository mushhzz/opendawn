import Foundation

enum PolicyChecks {
    static func run(root: String) throws {
        let endpoint = Endpoint(port: 4417, isOllama: false)
        let policy = WorkspacePolicy(endpoint: endpoint)
        let base = endpoint.url.absoluteString
        func check(_ ok: Bool, _ message: String) throws {
            if !ok { throw LauncherError("Workspace policy failed: " + message) }
        }
        func expect(
            _ text: String, _ decision: WorkspacePolicy.Navigation, source: Bool = true, main: Bool? = true,
            link: Bool = false, download: Bool = false, method: String = "GET"
        ) throws {
            guard let url = URL(string: text) else { throw LauncherError("Invalid policy test URL.") }
            let actual = policy.route(
                url, trustedMainSource: source, targetIsMain: main, link: link, download: download, method: method
            )
            try check(actual == decision, "Unexpected \(actual) for \(text.prefix(60))")
        }

        for path in [
            "", "make", "make/test_1", "settings", "channel/main", "session/s-1", "tasks",
            "task/work?channel=main",
        ] {
            try expect(base + path, .workspace)
        }
        try expect(base, .workspace, source: false)
        try expect(base, .block, main: false)
        try expect(base, .block, method: "POST")
        try expect(base, .block, download: true)
        func microphone(
            _ url: URL? = endpoint.url, frame: Bool = true, audioOnly: Bool = true,
            visible: Bool = true, scheme: String = "http", host: String = "127.0.0.1",
            port: Int = 4417, gesture: Bool = true
        ) -> Bool {
            policy.canAskForMicrophone(
                workspace: url, trustedMainFrame: frame, microphoneOnly: audioOnly,
                foreground: visible, scheme: scheme, host: host, port: port, explicitAction: gesture)
        }
        try check(microphone(), "A local microphone gesture could not request permission.")
        try check(microphone(URL(string: base + "channel/main")), "Trusted conversation rejected.")
        try check(!microphone(gesture: false), "Missing microphone gesture.")
        try check(!microphone(frame: false), "Subframe microphone request.")
        try check(!microphone(audioOnly: false), "Camera or combined request.")
        try check(!microphone(visible: false), "Hidden microphone request.")
        try check(!microphone(nil), "Missing microphone URL.")
        try check(!microphone(URL(string: base + "api/state")), "Microphone request from an API.")
        try check(!microphone(URL(string: "https://example.org")), "External microphone request.")
        try check(!microphone(scheme: "https"), "Unexpected microphone protocol.")
        try check(!microphone(host: "localhost"), "Unexpected microphone hostname.")
        try check(!microphone(host: "127.0.0.1.example.org"), "Wrong microphone origin.")
        try check(!microphone(port: 4418), "Wrong microphone port.")
        let plugin = ["action": "choose", "purpose": "plugin"]
        let project = ["action": "choose", "purpose": "project"]
        func request(
            _ body: Any, url: URL? = endpoint.url, frame: Bool = true, foreground: Bool = true,
            gesture: String? = "plugin"
        ) -> WorkspacePolicy.FolderPurpose? {
            policy.folderRequest(
                body, workspace: url, trustedMainFrame: frame, foreground: foreground, gesture: gesture)
        }
        try check(request(plugin) == .plugin, "Folder plugin click rejected.")
        try check(request(project, gesture: "project") == .project, "Coding project click rejected.")
        try check(request(project) == nil, "A plugin gesture opened a different form.")
        try check(request(plugin, gesture: nil) == nil, "Folder panel without a click.")
        try check(request(plugin, gesture: "") == nil, "Expired or consumed folder click.")
        try check(
            request(["action": "choose", "purpose": "other"], gesture: "other") == nil,
            "Unknown picker purpose.")
        try check(request(plugin, frame: false) == nil, "Subframe folder request.")
        try check(request(plugin, foreground: false) == nil, "Background folder request.")
        try check(request(plugin, url: nil) == nil, "Missing folder request URL.")
        for source in ["https://example.org", "http://127.0.0.1:4418/", base + "api/state", "about:srcdoc"] {
            try check(request(plugin, url: URL(string: source)) == nil, "Untrusted folder request.")
        }
        for body: Any in [
            ["action": "choose", "purpose": "plugin", "path": "/"],
            ["action": "read", "purpose": "plugin"], ["action": "choose"], "plugin", ["purpose": 42],
        ] {
            try check(request(body) == nil, "Malformed folder request.")
        }
        try expect("about:srcdoc", .preview, main: false)
        try expect("about:blank", .preview, main: false)
        try expect("about:srcdoc", .block)
        for path in [
            "api/state", "api/health", "api/connectors/google/callback?code=abc", "task/..", "make/%2e%2e",
            "channel/a%2Fb", "/example.org",
        ] {
            try expect(base + path, .block, link: true)
        }
        for target in [
            "file:///private/var/tmp/note.txt", "javascript:alert(1)", "data:text/html,hidden",
            "custom://example.org/",
            "http://127.0.0.1:4420/", "http://localhost:4417/", "http://user@127.0.0.1:4417/",
            "http://127.0.0.1:4417@spoof.example.com/", "https://example.org:8080/",
            "http://192.168.1.2/", "https://user:secret@example.org/", "http://opendawn.local/", "http://[::1]/",
        ] {
            try expect(target, .block, main: nil, link: true)
        }
        let link = "https://example.org/a?ref=123"
        try expect(link, .external, link: true)
        try expect(link, .external, main: nil, link: true)
        try expect(link, .block)
        try expect(link, .block, link: true, download: true)
        try expect(link, .block, source: false, link: true)
        try expect(link, .block, main: false, link: true)
        let handoffId = String(repeating: "A", count: 41) + "-_"
        let launch = base + "api/connectors/mcp/oauth/launch/" + handoffId
        try expect(launch, .external, main: nil, link: true)
        try expect(launch, .block, main: nil)
        try expect(launch, .block, source: false, main: nil, link: true)
        try expect(launch, .block, main: false, link: true)
        try expect(launch, .block, main: true, link: true)
        try expect(launch, .block, main: nil, link: true, method: "POST")
        try expect(launch, .block, main: nil, link: true, download: true)
        for other in [launch + "?next=test", launch + "#test", launch + "/", String(launch.dropLast()),
                      launch.replacingOccurrences(of: "launch", with: "callback"),
                      launch.replacingOccurrences(of: "4417", with: "4418")] {
            try expect(other, .block, main: nil, link: true)
        }
        let handoff = URL(string: base + "task/task-1?channel=c_2&secret=private#hidden")!
        try check(
            policy.browserURL(for: handoff).absoluteString == base + "task/task-1?channel=c_2",
            "Handoff leaked state.")
        try check(policy.browserURL(for: URL(string: link)) == endpoint.url, "Foreign handoff URL.")
        try check(policy.browserURL(for: URL(string: base + "api/export")) == endpoint.url, "API handoff URL.")

        let state = String(repeating: "s", count: 43)
        let challenge = String(repeating: "t", count: 43)
        let oauth =
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=desktop"
            + "&redirect_uri=http%3A%2F%2F127.0.0.1%3A4417%2Fapi%2Fconnectors%2Fgoogle%2Fcallback"
            + "&response_type=code&access_type=offline&prompt=select_account+consent"
            + "&scope=openid+email+https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fgmail.readonly"
            + "&state=\(state)&code_challenge=\(challenge)&code_challenge_method=S256"
        try expect(oauth, .googleConsent)
        try expect(oauth.replacingOccurrences(of: "gmail.readonly", with: "gmail.modify"), .googleConsent)
        try expect(oauth, .block, source: false)
        try expect(oauth, .block, main: false)
        try expect(oauth + "&state=next", .block)
        for (find, replace) in [
            ("4417", "1337"), ("accounts.google.com", "evil.example.org"), ("S256", "plain"),
            ("gmail.readonly", "invalid"), ("state=", "nonce="), ("https://", "http://"),
            ("gmail.readonly", "gmail.modify.restricted"), ("gmail.readonly", "gmail.labels"),
        ] {
            try expect(oauth.replacingOccurrences(of: find, with: replace), .block)
        }

        let blob = "blob:" + base + UUID().uuidString.lowercased()
        for target in [
            base + "api/export", base + "api/attachments/f-23", base + "api/artifacts/work/download?format=docx",
            blob,
        ] {
            try expect(target, .download, download: true)
            try expect(target, .download, link: true)
            try expect(target, .block)
            try expect(target, .block, source: false, download: true)
            try expect(target, .block, main: false, download: true)
        }
        for target in [
            "blob:https://example.org/" + UUID().uuidString, "blob:null/abc", base + "api/attachments/../state",
            base + "api/artifacts/x",
        ] {
            try expect(target, .block, download: true)
        }

        for name in ["review.eml", "compiled.DOCX", "📆 Notes.md", "page.html", "slides.pptx", "export.json"] {
            try check(WorkspacePolicy.fileExtension(name) != nil, "Rejected valid download name: " + name)
        }
        for name in [
            "../save.md", ".local.txt", "run.command", "folder:note.md", "note\\file.csv", "app.dmg",
            "preview\u{202e}.txt", "private\nfile.eml", "draft.txt ",
        ] {
            try check(WorkspacePolicy.fileExtension(name) == nil, "Unsafe download name: " + name)
        }
        let directory = URL(fileURLWithPath: root, isDirectory: true)
        let note = directory.appendingPathComponent("sample.md")
        let alias = directory.appendingPathComponent("alias.md")
        let empty = directory.appendingPathComponent("empty.txt")
        let large = directory.appendingPathComponent("oversize.txt")
        try check(WorkspacePolicy.canSave(note, expectedExtension: "md"), "Failed to choose a new destination.")
        try check(!WorkspacePolicy.canSave(note, expectedExtension: "txt"), "Changed download extension.")
        let absent = directory.appendingPathComponent("missing/report.md")
        try check(!WorkspacePolicy.canSave(absent, expectedExtension: "md"), "Missing destination directory.")
        let redirected = directory.appendingPathComponent("linked-folder")
        try FileManager.default.createSymbolicLink(at: redirected, withDestinationURL: directory)
        try check(
            !WorkspacePolicy.canSave(redirected.appendingPathComponent("report.md"), expectedExtension: "md"),
            "Accepted a linked destination directory.")
        try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: note)
        try check(!WorkspacePolicy.canSave(alias, expectedExtension: "md"), "Overwrote dangling symbolic link.")
        try Data("sample".utf8).write(to: note)
        try Data().write(to: empty)
        try Data().write(to: large)
        let handle = try FileHandle(forWritingTo: large)
        try handle.truncate(atOffset: 15 * 1024 * 1024 + 1)
        try handle.close()
        try check(!WorkspacePolicy.canSave(note, expectedExtension: "md"), "Overwrote existing file.")
        try check(WorkspacePolicy.uploadable(note), "Rejected ordinary file.")
        for forbidden in [alias, empty, large, directory, endpoint.url] {
            try check(!WorkspacePolicy.uploadable(forbidden), "Unsafe upload target.")
        }
        let folder = directory.appendingPathComponent("Garden & Café #1", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        let misleading = directory.appendingPathComponent("Test\u{202e}folder", isDirectory: true)
        try FileManager.default.createDirectory(at: misleading, withIntermediateDirectories: false)
        func reply(_ urls: [URL], accepted: Bool = true, current: Bool = true) -> [String: String] {
            WorkspacePolicy.folderReply(accepted: accepted, current: current, selection: urls)
        }
        try check(
            reply([folder]) == ["status": "selected", "path": folder.path],
            "The folder reply did not contain exactly the chosen path.")
        try check(reply([folder], accepted: false) == ["status": "cancelled"], "Cancellation leaked a path.")
        try check(reply([folder], current: false) == ["status": "cancelled"], "A stale page received a path.")
        for urls in [
            [], [note], [folder, directory], [alias], [redirected], [absent], [endpoint.url], [misleading],
            [URL(fileURLWithPath: "/", isDirectory: true)], [URL(string: folder.absoluteString + "?extra")!],
        ] {
            try check(reply(urls) == ["status": "invalid"], "Invalid folder reply included a path.")
        }
    }
}
