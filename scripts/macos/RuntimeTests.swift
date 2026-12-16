import Darwin
import Foundation

private func require(_ ok: Bool, _ message: String) throws {
    if !ok { throw LauncherError(message) }
}

private func port() throws -> UInt16 {
    let handle = socket(AF_INET, SOCK_STREAM, 0)
    try require(handle >= 0, "Cannot allocate a local socket.")
    defer { close(handle) }
    var address = sockaddr_in()
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    address.sin_family = sa_family_t(AF_INET)
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    var length = socklen_t(MemoryLayout<sockaddr_in>.size)
    let ok = withUnsafeMutablePointer(to: &address) { ptr in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            bind(handle, $0, length) == 0 && getsockname(handle, $0, &length) == 0
        }
    }
    try require(ok, "Could not reserve an ephemeral test port.")
    return UInt16(bigEndian: address.sin_port)
}

@main
private enum LauncherTests {
    @MainActor static func main() async {
        do {
            try await run()
            print("OpenDawn launcher checks passed without opening a browser or window.")
        } catch {
            FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
            exit(1)
        }
    }

    @MainActor private static func run() async throws {
        let root = CommandLine.arguments[1]
        try PolicyChecks.run(root: root)
        try await FinderChecks.run(root: root)
        try TextSelectionChecks.run()
        try MacPreferenceChecks.run()
        try await NotificationChecks.run(root: root)
        let path = RuntimePaths(
            root: root, node: CommandLine.arguments[2], ollama: root + "/model.mjs", cliDirectories: [])
        let webPort = try port()
        var modelPort = try port()
        while webPort == modelPort { modelPort = try port() }
        let primary = LocalServices(paths: path, webPort: webPort, modelPort: modelPort)
        let duplicate = LocalServices(paths: path, webPort: webPort, modelPort: modelPort)
        func mode(_ value: String) throws {
            try value.write(toFile: root + "/mode", atomically: true, encoding: .utf8)
        }
        func events() throws -> String { try String(contentsOfFile: root + "/events", encoding: .utf8) }
        do {
            try mode("ok")
            try path.checkInstallation()
            try await primary.prepare()
            try require(primary.ownsServer && primary.ownsOllama && primary.modelReady, "Cold start failed.")
            try await primary.prepare()
            try await duplicate.prepare()
            try require(
                !duplicate.ownsServer && !duplicate.ownsOllama && duplicate.modelReady,
                "A reused service was claimed.")
            try require(
                duplicate.reusedServer && duplicate.reusedOllama,
                "The menu could not distinguish existing services.")
            try require(try events() == "started web\nstarted model\n", "A duplicate service was started.")
            try require(await duplicate.stop(), "A launcher with no owned services failed to stop.")
            try require(await primary.web.probe() == .ready, "A reused server was stopped.")
            try require(await primary.model.probe() == .ready, "A reused model was stopped.")
            try require(await primary.web.opendawnWork() == true, "The synthetic active job was missed.")
            try require(await primary.model.opendawnWork() == nil, "The model service supplied Mac activity.")
            try mode("idle")
            try require(await primary.web.opendawnWork() == false, "The synthetic idle worker was missed.")

            for name in ["foreign", "bad-ok", "redirect", "oversize", "broken"] {
                try mode(name)
                try require(await primary.web.opendawnWork() == nil, "Invalid Mac activity was trusted: " + name)
                let fresh = LocalServices(paths: path, webPort: webPort, modelPort: modelPort)
                var rejected = false
                do { try await fresh.prepare() } catch { rejected = true }
                try require(
                    rejected && !fresh.ownsServer && !fresh.ownsOllama,
                    "An invalid response was trusted: \(name)."
                )
                try require(await fresh.stop(), "Foreign service cleanup failed.")
            }
            let log = try events()
            try require(!log.contains("followed redirect"), "A redirect escaped the health probe.")
            try mode("ok")
            try require(await primary.stop(), "Owned services did not stop.")
            try require(await primary.web.probe() == .absent, "Owned server still listening.")
            try require(await primary.model.probe() == .absent, "Owned model still listening.")
            let stopped = try events()
            try require(
                stopped.contains("stopped model") && stopped.contains("stopped web"),
                "Graceful quit did not arrive.")
        } catch {
            _ = await duplicate.stop()
            _ = await primary.stop()
            throw error
        }

        let interrupted = LocalServices(paths: path, webPort: webPort, modelPort: modelPort)
        let startup = Task { try await interrupted.prepare() }
        for _ in 0..<100 where !interrupted.ownsServer { try await Task.sleep(for: .milliseconds(15)) }
        let started = interrupted.ownsServer
        startup.cancel()
        let closed = await interrupted.stop()
        _ = await startup.result
        try require(started && closed, "Quitting while opening left an owned process behind.")
        try require(await interrupted.web.probe() == .absent, "A cancelled launch left the server running.")

        let production = RuntimePaths(
            root: CommandLine.arguments[3], node: path.node, ollama: nil, cliDirectories: [])
        let isolated = LocalServices(paths: production, webPort: webPort, modelPort: modelPort)
        do {
            try await isolated.prepare()
            try require(
                isolated.ownsServer && !isolated.ownsOllama && !isolated.modelReady,
                "The real server needed Ollama to open.")
            try require(await isolated.web.probe() == .ready, "The real health check failed.")
            try require(await isolated.web.opendawnWork() == false, "The isolated workspace had unexpected activity.")
            try await AppleChecks.run(root: production.root, web: isolated.web)
            try require(await isolated.stop(), "The real isolated backend did not stop.")
            try require(await isolated.web.probe() == .absent, "The real backend still holds the port.")
        } catch {
            _ = await isolated.stop()
            throw error
        }

        if let app = ProcessInfo.processInfo.environment["OPENDAWN_TEST_PACKAGE_PATH"], !app.isEmpty {
            unsetenv("OPENDAWN_DATA_DIR")
            // Run from a moved app with a new user directory. Neither the user's
            // workspace nor a second real Ollama daemon participates in this test.
            let contents = URL(fileURLWithPath: app).appendingPathComponent("Contents")
            let home = URL(fileURLWithPath: root).appendingPathComponent("Sample user")
            let profile = home.appendingPathComponent("Library/Application Support/OpenDawn")
            let bundled = try RuntimePaths.packaged(contents: contents, profile: profile, home: home)
            try bundled.checkInstallation()
            let config = RuntimePaths(root: bundled.root, node: bundled.node, ollama: nil,
                cliDirectories: bundled.cliDirectories, package: bundled.package)
            let moved = LocalServices(paths: config, webPort: webPort, modelPort: modelPort)
            let duplicate = LocalServices(paths: config, webPort: webPort, modelPort: modelPort)
            do {
                try await moved.prepare()
                try require(moved.ownsServer && !moved.ownsOllama, "The moved app did not own its server.")
                try require(await WorkspaceIdentity.verify(root: profile.path, web: moved.web),
                    "The moved application did not recognize its workspace.")
                try require(FileManager.default.fileExists(atPath: profile.appendingPathComponent(".data/opendawn.sqlite").path),
                    "The packaged app wrote data outside its expected profile.")
                try await duplicate.prepare()
                try require(duplicate.reusedServer && !duplicate.ownsServer, "A second copy did not reuse the same service.")
                try require(await duplicate.stop(), "The second copy did not exit cleanly.")
                try require(await WorkspaceIdentity.verify(root: profile.path, web: moved.web),
                    "Stopping the second copy disrupted the first.")
                try require(await moved.stop(), "Packaged service did not exit.")
                try require(await moved.web.probe() == .absent, "Port is still busy after package shutdown.")
                print("Moved Mac package passed native startup, workspace proof, reuse and shutdown.")
            } catch {
                _ = await duplicate.stop()
                _ = await moved.stop()
                throw error
            }
        }
    }
}
