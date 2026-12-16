import Foundation

/// No real defaults, power assertions, login items, prompts or windows.
@MainActor
private final class SyntheticMac: MacPreferenceDriver {
    var options = MacOptions() { didSet { saves += 1 } }
    var login = MacLogin.off
    var approval = false
    var failures = false
    var saves = 0
    var registration = [Bool]()
    var assertions = [Bool]()
    var settings = 0
    func registerLogin(_ enabled: Bool) throws {
        registration.append(enabled)
        if failures { throw CocoaError(.fileWriteNoPermission) }
        login = enabled ? (approval ? .pending : .on) : .off
    }
    func manageLogin() { settings += 1 }
    func holdIdleSleep(_ enabled: Bool) { assertions.append(enabled) }
}

@MainActor
enum MacPreferenceChecks {
    private struct Failure: LocalizedError {
        let note: String
        var errorDescription: String? { "Mac preferences fixture failed. " + note }
    }

    private static func check(_ ok: Bool, _ note: String) throws {
        if !ok { throw Failure(note: note) }
    }

    static func run() throws {
        let system = SyntheticMac()
        let policy = MacPreferencePolicy(system)
        let request = ["action": "keepAwake"]
        try check(MacPreferenceAction(request, trusted: true) == .keepAwake, "A valid request failed.")
        try check(MacPreferenceAction(request, trusted: false) == nil, "A subframe made a request.")
        for body in [["action": "run"], ["action": "read", "path": "/tmp"], ["name": "showMenu"]] {
            try check(MacPreferenceAction(body, trusted: true) == nil, "Unknown input was accepted.")
        }
        try check(policy.options.menu && !policy.options.status && !policy.options.awake, "Unsafe defaults.")
        try check(!policy.options.usesActivity && policy.label.isEmpty, "Activity was enabled by default.")
        let start = ContinuousClock.now
        policy.sample(true, at: start)
        try check(system.saves == 0 && system.assertions.isEmpty, "Starting OpenDawn changed macOS.")
        for action in [MacPreferenceAction.hideMenu, .showStatus, .keepAwake, .addLogin, .manageLogin] {
            for (ticket, active) in [(action.rawValue, false), ("anUnrelatedCommand", true), ("", true)] {
                let error = policy.apply(action, ticket: ticket, foreground: active, confirmed: true)
                try check(error == "unavailable", "A missing, stale or hidden gesture was accepted.")
            }
        }
        try check(system.saves == 0 && system.registration.isEmpty && system.settings == 0, "Untrusted change.")
        func run(_ action: MacPreferenceAction, approved: Bool = false) -> String? {
            policy.apply(action, ticket: action.rawValue, foreground: true, confirmed: approved)
        }
        try check(run(.showStatus) == nil && policy.options.usesActivity, "Status did not opt in.")
        policy.sample(true, at: start)
        try check(policy.label == "Working" && system.assertions.isEmpty, "Status alone prevented sleep.")
        policy.sample(false, at: start)
        try check(policy.label == "Ready", "A completed task still looked active.")
        try check(run(.hideMenu) == nil && !policy.options.status && policy.label.isEmpty, "Hidden status.")
        try check(!policy.options.usesActivity && run(.showStatus) == "menu", "Status without a menu.")
        try check(run(.showMenu) == nil && !policy.options.status, "Private status silently resumed.")
        try check(run(.keepAwake) == nil && policy.options.usesActivity, "Opt-in failed.")
        let restored = MacPreferencePolicy(system)
        try check(restored.options.awake && !restored.holding, "Restoring settings asserted power before work.")
        policy.sample(false, at: start)
        try check(system.assertions.isEmpty, "Idle OpenDawn prevented sleep.")
        policy.sample(true, at: start)
        policy.sample(true, at: start + .seconds(10))
        try check(system.assertions == [true] && policy.label.isEmpty, "Duplicate hold or status leak.")
        policy.sample(nil, at: start + .seconds(20))
        try check(!policy.holding && system.assertions == [true, false], "Service loss kept a hold.")
        policy.sample(true, at: start + .seconds(30))
        policy.sample(true, at: start + MacPreferencePolicy.limit)
        policy.sample(true, at: start + MacPreferencePolicy.limit + .seconds(60))
        try check(system.assertions == [true, false, true, false], "The two-hour cap was not enforced.")
        let next = start + .seconds(8000)
        policy.sample(false, at: next)
        policy.sample(true, at: next + .seconds(1))
        try check(policy.holding && run(.allowSleep) == nil && !policy.holding, "Switch left a hold.")
        try check(run(.keepAwake) == nil, "Re-enabling failed.")
        policy.sample(true, at: next + .seconds(2))
        policy.sample(false, at: next + .seconds(3))
        try check(!policy.holding, "Finishing a task kept a hold.")
        policy.sample(true, at: next + .seconds(4))
        policy.stop()
        policy.stop()
        try check(!policy.holding && system.assertions.suffix(2) == [true, false], "Quit left a hold.")
        let saves = system.saves
        try check(run(.addLogin) == "cancelled" && system.registration.isEmpty, "Login enabled silently.")
        for value in [MacLogin.developer, .temporary, .unavailable, .pending] {
            system.login = value
            try check(run(.addLogin, approved: true) == "changed", "Unsupported login was attempted.")
        }
        try check(system.registration.isEmpty, "Unsupported registration reached macOS.")
        system.login = .off
        system.failures = true
        try check(run(.addLogin, approved: true) == "login" && system.login == .off, "Login error hidden.")
        system.failures = false
        system.approval = true
        try check(run(.addLogin, approved: true) == nil && system.login == .pending, "Missing approval.")
        try check(run(.manageLogin) == nil && system.settings == 1, "Login Items didn't open.")
        try check(run(.removeLogin) == "cancelled" && system.login == .pending, "Login removed silently.")
        try check(run(.removeLogin, approved: true) == nil && system.login == .off, "Pending item remains.")
        system.approval = false
        try check(run(.addLogin, approved: true) == nil && system.login == .on, "Registration failed.")
        system.login = .pending
        try check(policy.snapshot["login"] as? String == "pending", "An external login change was missed.")
        try check(run(.removeLogin, approved: true) == nil && system.login == .off, "Removal failed.")
        try check(system.saves == saves, "Login state was saved outside macOS.")
    }
}
