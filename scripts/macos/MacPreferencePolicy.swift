import Foundation

/// These preferences belong to this user and this copy of OpenDawn's workspace.
/// Registration at login always comes from macOS. Never infer it from a saved preference.
struct MacOptions: Codable, Equatable {
    var menu = true
    var status = false
    var awake = false
    var usesActivity: Bool { (menu && status) || awake }
}

enum MacLogin: String {
    case off, on, pending, developer, temporary, unavailable
}

enum MacPreferenceAction: String {
    case read, showMenu, hideMenu, showStatus, hideStatus
    case keepAwake, allowSleep, addLogin, removeLogin, manageLogin

    init?(_ body: Any, trusted: Bool) {
        guard trusted, let request = body as? [String: String], request.count == 1,
            let name = request["action"]
        else { return nil }
        self.init(rawValue: name)
    }

    var needsConfirmation: Bool { self == .addLogin || self == .removeLogin }

    func accepts(_ ticket: String?, foreground: Bool) -> Bool {
        self != .read && foreground && ticket == rawValue
    }

    /// A trusted click authorizes one specific operation in the foreground main frame.
    /// The page cannot invoke the isolated-world function or manufacture a ticket.
    static let gestureScript = #"""
        (() => {
          if (top !== window) return
          let ticket
          const clear = () => { ticket = undefined }
          window.addEventListener('click', event => {
            clear()
            if (!event.isTrusted || document.hidden || event.button !== 0) return
            const button = event.target?.closest?.('button[data-opendawn-mac-action]')
            if (!button || button.matches(':disabled') || !button.getClientRects().length) return
            ticket = {action: button.dataset.opendawnMacAction, button, start: performance.now(), created: Date.now()}
          }, true)
          window.addEventListener('pagehide', clear)
          document.addEventListener('visibilitychange', () => { if (document.hidden) clear() })
          globalThis.opendawnTakeMacGesture = () => {
            const saved = ticket
            clear()
            if (!saved || document.hidden || !saved.button.isConnected) return ''
            const age = Math.max(performance.now() - saved.start, Date.now() - saved.created)
            return age >= 0 && age < 3000 ? saved.action : ''
          }
        })()
        """#
}

@MainActor
protocol MacPreferenceDriver: AnyObject {
    var options: MacOptions { get set }
    var login: MacLogin { get }
    func registerLogin(_ enabled: Bool) throws
    func manageLogin()
    func holdIdleSleep(_ enabled: Bool)
}

@MainActor
final class MacPreferencePolicy {
    private let driver: MacPreferenceDriver
    private(set) var options: MacOptions
    private(set) var working: Bool?
    private(set) var holding = false
    private var began: ContinuousClock.Instant?
    // A stalled job must never leave an indefinite assertion. A positive idle
    // reading is needed to start the next interval, even after connection loss.
    static let limit: Duration = .seconds(2 * 60 * 60)

    init(_ driver: MacPreferenceDriver) {
        self.driver = driver
        options = driver.options
        if !options.menu { options.status = false }
    }

    var label: String {
        guard options.menu, options.status, let working else { return "" }
        return working ? "Working" : "Ready"
    }

    var snapshot: [String: Any] {
        ["menu": options.menu, "status": options.status, "awake": options.awake, "login": driver.login.rawValue]
    }

    /// Require the same command as the button. In particular, closing a native
    /// confirmation or losing focus cannot register or remove a login item.
    func apply(_ action: MacPreferenceAction, ticket: String?, foreground: Bool, confirmed: Bool = false)
        -> String?
    {
        guard action.accepts(ticket, foreground: foreground) else { return "unavailable" }
        if action.needsConfirmation && !confirmed { return "cancelled" }
        var next = options
        switch action {
        case .read: return "unavailable"
        case .showMenu: next.menu = true
        case .hideMenu:
            next.menu = false
            next.status = false
        case .showStatus:
            guard next.menu else { return "menu" }
            next.status = true
        case .hideStatus: next.status = false
        case .keepAwake: next.awake = true
        case .allowSleep: next.awake = false
        case .manageLogin:
            guard driver.login != .developer && driver.login != .temporary else { return "unavailable" }
            driver.manageLogin()
            return nil
        case .addLogin, .removeLogin:
            let enable = action == .addLogin
            let old = driver.login
            guard enable ? old == .off : (old == .on || old == .pending) else { return "changed" }
            do { try driver.registerLogin(enable) } catch { return "login" }
            let current = driver.login
            return (enable ? (current == .on || current == .pending) : current == .off) ? nil : "login"
        }
        if next != options {
            options = next
            driver.options = next
            if !options.usesActivity { working = nil }
            if !options.awake {
                began = nil
                release()
            }
        }
        return nil
    }

    private func release() {
        if holding { driver.holdIdleSleep(false) }
        holding = false
    }

    func sample(_ busy: Bool?, at now: ContinuousClock.Instant = .now) {
        working = options.usesActivity ? busy : nil
        guard options.awake, working == true else {
            if working == false || !options.awake { began = nil }
            release()
            return
        }
        let start = began ?? now
        began = start
        guard now - start < Self.limit else { return release() }
        if !holding { driver.holdIdleSleep(true) }
        holding = true
    }

    func stop() {
        sample(nil)
        began = nil
    }
}
