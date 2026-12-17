import AppKit

@MainActor
private final class MenuController: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private let services: LocalServices
    private var status: NSStatusItem!
    private let webStatus = NSMenuItem()
    private let modelStatus = NSMenuItem()
    private let openItem = NSMenuItem()
    private let hideItem = NSMenuItem()
    private var workspace: WorkspaceWindow?
    private var revealTitle: String {
        services.paths.package == nil ? "Show Project in Finder" : "Show Workspace in Finder"
    }
    private let incoming = NativeFiles()
    private lazy var apple = NativeAppleSources(root: services.paths.root, web: services.web)
    private lazy var preferences = NativeMacPreferences(
        root: services.paths.root, web: services.web, packaged: services.paths.package != nil
    ) { [weak self] show, label in
        self?.renderMenu(show: show, label: label)
    }
    private lazy var notifications = NativeNotifications(root: services.paths.root, web: services.web) {
        [weak self] in self?.openWorkspace()
    }
    private var opening: Task<Void, Never>?
    private var shuttingDown = false
    private var signals: [DispatchSourceSignal] = []

    init(paths: RuntimePaths) {
        services = LocalServices(paths: paths)
        super.init()
    }

    func applicationWillFinishLaunching(_ notification: Notification) {
        // Register for existing alert clicks before launch completes. This never requests authorization.
        _ = notifications
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        guard !shuttingDown, !urls.isEmpty else { return }
        incoming.inbox.receive(urls)
        // Finder may launch the app with its first batch, before the menus even exist.
        if status != nil { openWorkspace() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        installMenus()
        status = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        let icon = NSImage(named: "MenuIcon") ?? NSApplication.shared.applicationIconImage
        icon?.size = NSSize(width: 22, height: 22)
        status.button?.image = icon
        status.button?.toolTip = "OpenDawn"
        status.button?.setAccessibilityLabel("OpenDawn")
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.delegate = self
        webStatus.isEnabled = false
        modelStatus.isEnabled = false
        menu.addItem(webStatus)
        menu.addItem(modelStatus)
        menu.addItem(.separator())
        openItem.title = "Show OpenDawn"
        openItem.target = self
        openItem.action = #selector(openWorkspace)
        openItem.keyEquivalent = "o"
        menu.addItem(openItem)
        hideItem.title = "Hide Window"
        hideItem.target = self
        hideItem.action = #selector(toggleWindow)
        menu.addItem(hideItem)
        menu.addItem(withTitle: "Open in Browser", action: #selector(openBrowser), keyEquivalent: "")
            .target = self
        menu.addItem(
            withTitle: revealTitle, action: #selector(revealProject), keyEquivalent: ""
        )
        .target = self
        menu.addItem(.separator())
        menu.addItem(
            withTitle: "Quit OpenDawn", action: #selector(NSApplication.terminate(_:)),
            keyEquivalent: "q"
        ).target = NSApp
        status.menu = menu
        preferences.render()

        for number in [SIGTERM, SIGINT] {
            signal(number, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
            source.setEventHandler { [weak self] in self?.requestQuit() }
            source.resume()
            signals.append(source)
        }
        openWorkspace()
    }

    /// AppKit enters a nested event loop for terminateLater. Calling terminate
    /// directly from a main-queue callback prevents the main-actor task in
    /// applicationShouldTerminate from running. Return to the run loop first.
    private func requestQuit() {
        guard !shuttingDown else { return }
        NSApp.perform(#selector(NSApplication.terminate(_:)), with: nil, afterDelay: 0)
    }

    private func renderMenu(show: Bool, label: String) {
        guard let status else { return }
        if status.isVisible != show { status.isVisible = show }
        guard let button = status.button else { return }
        if button.title == label { return }
        status.length = label.isEmpty ? NSStatusItem.squareLength : NSStatusItem.variableLength
        button.imagePosition = label.isEmpty ? .imageOnly : .imageLeading
        button.title = label
        let detail = label.isEmpty ? "OpenDawn" : "OpenDawn · " + label
        button.toolTip = detail
        button.setAccessibilityLabel(detail)
    }

    private func installMenus() {
        let bar = NSMenu()
        func submenu(_ title: String) -> NSMenu {
            let item = NSMenuItem()
            let menu = NSMenu(title: title)
            item.submenu = menu
            bar.addItem(item)
            return menu
        }
        func item(
            _ menu: NSMenu, _ title: String, _ action: Selector, _ key: String = "",
            _ modifiers: NSEvent.ModifierFlags = [.command], target: AnyObject? = nil
        ) {
            let entry = menu.addItem(withTitle: title, action: action, keyEquivalent: key)
            entry.target = target
            if !key.isEmpty { entry.keyEquivalentModifierMask = modifiers }
        }
        let app = submenu("OpenDawn")
        item(
            app, "About OpenDawn", #selector(NSApplication.orderFrontStandardAboutPanel(_:)),
            target: NSApp)
        app.addItem(.separator())
        item(app, "Hide OpenDawn", #selector(NSApplication.hide(_:)), "h", target: NSApp)
        item(
            app, "Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h",
            [.command, .option], target: NSApp)
        item(app, "Show All", #selector(NSApplication.unhideAllApplications(_:)), target: NSApp)
        app.addItem(.separator())
        item(app, "Quit OpenDawn", #selector(NSApplication.terminate(_:)), "q", target: NSApp)

        let file = submenu("File")
        item(file, "Show OpenDawn", #selector(openWorkspace), "o", target: self)
        item(file, "Open in Browser", #selector(openBrowser), "o", [.command, .shift], target: self)
        item(file, revealTitle, #selector(revealProject), target: self)
        file.addItem(.separator())
        item(file, "Close Window", #selector(NSWindow.performClose(_:)), "w")

        // Use the responder chain so the active WebKit text field owns editing and undo.
        let edit = submenu("Edit")
        item(edit, "Undo", NSSelectorFromString("undo:"), "z")
        item(edit, "Redo", NSSelectorFromString("redo:"), "z", [.command, .shift])
        edit.addItem(.separator())
        item(edit, "Cut", #selector(NSText.cut(_:)), "x")
        item(edit, "Copy", #selector(NSText.copy(_:)), "c")
        item(edit, "Paste", #selector(NSText.paste(_:)), "v")
        item(
            edit, "Paste and Match Style", NSSelectorFromString("pasteAsPlainText:"), "v",
            [.command, .shift, .option])
        item(edit, "Select All", #selector(NSText.selectAll(_:)), "a")

        let view = submenu("View")
        item(view, "Talk with OpenDawn", #selector(talkWithOpenDawn), "t", [.command, .control], target: self)
        view.addItem(.separator())
        item(view, "Reload Workspace", #selector(reloadWorkspace), "r", target: self)
        view.addItem(.separator())
        item(view, "Actual Size", #selector(actualSize), "0", target: self)
        item(view, "Zoom In", #selector(zoomIn), "+", target: self)
        item(view, "Zoom Out", #selector(zoomOut), "-", target: self)
        view.addItem(.separator())
        item(
            view, "Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f",
            [.control, .command])

        let windows = submenu("Window")
        item(windows, "Show or Hide OpenDawn", #selector(toggleWindow), "\\", target: self)
        item(windows, "Minimize", #selector(NSWindow.performMiniaturize(_:)), "m")
        item(windows, "Zoom", #selector(NSWindow.performZoom(_:)))
        item(
            windows, "Maximize or Restore Width", #selector(toggleWidth), "m", [.command, .shift],
            target: self)
        NSApp.mainMenu = bar
        NSApp.windowsMenu = windows
    }

    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        let menu = NSMenu()
        menu.addItem(withTitle: "Show OpenDawn", action: #selector(openWorkspace), keyEquivalent: "")
            .target = self
        menu.addItem(withTitle: "Open in Browser", action: #selector(openBrowser), keyEquivalent: "")
            .target = self
        return menu
    }

    @objc private func talkWithOpenDawn() { workspace?.showVoiceChat() }
    @objc private func zoomIn() { workspace?.adjustZoom(0.1) }
    @objc private func zoomOut() { workspace?.adjustZoom(-0.1) }
    @objc private func actualSize() { workspace?.adjustZoom(0) }
    @objc private func toggleWidth() { workspace?.toggleWidth() }
    @objc private func toggleWindow() {
        if let workspace, workspace.visible { workspace.hide() } else { openWorkspace() }
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        let busy = opening != nil || shuttingDown
        openItem.isEnabled = !busy
        hideItem.isHidden = workspace?.visible != true
        if shuttingDown {
            webStatus.title = "Stopping OpenDawn…"
        } else if busy {
            webStatus.title = "Opening OpenDawn…"
        } else if services.ownsServer {
            webStatus.title = "OpenDawn · Running"
        } else {
            webStatus.title =
                services.reusedServer ? "OpenDawn · Existing server" : "OpenDawn · Stopped"
        }
        if services.ownsOllama {
            modelStatus.title = services.modelReady ? "Ollama · Started here" : "Ollama · Starting"
        } else {
            modelStatus.title =
                services.reusedOllama ? "Ollama · Existing server" : "Ollama · Unavailable"
        }
        modelStatus.isHidden = busy
    }

    @objc private func revealProject() {
        NSWorkspace.shared.open(URL(fileURLWithPath: services.paths.root, isDirectory: true))
    }

    @objc private func openWorkspace() { prepareWindow() }
    @objc private func reloadWorkspace() { prepareWindow(reload: true) }
    @objc private func openBrowser() { prepareWindow(browser: true) }

    private func prepareWindow(browser: Bool = false, reload: Bool = false) {
        guard opening == nil && !shuttingDown else { return }
        opening = Task { @MainActor [self] in
            defer { opening = nil }
            do {
                try await services.prepare()
                guard await WorkspaceIdentity.verify(root: services.paths.root, web: services.web) else {
                    throw LauncherError("The service on port 4417 could not verify this workspace. Quit the other OpenDawn server and reopen the app.")
                }
                try Task.checkCancellation()
                guard !shuttingDown else { return }
                if browser {
                    let url = workspace?.browserURL ?? services.web.url
                    guard NSWorkspace.shared.open(url) else {
                        throw LauncherError("Open \(services.web.url.absoluteString) in your browser.")
                    }
                    if !incoming.inbox.hasPending { return }
                }
                if workspace == nil {
                    workspace = WorkspaceWindow(
                        root: services.paths.root, web: services.web, notifications: notifications,
                        apple: apple, incoming: incoming, preferences: preferences,
                        retry: { [weak self] in self?.reloadWorkspace() },
                        handoff: { [weak self] in self?.openBrowser() })
                }
                workspace?.present(reload: reload)
            } catch {
                if shuttingDown || Task.isCancelled { return }
                let alert = NSAlert()
                alert.messageText = "Couldn’t open OpenDawn"
                alert.informativeText = error.localizedDescription
                alert.addButton(withTitle: "Try Again")
                alert.addButton(withTitle: revealTitle)
                alert.addButton(withTitle: "Quit")
                NSApp.activate(ignoringOtherApps: true)
                switch alert.runModal() {
                case .alertFirstButtonReturn:
                    DispatchQueue.main.async { self.prepareWindow(browser: browser, reload: reload) }
                case .alertSecondButtonReturn:
                    incoming.cancel()
                    revealProject()
                default: requestQuit()
                }
            }
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openWorkspace()
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationDidBecomeActive(_ notification: Notification) {
        if !shuttingDown, workspace != nil { apple.resume() }
    }

    func applicationDidResignActive(_ notification: Notification) { incoming.cancelReview() }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if shuttingDown { return .terminateLater }
        shuttingDown = true
        opening?.cancel()
        incoming.cancel()
        workspace?.stop()
        workspace = nil
        Task { @MainActor in
            let stopped = await services.stop()
            if !stopped {
                let alert = NSAlert()
                alert.messageText = "OpenDawn is still stopping"
                alert.informativeText =
                    "A service launched by this app is still running. Wait a moment and choose Quit again."
                alert.runModal()
                shuttingDown = false
            }
            sender.reply(toApplicationShouldTerminate: stopped)
        }
        return .terminateLater
    }
}

@main
private enum OpenDawnLauncher {
    @MainActor static func main() {
        let checkOnly = CommandLine.arguments.contains("--check")
        do {
            let paths = try RuntimePaths.bundled()
            if checkOnly {
                try paths.checkInstallation()
                print("OpenDawn launcher paths and production build are available.")
                return
            }
            let app = NSApplication.shared
            let controller = MenuController(paths: paths)
            app.setActivationPolicy(.regular)
            app.delegate = controller
            withExtendedLifetime(controller) { app.run() }
        } catch {
            if checkOnly {
                FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
                exit(1)
            }
            let alert = NSAlert()
            alert.messageText = "OpenDawn needs a new launcher"
            alert.informativeText = error.localizedDescription
            alert.runModal()
        }
    }
}
