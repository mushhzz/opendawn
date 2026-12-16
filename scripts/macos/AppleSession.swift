import Foundation

enum AppleConsent: Equatable {
    case connected(String)
    case offline, cancelled, denied, failed, unavailable
    var reply: [String: String] {
        switch self {
        case .connected(let id): return ["status": "connected", "connectorId": id]
        case .offline: return ["status": "offline"]
        case .cancelled: return ["status": "cancelled"]
        case .denied: return ["status": "denied"]
        case .failed: return ["status": "failed"]
        case .unavailable: return ["status": "unavailable"]
        }
    }
}

/// Read grants and explicitly enabled, session-only creation permissions are separate.
/// The only method that can request an OS permission is enable(), after native confirmation.
@MainActor
final class AppleSession {
    private let root: String
    private let directory: String
    private let port: UInt16
    private let reader: AppleReading
    private var channel: AppleChannel?
    private var configured = Set<AppleService>()
    private var jobs = [String: (AppleService, Task<Void, Never>)]()
    private var asking = false
    private struct Approval {
        let id: String
        let service: AppleService
        let response: CheckedContinuation<AppleConsent, Never>
        var request: AppleCreationPermission?
        var destination: AppleDestination?
    }
    private var pending: Approval?
    private var grants = [AppleService: AppleCreationGrant]()
    private var spent = Set<String>()
    private var receipts = [AppleService: [String: AppleReceipt]]()
    private var creating: (id: String, service: AppleService, task: Task<Void, Never>)?
    var confirmCreation: (@MainActor (AppleCreation) async -> AppleWriteDecision)?
    var confirmChange: (@MainActor (AppleChange) async -> AppleWriteDecision)?
    private(set) var ready = false

    init(
        root: String, port: UInt16, reader: AppleReading,
        data: String? = ProcessInfo.processInfo.environment["OPENDAWN_DATA_DIR"]
    ) {
        self.root = root
        self.port = port
        self.reader = reader
        let base = URL(fileURLWithPath: root, isDirectory: true)
        let folder = data.flatMap { $0.isEmpty ? nil : $0 } ?? ".data"
        self.directory =
            URL(fileURLWithPath: folder, isDirectory: true, relativeTo: base).standardizedFileURL.path
    }

    func resume() {
        if ready { return refresh() }
        guard channel == nil, let peer = AppleChannel(root: root, data: directory, port: port) else { return }
        channel = peer
        peer.start { [weak self, weak peer] command in
            guard let self, let peer, self.channel === peer else { return }
            guard let command else {
                self.stop()
                return
            }
            self.handle(command, from: peer)
        }
        Task { [weak self, weak peer] in
            try? await Task.sleep(for: .seconds(3))
            guard let self, !self.ready, let peer, self.channel === peer else { return }
            self.stop()
        }
    }

    func stop() {
        let peer = channel
        channel = nil
        ready = false
        peer?.finish()
        pending?.response.resume(returning: .offline)
        pending = nil
        creating?.task.cancel()
        creating = nil
        grants.removeAll()
        receipts.removeAll()
        spent.removeAll()
        for (_, job) in jobs.values { job.cancel() }
        jobs.removeAll()
        for service in configured { reader.release(service) }
        configured.removeAll()
    }

    private func refresh() {
        let allowed = configured.filter { reader.allowed($0) }
        for service in configured.subtracting(allowed) {
            revoke(service)
            reader.release(service)
        }
        channel?.send(AppleReply(type: "status", allowed: Array(allowed)))
    }

    func enable(_ service: AppleService, confirm: () async -> Bool) async -> AppleConsent {
        guard !asking, creating == nil else { return .cancelled }
        asking = true
        defer { asking = false }
        // A restored app can receive a click while the private handshake is still in flight.
        for _ in 0..<20 where channel != nil && !ready {
            do { try await Task.sleep(for: .milliseconds(50)) } catch { return .cancelled }
        }
        guard ready, let peer = channel else { return .offline }
        guard await confirm() else { return .cancelled }
        guard channel === peer, ready else { return .offline }
        if !reader.allowed(service) {
            guard await reader.request(service), reader.allowed(service) else { return .denied }
        }
        guard channel === peer, ready else { return .offline }
        return await register(service, peer: peer)
    }

    private func revoke(_ service: AppleService) {
        grants[service] = nil
        receipts[service] = nil
        if creating?.service == service {
            creating?.task.cancel()
            creating = nil
        }
    }

    func configure(_ request: AppleCreationPermission, confirm: (AppleDestination) async -> Bool) async
        -> AppleConsent
    {
        guard !asking else { return .cancelled }
        guard let peer = channel, ready else { return .offline }
        let service = request.service
        guard configured.contains(service), reader.allowed(service) else { return .denied }
        asking = true
        defer { asking = false }
        var destination: AppleDestination?
        if request.allow {
            guard creating == nil, grants[service] == nil else { return .cancelled }
            guard let current = await reader.destination(service) else { return .unavailable }
            guard channel === peer, configured.contains(service), reader.allowed(service) else { return .offline }
            guard await confirm(current) else { return .cancelled }
            guard current == (await reader.destination(service)) else { return .unavailable }
            destination = current
        } else {
            revoke(service)
        }
        guard channel === peer, ready, configured.contains(service), reader.allowed(service) else {
            return .offline
        }
        return await register(service, peer: peer, request: request, destination: destination)
    }

    private func register(
        _ service: AppleService, peer: AppleChannel, request: AppleCreationPermission? = nil,
        destination: AppleDestination? = nil
    ) async -> AppleConsent {
        let id = UUID().uuidString.lowercased()
        return await withCheckedContinuation { response in
            pending = Approval(
                id: id, service: service, response: response, request: request, destination: destination)
            peer.send(
                AppleReply(
                    type: request == nil ? "enable" : "grant", id: id, service: service,
                    connectorId: request?.connectorId, destination: destination?.label))
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(4))
                if self?.pending?.id == id { self?.stop() }
            }
        }
    }

    private func review(_ item: AppleCreation) async -> AppleWriteResult {
        let deadline = ContinuousClock.now + .seconds(48)
        let service = item.grant.service
        guard !Task.isCancelled, reader.allowed(service),
            await reader.destination(service) == item.grant.destination,
            !Task.isCancelled, grants[service] == item.grant
        else { return .stale }
        guard let confirmCreation else { return .inactive }
        switch await confirmCreation(item) {
        case .cancel: return .cancelled
        case .unavailable: return .inactive
        case .expired: return .expired
        case .confirm: break
        }
        guard ContinuousClock.now < deadline else { return .expired }
        guard !Task.isCancelled, ready, configured.contains(service), reader.allowed(service),
            grants[service] == item.grant
        else { return .stale }
        // The reader checks the default calendar/list again in the exact store that commits it.
        let (result, receipt) = await reader.create(item)
        if result == .saved, !Task.isCancelled, ready, grants[service] == item.grant,
            let receipt, receipt.original.grant == item.grant, receipt.original.fields == item.fields,
            (receipts[service]?.count ?? 0) < 128 {
            // A duplicate key is ambiguous. Invalidate it, rather than replacing its owner.
            if receipts[service]?[receipt.key] != nil {
                receipts[service]?[receipt.key] = nil
            } else {
                receipts[service, default: [:]][receipt.key] = receipt
            }
        }
        return result
    }

    private func review(_ change: AppleChange) async -> AppleWriteResult {
        let receipt = change.receipt
        let grant = receipt.original.grant
        let service = grant.service
        let deadline = ContinuousClock.now + .seconds(48)
        func active() -> Bool {
            !Task.isCancelled && ready && configured.contains(service) && reader.allowed(service)
                && grants[service] == grant && receipts[service]?[receipt.key]?.nonce == receipt.nonce
        }
        guard active(), await reader.unchanged(receipt), active() else { return .stale }
        guard let confirmChange else { return .inactive }
        switch await confirmChange(change) {
        case .cancel: return .cancelled
        case .unavailable: return .inactive
        case .expired: return .expired
        case .confirm: break
        }
        guard ContinuousClock.now < deadline else { return .expired }
        guard active() else { return .stale }
        // Consume the receipt before dispatch, including on an uncertain EventKit result.
        receipts[service]?[receipt.key] = nil
        return await reader.apply(change)
    }

    private func write(_ command: AppleCommand, peer: AppleChannel) {
        guard let id = command.id, UUID(uuidString: id)?.uuidString.lowercased() == id, let key = command.service
        else { return stop() }
        let replyType = command.type == "change" ? "changed" : "created"
        func reject(_ result: AppleWriteResult) {
            peer.send(AppleReply(type: replyType, id: id, code: result.rawValue))
        }
        guard spent.count < 4096, spent.insert(id).inserted else {
            if creating?.id == id {
                creating?.task.cancel()
                creating = nil
            }
            return reject(.invalid)
        }
        guard !asking, creating == nil else { return reject(.busy) }
        guard configured.contains(key), reader.allowed(key), let grant = grants[key], command.grant == grant.token
        else { return reject(.stale) }
        let perform: @MainActor (AppleSession) async -> AppleWriteResult
        if command.type == "change" {
            guard let record = command.key, let receipt = receipts[key]?[record],
                receipt.original.grant == grant else { return reject(.stale) }
            guard let change = AppleChange(command, receipt: receipt) else { return reject(.invalid) }
            perform = { await $0.review(change) }
        } else {
            guard let item = AppleCreation(command, grant: grant) else { return reject(.invalid) }
            perform = { await $0.review(item) }
        }
        let task = Task { [weak self, weak peer] in
            guard let self, let peer else { return }
            let result = await perform(self)
            guard !Task.isCancelled, self.channel === peer, self.creating?.id == id else { return }
            self.creating = nil
            if result == .stale {
                if command.type == "change", let record = command.key { self.receipts[key]?[record] = nil }
                else { self.revoke(key) }
            }
            peer.send(AppleReply(type: replyType, id: id, code: result.rawValue))
            if result == .stale { self.refresh() }
        }
        creating = (id, key, task)
    }

    private func handle(_ command: AppleCommand, from peer: AppleChannel) {
        if !ready {
            if command.type == "hello", let value = command.challenge, peer.respond(value) { return }
            guard command.type == "ready", let proof = command.proof, peer.verified(proof),
                let services = command.services, services.count <= 2
            else { return stop() }
            configured = Set(services)
            ready = true
            refresh()
            return
        }
        switch command.type {
        case "grant":
            guard let approval = pending, approval.id == command.id, let request = approval.request else {
                return stop()
            }
            pending = nil
            let service = request.service
            guard command.connectorId == request.connectorId, configured.contains(service),
                reader.allowed(service)
            else {
                approval.response.resume(returning: .failed)
                refresh()
                return
            }
            if request.allow {
                guard let destination = approval.destination, let token = command.grant,
                    UUID(uuidString: token) != nil
                else {
                    approval.response.resume(returning: .failed)
                    return stop()
                }
                grants[service] = AppleCreationGrant(
                    token: token, service: service, connectorId: request.connectorId, destination: destination)
            } else {
                revoke(service)
            }
            approval.response.resume(returning: .connected(request.connectorId))
        case "create", "change": write(command, peer: peer)
        case "enabled":
            guard let approval = pending, approval.request == nil, approval.id == command.id else {
                return stop()
            }
            pending = nil
            if let id = command.connectorId, UUID(uuidString: id) != nil {
                revoke(approval.service)
                configured.insert(approval.service)
                approval.response.resume(returning: .connected(id))
                refresh()
            } else {
                approval.response.resume(returning: .failed)
            }
        case "disable":
            guard let service = command.service else { return stop() }
            revoke(service)
            configured.remove(service)
            for (id, (key, job)) in jobs where key == service {
                job.cancel()
                jobs[id] = nil
            }
            reader.release(service)
            refresh()
        case "cancel":
            if let id = command.id { jobs.removeValue(forKey: id)?.1.cancel() }
            if let id = command.id, creating?.id == id {
                creating?.task.cancel()
                creating = nil
            }
        case "search", "detail":
            guard let id = command.id, UUID(uuidString: id) != nil, jobs[id] == nil else { return stop() }
            guard let query = AppleRead(command) else {
                return peer.send(AppleReply(type: "error", id: id, code: "failed"))
            }
            guard configured.contains(query.service), reader.allowed(query.service) else {
                refresh()
                return peer.send(AppleReply(type: "error", id: query.id, code: "denied"))
            }
            guard jobs.count < 8 else { return peer.send(AppleReply(type: "error", id: query.id, code: "busy")) }
            let task = Task { [weak self, weak peer, reader] in
                let reply: AppleReply
                do {
                    let page = try await reader.read(query)
                    var rows = page.items
                    if let self, let key = query.key, !page.truncated, rows.count == 1, rows[0].id == key,
                        let receipt = self.receipts[query.service]?[key],
                        receipt.original.grant == self.grants[query.service],
                        rows[0].title == receipt.original.title, !Task.isCancelled {
                        if await reader.unchanged(receipt),
                            self.receipts[query.service]?[key]?.nonce == receipt.nonce {
                            rows[0].receipt = receipt.offer
                        } else if !Task.isCancelled, self.receipts[query.service]?[key]?.nonce == receipt.nonce {
                            self.receipts[query.service]?[key] = nil
                        }
                    }
                    reply = AppleReply(type: "result", id: query.id, items: rows, truncated: page.truncated)
                } catch AppleReadError.missing {
                    reply = AppleReply(type: "error", id: query.id, code: "missing")
                } catch {
                    reply = AppleReply(type: "error", id: query.id, code: "failed")
                }
                guard let self, let peer, !Task.isCancelled, self.channel === peer else { return }
                self.jobs[query.id] = nil
                guard self.configured.contains(query.service), reader.allowed(query.service) else {
                    self.refresh()
                    return peer.send(AppleReply(type: "error", id: query.id, code: "denied"))
                }
                peer.send(reply)
            }
            jobs[query.id] = (query.service, task)
        default: stop()
        }
    }
}
