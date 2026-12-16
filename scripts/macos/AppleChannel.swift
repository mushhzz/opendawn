import CryptoKit
import Darwin
import Foundation

struct AppleReply: Encodable {
    let type: String
    var proof: String?
    var id: String?
    var service: AppleService?
    var allowed: [AppleService]?
    var items: [AppleRecord]?
    var truncated: Bool?
    var code: String?
    var connectorId: String?
    var destination: String?
}

/// The owner-only locator is created after the production HTTP listener binds its loopback port.
/// Never trust a health response or data supplied by the web page to select this socket.
private struct AppleLocator: Decodable, Equatable {
    let version: Int
    let root: String
    let port: UInt16
    let pid: pid_t
    let socket: String
    let secret: Data

    private static func owned(_ path: String, kind: mode_t) -> Bool {
        var info = stat()
        return lstat(path, &info) == 0 && info.st_mode & S_IFMT == kind && info.st_uid == getuid()
            && info.st_mode & 0o077 == 0
    }

    // Use the same realpath as Node. Foundation may shorten /private/tmp to /tmp on macOS.
    static func canonical(_ path: String) -> String? {
        guard path.hasPrefix("/"), !path.utf8.contains(0), let value = realpath(path, nil) else { return nil }
        defer { free(value) }
        return String(validatingCString: value)
    }

    static func load(root: String, data: String, port: UInt16) -> Self? {
        let directory = URL(fileURLWithPath: data, isDirectory: true).standardizedFileURL
        guard owned(directory.path, kind: S_IFDIR), let location = canonical(directory.path),
            let expected = canonical(root)
        else { return nil }
        let locator = directory.appendingPathComponent(".apple-" + String(port) + ".json")
        let fd = open(locator.path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK)
        guard fd >= 0 else { return nil }
        defer { close(fd) }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1,
            info.st_mode & 0o077 == 0, info.st_uid == getuid(), (1...16_384).contains(info.st_size)
        else { return nil }
        var bytes = [UInt8](repeating: 0, count: Int(info.st_size))
        guard read(fd, &bytes, Int(info.st_size)) == info.st_size,
            let value = try? JSONDecoder().decode(Self.self, from: Data(bytes)), value.version == 1,
            value.pid > 1, value.port == port, value.secret.count == 32,
            value.root == expected,
            value.socket.utf8.count <= 102, !value.socket.utf8.contains(0), value.socket.hasPrefix("/")
        else { return nil }
        let url = URL(fileURLWithPath: value.socket)
        let parent = url.deletingLastPathComponent()
        let workspace = parent.path == location
        let temporary =
            parent.deletingLastPathComponent().path == "/tmp" && parent.lastPathComponent.hasPrefix("opendawn-apple-")
        guard workspace || temporary, parent.path + "/" + url.lastPathComponent == value.socket,
            url.lastPathComponent.hasPrefix(".d-"), owned(parent.path, kind: S_IFDIR),
            owned(value.socket, kind: S_IFSOCK)
        else { return nil }
        return value
    }

    func openSocket() -> FileHandle? {
        let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return nil }
        var success = false
        defer { if !success { close(fd) } }
        var yes: Int32 = 1
        var limit = timeval(tv_sec: 2, tv_usec: 0)
        guard fcntl(fd, F_SETFD, FD_CLOEXEC) != -1,
            setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout.size(ofValue: yes))) == 0,
            setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &limit, socklen_t(MemoryLayout.size(ofValue: limit))) == 0
        else { return nil }
        var address = sockaddr_un()
        let size = MemoryLayout<sockaddr_un>.size
        address.sun_len = UInt8(size)
        address.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: socket.utf8) }
        let connected = withUnsafePointer(to: &address) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, socklen_t(size)) == 0 }
        }
        var uid: uid_t = 0
        var gid: gid_t = 0
        var peer: pid_t = 0
        var length = socklen_t(MemoryLayout.size(ofValue: peer))
        guard connected, getpeereid(fd, &uid, &gid) == 0, uid == getuid(),
            getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &peer, &length) == 0, peer == pid
        else { return nil }
        success = true
        return FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    }
}

/// Verify the loopback HTTP listener independently of EventKit and without occupying the Apple socket.
/// The only outgoing value is a fresh nonce. Local paths, the PID and the key stay out of HTTP.
enum WorkspaceIdentity {
    private final class LocalOnly: NSObject, URLSessionTaskDelegate {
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

    private struct Health: Decodable {
        let app: String
        let ok: Bool
    }

    static func verify(root: String, web: Endpoint) async -> Bool {
        guard !Task.isCancelled, !web.isOllama, web.port > 0, root.hasPrefix("/") else { return false }
        let folder = ProcessInfo.processInfo.environment["OPENDAWN_DATA_DIR"].flatMap { $0.isEmpty ? nil : $0 } ?? ".data"
        let base = URL(fileURLWithPath: root, isDirectory: true)
        let directory = URL(fileURLWithPath: folder, isDirectory: true, relativeTo: base).standardizedFileURL.path
        // The HTTP listener binds before the private locator is atomically published. Allow for a
        // missing or stale locator during startup. Never trust a cached proof or follow a redirect.
        let deadline = ContinuousClock.now + .seconds(1)
        var attempted: AppleLocator?
        var tries = 0
        repeat {
            guard !Task.isCancelled else { return false }
            if let value = AppleLocator.load(root: root, data: directory, port: web.port), value != attempted,
                let parent = AppleLocator.canonical(directory)
            {
                attempted = value
                tries += 1
                if await challenge(value, directory: parent, web: web), !Task.isCancelled,
                    AppleLocator.load(root: root, data: directory, port: web.port) == value,
                    AppleLocator.canonical(directory) == parent
                { return true }
                if tries == 2 { return false }
            }
            do { try await Task.sleep(for: .milliseconds(50)) } catch { return false }
        } while ContinuousClock.now < deadline
        return false
    }

    private static func challenge(_ value: AppleLocator, directory: String, web: Endpoint) async -> Bool {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.connectionProxyDictionary = ["HTTPEnable": false, "HTTPSEnable": false, "SOCKSEnable": false]
        config.timeoutIntervalForRequest = 0.8
        config.timeoutIntervalForResource = 1
        let session = URLSession(configuration: config, delegate: LocalOnly(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let nonce = SymmetricKey(size: .bits256).withUnsafeBytes { bytes in
            bytes.map { String(format: "%02x", $0) }.joined()
        }
        let url = web.url.appendingPathComponent("api/health")
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.setValue(nonce, forHTTPHeaderField: "X-OpenDawn-Workspace-Challenge")
        do {
            let (stream, reply) = try await session.bytes(for: request)
            guard let response = reply as? HTTPURLResponse, response.statusCode == 200, response.url == url,
                let proof = response.value(forHTTPHeaderField: "X-OpenDawn-Workspace-Proof"),
                proof.utf8.count == 44, let mac = Data(base64Encoded: proof), mac.count == 32
            else { return false }
            let fields = [
                "opendawn-workspace-v1", String(value.port), String(value.pid), value.root, directory, value.socket, nonce,
            ]
            let message = Data(fields.joined(separator: "\0").utf8)
            guard HMAC<SHA256>.isValidAuthenticationCode(mac, authenticating: message, using: SymmetricKey(data: value.secret))
            else { return false }
            var bytes = Data()
            for try await byte in stream {
                guard !Task.isCancelled, bytes.count < 4096 else { return false }
                bytes.append(byte)
            }
            let health = try JSONDecoder().decode(Health.self, from: bytes)
            return health.app == "opendawn" && health.ok
        } catch {
            return false
        }
    }
}

/// Delimited JSON over a single full-duplex socket. No TCP listener or secret in an HTTP request.
@MainActor
final class AppleChannel {
    private let key: SymmetricKey
    private let handle: FileHandle
    private let writer = DispatchQueue(label: "local.opendawn.apple-writer")
    private var input = Data()
    private var source: DispatchSourceRead?
    private var read: ((AppleCommand?) -> Void)?
    private var challenge: String?

    init?(root: String, data: String, port: UInt16) {
        guard let config = AppleLocator.load(root: root, data: data, port: port),
            let socket = config.openSocket()
        else { return nil }
        key = SymmetricKey(data: config.secret)
        handle = socket
    }

    func start(_ onCommand: @escaping (AppleCommand?) -> Void) {
        let source = DispatchSource.makeReadSource(fileDescriptor: handle.fileDescriptor, queue: .main)
        source.setEventHandler { [weak self] in self?.receive() }
        source.setCancelHandler { [handle] in withExtendedLifetime(handle) {} }
        self.source = source
        self.read = onCommand
        source.resume()
    }

    private func proof(_ side: String, _ challenge: String) -> String {
        let payload = Data(("opendawn-apple-v1:" + side + ":" + challenge).utf8)
        return HMAC<SHA256>.authenticationCode(for: payload, using: key).map { String(format: "%02x", $0) }
            .joined()
    }

    func respond(_ challenge: String) -> Bool {
        guard self.challenge == nil, challenge.utf8.count == 64,
            challenge.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
        else { return false }
        self.challenge = challenge
        send(AppleReply(type: "pair", proof: proof("client", challenge)))
        return true
    }

    func verified(_ proof: String) -> Bool {
        guard let challenge else { return false }
        return self.proof("server", challenge) == proof
    }

    private func receive() {
        guard source != nil else { return }
        var bytes = [UInt8](repeating: 0, count: 32_768)
        let size = recv(handle.fileDescriptor, &bytes, 32_768, MSG_DONTWAIT)
        if size < 0 && (errno == EWOULDBLOCK || errno == EINTR) { return }
        guard size > 0 else { return finish() }
        input.append(contentsOf: bytes.prefix(size))
        while let end = input.firstIndex(of: 10) {
            let frame = input[..<end]
            guard frame.count <= 65_536,
                let command = try? JSONDecoder().decode(AppleCommand.self, from: frame)
            else { return finish() }
            input.removeSubrange(...end)
            read?(command)
            if source == nil { return }
        }
        if input.count > 65_536 { finish() }
    }

    func send(_ reply: AppleReply) {
        guard source != nil, var packet = try? JSONEncoder().encode(reply), packet.count <= 1_048_576 else {
            return finish()
        }
        packet.append(10)
        writer.async { [weak self, handle, packet] in
            do { try handle.write(contentsOf: packet) } catch { Task { @MainActor in self?.finish() } }
        }
    }

    func finish() {
        guard let source else { return }
        self.source = nil
        source.cancel()
        _ = shutdown(handle.fileDescriptor, SHUT_RDWR)
        let handler = read
        read = nil
        handler?(nil)
    }
}
