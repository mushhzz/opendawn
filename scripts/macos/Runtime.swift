import Foundation

struct LauncherError: LocalizedError {
    var errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

struct RuntimePaths: Codable {
    let root: String
    let node: String
    let ollama: String?
    let cliDirectories: [String]
    var package: String? = nil

    var serverArguments: [String] {
        package.map { [$0 + "/server/main.ts", "--packaged"] } ?? ["server/main.ts"]
    }

    // The private workspace lives outside the signed app, even if the app is
    // moved, updated, opened from a read-only volume or run from another folder.
    static func packaged(contents: URL, profile: URL, home: URL) throws -> Self {
        let resources = contents.appendingPathComponent("Resources")
        let manifest = resources.appendingPathComponent("LocalRuntime.json")
        struct LocalRuntime: Decodable { let version: Int; let commands: [String] }
        guard let config = try? JSONDecoder().decode(LocalRuntime.self, from: Data(contentsOf: manifest)),
            config.version == 1
        else { throw LauncherError("The Mac package is incomplete. Rebuild with npm run mac:package.") }
        let bin = ["/opt/homebrew/bin", "/usr/local/bin", "/Applications/Ollama.app/Contents/Resources"]
        let personal = config.commands.compactMap { entry -> String? in
            guard !entry.hasPrefix("/"), !entry.contains(":"), !entry.contains("..") else { return nil }
            return home.appendingPathComponent(entry, isDirectory: true).path
        }
        let directories = bin + personal
        let ollama = directories.map { $0 + "/ollama" }.first { FileManager.default.isExecutableFile(atPath: $0) }
        return Self(
            root: profile.path, node: contents.appendingPathComponent("Helpers/node").path,
            ollama: ollama, cliDirectories: directories, package: resources.appendingPathComponent("Workspace").path)
    }

    static func bundled() throws -> Self {
        if Bundle.main.url(forResource: "LocalRuntime", withExtension: "json") != nil {
            let files = FileManager.default
            let data = try files.url(for: .applicationSupportDirectory, in: .userDomainMask,
                appropriateFor: nil, create: false)
            return try packaged(
                contents: Bundle.main.bundleURL.appendingPathComponent("Contents"),
                profile: data.appendingPathComponent("OpenDawn", isDirectory: true),
                home: files.homeDirectoryForCurrentUser)
        }
        guard let url = Bundle.main.url(forResource: "Runtime", withExtension: "json"),
            let paths = try? JSONDecoder().decode(Self.self, from: Data(contentsOf: url)),
            paths.root.hasPrefix("/"), paths.node.hasPrefix("/")
        else {
            throw LauncherError("Rebuild the launcher with scripts/macos/build.sh in the project folder.")
        }
        return paths
    }

    func prepareProfile() throws {
        guard package != nil else { return }
        let files = FileManager.default
        try files.createDirectory(atPath: root, withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700])
        let attrs = try files.attributesOfItem(atPath: root)
        guard attrs[.type] as? FileAttributeType == .typeDirectory,
            (attrs[.ownerAccountID] as? NSNumber)?.uint32Value == getuid(),
            let mode = attrs[.posixPermissions] as? NSNumber, mode.intValue & 0o077 == 0
        else {
            throw LauncherError("OpenDawn needs a private folder in Application Support. Check the folder permissions.")
        }
    }

    func checkInstallation() throws {
        let files = FileManager.default
        if let package {
            let assets = ["/server/main.ts", "/node_modules/express/package.json", "/dist/client/index.html",
                "/scripts/ocr/recognize.js", "/speech/onnx-community/whisper-base.en/onnx/encoder_model_quantized.onnx",
                "/speech/onnx-community/whisper-base.en/onnx/decoder_model_merged_quantized.onnx", "/browsers"]
            guard files.isExecutableFile(atPath: node),
                assets.allSatisfy({ files.isReadableFile(atPath: package + $0) })
            else { throw LauncherError("Quit OpenDawn and reopen it from its current location. If files are missing, extract a fresh copy of the Mac app.") }
            return
        }
        guard files.isExecutableFile(atPath: node) else {
            throw LauncherError("Node moved. Rebuild the launcher with scripts/macos/build.sh.")
        }
        guard files.isReadableFile(atPath: root + "/server/main.ts") else {
            throw LauncherError(
                "The project moved. Rebuild the launcher in its new location with scripts/macos/build.sh.")
        }
        guard files.isReadableFile(atPath: root + "/node_modules/express/package.json") else {
            throw LauncherError("The project dependencies are missing. Run npm ci in the project folder.")
        }
        guard files.isReadableFile(atPath: root + "/dist/client/index.html") else {
            throw LauncherError("The web app needs a build. Run npm run build in the project folder.")
        }
    }

    // Finder does not run shell profiles. Use recorded executable directories and ordinary system paths.
    var searchPath: String {
        let nodeDirectory = URL(fileURLWithPath: node).deletingLastPathComponent().path
        let systemPaths = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
        var seen = Set<String>()
        return ([nodeDirectory] + cliDirectories + systemPaths)
            .filter { $0.hasPrefix("/") && !$0.contains(":") && seen.insert($0).inserted }
            .joined(separator: ":")
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        completionHandler(.cancelAuthenticationChallenge, nil)
    }
}

enum Health: Equatable {
    case ready, absent, occupied
}

struct Endpoint {
    let port: UInt16
    let isOllama: Bool
    var url: URL { URL(string: "http://127.0.0.1:\(port)/")! }

    private struct OpenDawnResponse: Decodable {
        let app: String
        let ok: Bool
    }
    private struct OllamaResponse: Decodable { let version: String }

    private func probeSession() -> URLSession {
        let policy = URLSessionConfiguration.ephemeral
        policy.urlCache = nil
        policy.httpCookieStorage = nil
        policy.urlCredentialStorage = nil
        policy.connectionProxyDictionary = ["HTTPEnable": false, "HTTPSEnable": false, "SOCKSEnable": false]
        policy.timeoutIntervalForRequest = 1.2
        policy.timeoutIntervalForResource = 2
        return URLSession(configuration: policy, delegate: NoRedirect(), delegateQueue: nil)
    }

    /// Caller verifies the workspace before each poll. Only exact, bounded
    /// responses from the loopback port can keep an idle-sleep assertion alive.
    func opendawnWork() async -> Bool? {
        guard !isOllama, port > 0, !Task.isCancelled else { return nil }
        let session = probeSession()
        defer { session.invalidateAndCancel() }
        let target = url.appendingPathComponent("api/mac-tools/activity")
        var request = URLRequest(url: target, cachePolicy: .reloadIgnoringLocalCacheData)
        request.setValue("1", forHTTPHeaderField: "X-OpenDawn-Mac-Activity")
        do {
            let (bytes, reply) = try await session.bytes(for: request)
            guard let response = reply as? HTTPURLResponse, response.statusCode == 200, response.url == target,
                response.mimeType == "application/json"
            else { return nil }
            var data = Data()
            for try await byte in bytes {
                guard !Task.isCancelled, data.count < 5 else { return nil }
                data.append(byte)
            }
            if data == Data("true".utf8) { return true }
            if data == Data("false".utf8) { return false }
        } catch {}
        return nil
    }

    func probe() async -> Health {
        let session = probeSession()
        defer { session.invalidateAndCancel() }
        do {
            let path = isOllama ? "api/version" : "api/health"
            let (bytes, response) = try await session.bytes(from: url.appendingPathComponent(path))
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { return .occupied }
            var data = Data()
            for try await byte in bytes {
                guard data.count < 4096 else { return .occupied }
                data.append(byte)
            }
            if isOllama {
                let status = try JSONDecoder().decode(OllamaResponse.self, from: data)
                return status.version.isEmpty ? .occupied : .ready
            }
            let status = try JSONDecoder().decode(OpenDawnResponse.self, from: data)
            return status.app == "opendawn" && status.ok ? .ready : .occupied
        } catch let error as URLError where error.code == .cannotConnectToHost {
            return .absent
        } catch {
            // A different service, redirect, timeout or malformed response never authorizes opening a browser.
            return .occupied
        }
    }
}

@MainActor
final class LocalServices {
    let paths: RuntimePaths
    let web: Endpoint
    let model: Endpoint
    private var server: Process?
    private var ollama: Process?
    private(set) var modelReady = false
    private(set) var reusedServer = false
    private(set) var reusedOllama = false
    private(set) var stopping = false
    var ownsServer: Bool { server?.isRunning == true }
    var ownsOllama: Bool { ollama?.isRunning == true }

    init(paths: RuntimePaths, webPort: UInt16 = 4417, modelPort: UInt16 = 11434) {
        self.paths = paths
        web = Endpoint(port: webPort, isOllama: false)
        model = Endpoint(port: modelPort, isOllama: true)
    }

    private func start(_ executable: String, arguments: [String], forModel: Bool) throws -> Process {
        try Task.checkCancellation()
        guard !stopping else { throw CancellationError() }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.currentDirectoryURL = URL(fileURLWithPath: paths.root, isDirectory: true)
        process.arguments = arguments
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        let forwarded = [
            "HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "__CF_USER_TEXT_ENCODING",
        ]
        var environment = ProcessInfo.processInfo.environment.filter { key, _ in
            if forwarded.contains(key) { return true }
            if forModel { return key == "OLLAMA_MODELS" }
            return key.hasPrefix("OPENDAWN_") || key == "CLAUDE_CONFIG_DIR" || key == "CODEX_HOME"
        }
        environment["PATH"] = paths.searchPath
        if forModel {
            environment["OLLAMA_HOST"] = "127.0.0.1:\(model.port)"
            environment["OLLAMA_NO_CLOUD"] = "1"
        } else {
            environment["OPENDAWN_PORT"] = String(web.port)
        }
        process.environment = environment
        try process.run()
        return process
    }

    private func waitFor(_ endpoint: Endpoint, process: Process, seconds: Int) async throws -> Health {
        let deadline = ContinuousClock.now + .seconds(seconds)
        while ContinuousClock.now < deadline {
            try Task.checkCancellation()
            let state = await endpoint.probe()
            if state != .absent || !process.isRunning { return state }
            try await Task.sleep(for: .milliseconds(140))
        }
        return .absent
    }

    private func ensureOllama() async throws -> Bool {
        let state = await model.probe()
        if state != .absent { return state == .ready }
        if !ownsOllama, let path = paths.ollama, FileManager.default.isExecutableFile(atPath: path) {
            // Ollama is optional. Missing or unavailable Ollama must not block other providers.
            ollama = try? start(path, arguments: ["serve"], forModel: true)
        }
        guard let process = ollama else { return false }
        return try await waitFor(model, process: process, seconds: 5) == .ready
    }

    func prepare() async throws {
        try Task.checkCancellation()
        guard !stopping else { throw CancellationError() }
        let unavailable = LauncherError(
            "Port \(web.port) did not return the OpenDawn health check. Close the conflicting service or try again."
        )
        try paths.prepareProfile()
        switch await web.probe() {
        case .occupied: throw unavailable
        case .ready: break
        case .absent:
            if !ownsServer {
                try paths.checkInstallation()
                server = try start(
                    paths.node, arguments: paths.serverArguments + ["--port", String(web.port)], forModel: false)
            }
            guard let process = server, try await waitFor(web, process: process, seconds: 15) == .ready else {
                throw LauncherError(
                    paths.package == nil ? "The server did not start. Run npm start in the project folder to see the startup error." : "The local service could not start. Check the OpenDawn folder in Application Support and the installed app.")
            }
        }
        try Task.checkCancellation()
        modelReady = try await ensureOllama()
        try Task.checkCancellation()
        guard await web.probe() == .ready else { throw unavailable }
        reusedServer = !ownsServer
        reusedOllama = modelReady && !ownsOllama
    }

    /// Process handles are populated only by start(). Never infer ownership from port, PID file or process name.
    func stop() async -> Bool {
        stopping = true
        let owned = [server, ollama].compactMap { $0 }
        for process in owned where process.isRunning { process.terminate() }
        for tick in 0..<120 {
            if !owned.contains(where: { $0.isRunning }) { return true }
            if tick == 60 {
                for process in owned where process.isRunning { process.interrupt() }
            }
            try? await Task.sleep(for: .milliseconds(100))
        }
        let stopped = !owned.contains(where: { $0.isRunning })
        if !stopped { stopping = false }
        return stopped
    }
}
