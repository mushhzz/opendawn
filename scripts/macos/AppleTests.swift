import Foundation

/// Synthetic records only. This target has no EventKit or AppKit dependency.
private final class SyntheticReader: AppleReading {
    var permissions = Set<AppleService>()
    var requests = [AppleService]()
    var reads = [AppleService]()
    var refuse = Set<AppleService>()
    var targets: [AppleService: AppleDestination] = [
        .calendar: AppleDestination(calendarId: "meetings", accountId: "test", account: "Test", name: "Events")!,
        .reminders: AppleDestination(calendarId: "inbox", accountId: "test", account: "Test", name: "Inbox")!,
    ]
    var created = [AppleCreation]()
    var saved = [String: AppleReceipt]()
    var edited = Set<String>()
    var changes = [AppleChange]()
    func destination(_ service: AppleService) async -> AppleDestination? {
        allowed(service) ? targets[service] : nil
    }
    func create(_ item: AppleCreation) async -> (AppleWriteResult, AppleReceipt?) {
        guard !Task.isCancelled, await destination(item.grant.service) == item.grant.destination else {
            return (.stale, nil)
        }
        created.append(item)
        let now = Date()
        let identity = AppleIdentity(
            identifier: UUID().uuidString, external: nil, created: now, modified: now,
            zone: item.zone.identifier, attributes: [])!
        let receipt = AppleReceipt(original: item, identity: identity)
        saved[receipt.key] = receipt
        return (.saved, receipt)
    }
    func unchanged(_ receipt: AppleReceipt) async -> Bool {
        let service = receipt.original.grant.service
        return !Task.isCancelled && allowed(service) && targets[service] == receipt.original.grant.destination
            && saved[receipt.key]?.nonce == receipt.nonce && !edited.contains(receipt.key)
    }
    func apply(_ change: AppleChange) async -> AppleWriteResult {
        guard await unchanged(change.receipt) else { return .stale }
        changes.append(change)
        saved[change.receipt.key] = nil
        return .saved
    }
    private func records(_ query: AppleRead) -> [AppleRecord] {
        saved.values.compactMap { receipt in
            let original = receipt.original
            guard original.grant.service == query.service,
                var result = AppleRecord(
                    identifier: receipt.identity.identifier, title: original.title,
                    list: original.grant.destination.label, notes: original.notes, eventStart: original.start?.date)
            else { return nil }
            if let start = original.start, let end = original.end {
                result.event(
                    start.date, end.date, allDay: start.allDay, calendarZone: original.zone, zone: query.zone,
                    location: original.location)
            } else if let due = original.due {
                result.due = AppleWhen(due.components, in: query.zone)
            }
            result.updated = receipt.identity.modified.appleMilliseconds
            return result
        }
    }
    let eventStart = Date(timeIntervalSinceNow: 3600)
    func allowed(_ service: AppleService) -> Bool { permissions.contains(service) }
    @MainActor func request(_ service: AppleService) async -> Bool {
        requests.append(service)
        if refuse.contains(service) { return false }
        permissions.insert(service)
        return true
    }
    func release(_ service: AppleService) {}
    func read(_ query: AppleRead) async throws -> ApplePage {
        reads.append(query.service)
        switch query.service {
        case .calendar:
            var event = AppleRecord(
                identifier: "meeting", title: "Café review", list: "Synthetic", notes: "The design sketch",
                eventStart: eventStart)!
            event.event(
                eventStart, eventStart.addingTimeInterval(1800), allDay: false, calendarZone: .current,
                zone: query.zone, location: "Boardroom")
            return try query.page([event] + records(query))
        case .reminders:
            var reminder = AppleRecord(
                identifier: "incomplete", title: "Order paper", list: "Synthetic errands", notes: "Three reams")!
            reminder.due = AppleWhen(DateComponents(year: 2031, month: 8, day: 3), in: query.zone)
            return try query.page([reminder] + records(query))
        }
    }
}

@MainActor
enum AppleChecks {
    private static func require(_ condition: Bool, _ description: String) throws {
        if !condition { throw LauncherError("Apple fixture failed. " + description) }
    }

    private static func policy() throws {
        let command = ["action": "connect", "service": "calendar"]
        try require(
            AppleService.request(command, trustedMainFrame: true) == .calendar, "Calendar request not recognized."
        )
        try require(
            AppleService.request(command, trustedMainFrame: false) == nil, "Subframe could request consent.")
        for body in [
            ["action": "read", "service": "reminders"], ["action": "connect", "service": "mail"],
            ["action": "connect", "service": "calendar", "file": "secret"],
        ] {
            try require(AppleService.request(body, trustedMainFrame: true) == nil, "Unexpected bridge method.")
        }
        let zone = TimeZone(identifier: "Australia/Melbourne")!
        let start = AppleWhen(DateComponents(year: 2026, month: 10, day: 4), in: zone)!
        let end = AppleWhen(DateComponents(year: 2026, month: 10, day: 5), in: zone)!
        try require(
            end.ms - start.ms == 23 * 3_600_000 && start.day == "2026-10-04", "Civil day shifted around DST.")
        var query = AppleCommand(
            type: "search", service: .reminders, id: UUID().uuidString, query: "cafe Books",
            timeZone: zone.identifier,
            from: start.ms, until: end.ms, limit: 1)
        let read = AppleRead(query)!
        var first = AppleRecord(
            identifier: "1", title: "Café", list: "Books", notes: String(repeating: "X", count: 25_000))!
        first.due = start
        var second = AppleRecord(identifier: "2", title: "Café two", list: "Books", notes: nil)!
        second.due = end
        let matches = try read.page([second, first])
        try require(
            matches.items.map(\.id) == ["1"] && !matches.truncated && matches.items[0].text.utf8.count <= 1024,
            "Bounds, matching or excerpt limit failed.")
        second.due = AppleWhen(Date(appleMilliseconds: start.ms + 1))
        try require(try read.page([second, first]).truncated, "Result limit lost.")
        query.limit = 51
        try require(AppleRead(query) == nil, "Unbounded page accepted.")
        query.limit = 10
        query.service = .calendar
        query.until = start.ms + 731 * AppleRead.day
        try require(AppleRead(query) == nil, "Unbounded recurrence accepted.")
        query.until = end.ms
        let range = AppleRead(query)!
        var event = AppleRecord(
            identifier: "series", title: "Café", list: "Books", notes: "Event",
            eventStart: Date(appleMilliseconds: start.ms))!
        event.event(
            Date(appleMilliseconds: start.ms), Date(appleMilliseconds: end.ms), allDay: true, calendarZone: zone,
            zone: zone, location: nil)
        let allDay = try range.page([event])
        try require(
            allDay.items.first?.start?.day == "2026-10-04" && allDay.items.first?.end?.day == "2026-10-05",
            "All-day event days changed.")
        let other = AppleRecord(
            identifier: "series", title: nil, list: nil, notes: nil, eventStart: Date(appleMilliseconds: end.ms))!
        try require(other.id != event.id, "Recurring occurrences collapsed.")
        let grant = AppleCreationGrant(
            token: UUID().uuidString, service: .reminders, connectorId: UUID().uuidString,
            destination: AppleDestination(calendarId: "one", accountId: "test", account: nil, name: "Local")!)
        var permission = ["service": "reminders", "connectorId": grant.connectorId, "action": "allowCreation"]
        try require(
            AppleCreationPermission(permission, trustedMainFrame: false) == nil,
            "A subframe could request creation.")
        permission["title"] = "Injected"
        try require(
            AppleCreationPermission(permission, trustedMainFrame: true) == nil, "WebKit accepted record fields.")
        var create = AppleCommand(
            type: "create", service: .reminders, id: UUID().uuidString, grant: grant.token,
            action: [
                "type": "create_reminder", "connectorId": grant.connectorId, "title": "Errand", "timeZone": "UTC",
            ],
            preview: "Apple Reminders: Local\nTitle: Errand\nDue: No due date\nTime zone: UTC")
        try require(AppleCreation(create, grant: grant) != nil, "Valid undated item rejected.")
        var altered = create
        altered.preview?.append(" (changed)")
        try require(AppleCreation(altered, grant: grant) == nil, "Altered preview accepted.")
        altered = create
        altered.grant = UUID().uuidString
        try require(AppleCreation(altered, grant: grant) == nil, "Wrong creation grant accepted.")
        let now = Date()
        let identity = AppleIdentity(
            identifier: "one", external: nil, created: now, modified: now, zone: nil, attributes: [])!
        let receipt = AppleReceipt(original: AppleCreation(create, grant: grant)!, identity: identity)
        let remove = AppleCommand(
            type: "change", service: .reminders, id: UUID().uuidString.lowercased(),
            key: receipt.key, grant: grant.token,
            action: ["operation": "delete", "receipt": receipt.nonce, "connectorId": grant.connectorId],
            preview: "Before\n" + create.preview! + "\n\nAfter\nDelete this reminder from the local list.")
        try require(AppleChange(remove, receipt: receipt)?.removing == true, "Valid removal rejected.")
        var invalid = remove
        invalid.preview?.append("  ")
        try require(AppleChange(invalid, receipt: receipt) == nil, "Changed removal preview accepted.")
        invalid = remove
        invalid.action?["receipt"] = UUID().uuidString
        try require(AppleChange(invalid, receipt: receipt) == nil, "Foreign receipt accepted.")
        invalid = remove
        invalid.action?["attendees"] = "someone@example.org"
        try require(AppleChange(invalid, receipt: receipt) == nil, "Unexpected removal fields accepted.")
        invalid = remove
        invalid.key = "different"
        try require(AppleChange(invalid, receipt: receipt) == nil, "A different item reached removal.")
        invalid = remove
        invalid.grant = UUID().uuidString
        try require(AppleChange(invalid, receipt: receipt) == nil, "Changed grant reached removal.")
        try require(
            AppleIdentity(
                identifier: "one", external: nil, created: now, modified: nil, zone: nil, attributes: []) == nil,
            "Incomplete modification proof accepted.")
        create.action?["recordId"] = "old"
        try require(AppleCreation(create, grant: grant) == nil, "An update payload was accepted.")
        try require(AppleCreationTime("2031-02-29", zone: zone) == nil, "Invalid date allowed.")
        try require(AppleCreationTime("2026-10-04T02:30:00+10:00", zone: zone) == nil, "DST gap allowed.")
        let repeated1 = AppleCreationTime("2026-04-05T02:30:00+11:00", zone: zone)
        let repeated2 = AppleCreationTime("2026-04-05T02:30:00+10:00", zone: zone)
        try require(
            repeated1 != nil && repeated2 != nil && repeated1?.date != repeated2?.date, "Repeated hour changed.")
    }

    static func run(root: String, web: Endpoint) async throws {
        try policy()
        typealias Object = [String: Any]
        let reader = SyntheticReader()
        let policy = URLSessionConfiguration.ephemeral
        policy.timeoutIntervalForResource = 5
        policy.connectionProxyDictionary = ["HTTPEnable": false, "SOCKSEnable": false]
        let client = URLSession(configuration: policy)
        defer { client.invalidateAndCancel() }
        func api(_ route: String, _ body: Object? = nil, _ method: String = "POST", status: Int = 200)
            async throws -> Object
        {
            var request = URLRequest(url: web.url.appendingPathComponent("api/" + route))
            request.httpMethod = method
            request.setValue("1", forHTTPHeaderField: "X-OpenDawn")
            if let body {
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = try JSONSerialization.data(withJSONObject: body)
            }
            let (data, response) = try await client.data(for: request)
            let received = (response as? HTTPURLResponse)?.statusCode ?? 0
            try require(received == status, "Unexpected HTTP " + String(received) + " for " + route)
            if data.isEmpty { return [:] }
            return (try JSONSerialization.jsonObject(with: data) as? Object) ?? [:]
        }
        func first(_ result: Object) throws -> Object {
            guard let first = (result["items"] as? [Object])?.first else {
                throw LauncherError("Missing synthetic search result.")
            }
            return first
        }
        func awaitReady(_ native: AppleSession) async throws {
            for _ in 0..<100 where !native.ready {
                native.resume()
                try await Task.sleep(for: .milliseconds(20))
            }
            try require(native.ready, "Private socket did not authenticate.")
        }
        let directory = root + "/.data"
        let locator = directory + "/.apple-" + String(web.port) + ".json"
        let manager = FileManager.default
        // Alter only the throwaway locator made by this test's isolated server.
        try require(
            ProcessInfo.processInfo.environment["OPENDAWN_DATA_DIR"] == directory && root.contains("/.test."),
            "Refusing to touch an external locator.")
        try manager.createDirectory(atPath: root + "/other", withIntermediateDirectories: false)
        let foreign = AppleSession(root: root + "/other", port: web.port, reader: reader)
        foreign.resume()
        try require(await WorkspaceIdentity.verify(root: root, web: web), "Workspace proof failed before pairing.")
        try require(
            !(await WorkspaceIdentity.verify(root: root + "/other", web: web)),
            "A different checkout reused the same HTTP service.")
        try require(!foreign.ready, "A different checkout attached.")
        foreign.stop()
        let original = try Data(contentsOf: URL(fileURLWithPath: locator))
        let noProof = try await api("health", nil, "GET")
        try require(
            noProof.count == 2 && noProof["ok"] as? Bool == true && noProof["app"] as? String == "opendawn",
            "Public health response changed.")
        let held = locator + ".test"
        try manager.moveItem(atPath: locator, toPath: held)
        let publish = Task { @MainActor in
            try await Task.sleep(for: .milliseconds(90))
            try manager.moveItem(atPath: held, toPath: locator)
        }
        let recovered = await WorkspaceIdentity.verify(root: root, web: web)
        try await publish.value
        try require(recovered, "The launcher did not allow for delayed locator publication.")
        try manager.setAttributes([.posixPermissions: 0o644], ofItemAtPath: locator)
        try require(
            AppleChannel(root: root, data: directory, port: web.port) == nil, "Readable locator accepted.")
        try require(
            !(await WorkspaceIdentity.verify(root: root, web: web)), "A readable locator authenticated HTTP.")
        try manager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: locator)
        var changed = try JSONSerialization.jsonObject(with: original) as! Object
        changed["pid"] = Int32.max
        try JSONSerialization.data(withJSONObject: changed).write(to: URL(fileURLWithPath: locator))
        try require(
            AppleChannel(root: root, data: directory, port: web.port) == nil, "Wrong socket peer accepted.")
        try require(
            !(await WorkspaceIdentity.verify(root: root, web: web)), "The proof was not bound to the server PID.")
        var stale = try JSONSerialization.jsonObject(with: original) as! Object
        stale["secret"] = Data(repeating: 0, count: 32).base64EncodedString()
        try JSONSerialization.data(withJSONObject: stale).write(to: URL(fileURLWithPath: locator))
        try require(
            !(await WorkspaceIdentity.verify(root: root, web: web)), "A stale server key validated HTTP health.")
        try original.write(to: URL(fileURLWithPath: locator))
        let native = AppleSession(root: root, port: web.port, reader: reader, data: nil)
        defer { native.stop() }
        try await awaitReady(native)
        try require(await WorkspaceIdentity.verify(root: root, web: web), "A paired socket prevented HTTP proof.")
        try require(native.ready, "The HTTP proof interrupted Apple pairing.")
        print("Workspace proof, delayed startup, wrong checkout, private locator, PID and key checks passed.")
        _ = try await api("connectors/apple", ["action": "connect", "service": "calendar"], status: 404)
        let initial = try await api("state", nil, "GET")
        let encoded = String(
            decoding: try JSONSerialization.data(withJSONObject: initial, options: .withoutEscapingSlashes),
            as: UTF8.self)
        try require(
            !encoded.contains(changed["secret"] as! String) && !encoded.contains(changed["socket"] as! String),
            "A bootstrap credential reached HTTP.")
        try require(reader.requests.isEmpty && reader.reads.isEmpty, "Access attempted at startup.")
        try require(
            await native.enable(.calendar, confirm: { false }) == .cancelled && reader.requests.isEmpty,
            "A cancelled sheet requested access.")
        guard case .connected(let calendar) = await native.enable(.calendar, confirm: { true }) else {
            throw LauncherError("Calendar fixture failed to connect.")
        }
        try require(reader.requests == [.calendar] && reader.reads.isEmpty, "Calendar enabled another service.")
        let meeting = try first(await api("sources", ["connectorId": calendar, "query": "cafe boardroom"]))
        try require(
            meeting["kind"] as? String == "event" && meeting["body"] == nil,
            "Search leaked body or used wrong type.")
        let detail = try await api("sources/detail", ["id": meeting["id"]!])
        try require(detail["body"] as? String == "The design sketch", "Event detail failed.")
        reader.refuse.insert(.reminders)
        try require(await native.enable(.reminders, confirm: { true }) == .denied, "OS refusal ignored.")
        let empty = try await api("sources", ["kind": "reminder"])
        try require(
            (empty["items"] as? [Object])?.isEmpty == true && reader.reads == [.calendar, .calendar],
            "Denied reminder access read records.")
        reader.refuse.remove(.reminders)
        guard case .connected(let reminders) = await native.enable(.reminders, confirm: { true }) else {
            throw LauncherError("Reminder fixture failed to connect.")
        }
        let reminder = try first(await api("sources", ["kind": "reminder", "query": "paper"]))
        try require(
            reminder["due"] as? String == "2031-08-03" && reminder["list"] as? String == "Synthetic errands",
            "Reminder date or list omitted.")
        let zone = "Australia/Melbourne"
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(identifier: zone)!
        let start = Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970 / 60) * 60 + 3600)
        let calendarItem: Object = [
            "type": "create_event", "connectorId": calendar, "title": "Fixture calendar event",
            "timeZone": zone, "start": formatter.string(from: start),
            "end": formatter.string(from: start.addingTimeInterval(3600)),
            "location": "Room A", "description": "Books\nand stationery.",
        ]
        let reminderItem: Object = [
            "type": "create_reminder", "connectorId": reminders, "title": "Fixture reminder",
            "timeZone": zone, "due": "2031-08-03", "notes": "Pick up paper.",
        ]
        func propose(_ action: Object, _ status: Int = 200) async throws -> Object {
            try await api("approvals", ["channel": "everything", "action": action], status: status)
        }
        func decide(_ approval: Object, _ choice: String = "approve", _ status: Int = 200) async throws -> String?
        {
            let route = "approvals/" + (approval["id"] as! String) + "/decide"
            let result = try await api(
                route, ["decision": choice, "updatedAt": approval["updatedAt"]!], status: status)
            return result["state"] as? String
        }
        func configure(_ service: AppleService, _ allow: Bool = true, _ accept: Bool = true) async -> AppleConsent
        {
            let body = [
                "action": allow ? "allowCreation" : "disableCreation", "service": service.rawValue,
                "connectorId": service == .calendar ? calendar : reminders,
            ]
            let request = AppleCreationPermission(body, trustedMainFrame: true)!
            return await native.configure(request) { target in
                allow && accept && target == reader.targets[service]
            }
        }
        _ = try await propose(calendarItem, 400)
        _ = try await propose(reminderItem, 400)
        try require(await configure(.calendar, true, false) == .cancelled, "Cancelled opt-in was accepted.")
        _ = try await propose(calendarItem, 400)
        try require(await configure(.calendar) == .connected(calendar), "Calendar opt-in failed.")
        _ = try await propose(reminderItem, 400)
        var withGuests = calendarItem
        withGuests["attendees"] = ["guest@example.org"]
        _ = try await propose(withGuests, 400)
        var recurring = calendarItem
        recurring["recurrence"] = "daily"
        _ = try await propose(recurring, 400)
        var acceptedPreviews = [String]()
        native.confirmCreation = { item in
            acceptedPreviews.append(item.preview)
            return .confirm
        }
        let firstReview = try await propose(calendarItem)
        var updatedItem = calendarItem
        updatedItem["title"] = "Updated fixture"
        let amended = try await api(
            "approvals/" + (firstReview["id"] as! String),
            ["updatedAt": firstReview["updatedAt"]!, "action": updatedItem], "PUT")
        _ = try await decide(firstReview, "approve", 409)
        try require(
            reader.created.isEmpty && acceptedPreviews.isEmpty, "Stale review reached native confirmation.")
        try require(try await decide(amended) == "approved", "Calendar save failed.")
        _ = try await decide(amended, "approve", 409)
        try require(
            reader.created.count == 1 && acceptedPreviews == [amended["preview"] as! String]
                && reader.created[0].title == "Updated fixture" && reader.created[0].location == "Room A",
            "A saved calendar item differed from the review or ran twice.")
        try require(await configure(.reminders) == .connected(reminders), "Reminder opt-in failed.")
        let reminderReview = try await propose(reminderItem)
        try require(try await decide(reminderReview) == "approved", "Reminder save failed.")
        try require(
            reader.created.count == 2 && reader.created[1].due?.components.hour == nil
                && reader.created[1].due?.components.day == 3 && reader.created[1].notes == "Pick up paper."
                && reader.created[1].preview == reminderReview["preview"] as? String,
            "All-day reminder date or notes changed.")
        // Eligibility appears only in a fresh detail for an unchanged, same-session creation.
        try require(detail["appleChange"] == nil, "An existing user record had a receipt.")
        func managed(_ id: String, _ term: String) async throws -> Object {
            let summary = try first(await api("sources", ["connectorId": id, "query": term]))
            try require(summary["appleChange"] == nil, "Search exposed an editing receipt.")
            let item = try await api("sources/detail", ["id": summary["id"]!])
            guard let options = item["appleChange"] as? Object, let revision = options["revision"] as? String,
                revision.count == 43, options["nonce"] == nil, options["timeZone"] as? String == zone
            else { throw LauncherError("Eligible detail had no valid revision.") }
            return ["sourceId": item["id"]!, "revision": revision]
        }
        var moving = try await managed(calendar, "updated fixture")
        moving["operation"] = "reschedule"
        moving["next"] = "2031-08-04T12:15"
        var removing = try await managed(reminders, "fixture reminder")
        removing["operation"] = "delete"
        var invalid = removing
        invalid["sourceId"] = reminder["id"]!
        _ = try await api("sources/apple/review", invalid, status: 400)
        invalid = moving
        invalid["next"] = "2026-10-04T02:30"
        _ = try await api("sources/apple/review", invalid, status: 400)
        invalid = removing
        invalid["next"] = "2031-08-04"
        _ = try await api("sources/apple/review", invalid, status: 400)
        var nativeChanges = [AppleChange]()
        native.confirmChange = { item in
            nativeChanges.append(item)
            return .cancel
        }
        let declined = try await api("sources/apple/review", moving)
        try require(nativeChanges.isEmpty && reader.changes.isEmpty, "Preparing a review opened a native save.")
        _ = try await api("sources/apple/confirm", ["id": declined["id"]!], status: 400)
        try require(nativeChanges.count == 1 && reader.changes.isEmpty, "Cancelled native change was saved.")
        let abandoned = try await api("sources/apple/review", removing)
        _ = try await api("sources/apple/cancel", ["id": abandoned["id"]!], status: 204)
        _ = try await api("sources/apple/confirm", ["id": abandoned["id"]!], status: 400)
        native.confirmChange = { item in
            nativeChanges.append(item)
            return .confirm
        }
        let move = try await api("sources/apple/review", moving)
        let exact = "Before\n" + (move["before"] as! String) + "\n\nAfter\n" + (move["after"] as! String)
        _ = try await api("sources/apple/confirm", ["id": move["id"]!])
        _ = try await api("sources/apple/confirm", ["id": move["id"]!], status: 400)
        try require(
            nativeChanges.count == 2 && reader.changes.count == 1 && !reader.changes[0].removing
                && reader.changes[0].preview == exact && exact.contains("Title: Updated fixture")
                && exact.contains("Start: 2031-08-04T12:15:00+10:00")
                && exact.contains("End: 2031-08-04T13:15:00+10:00"),
            "Rescheduling changed the duration or differed from the reviewed change.")
        let deletion = try await api("sources/apple/review", removing)
        _ = try await api("sources/apple/confirm", ["id": deletion["id"]!])
        _ = try await api("sources/apple/confirm", ["id": deletion["id"]!], status: 400)
        try require(
            reader.changes.count == 2 && nativeChanges.count == 3 && reader.changes[1].removing
                && reader.changes[1].receipt.original.title == "Fixture reminder",
            "Deletion was repeated or selected a different record.")

        let noReview = try await propose(reminderItem)
        try require(
            try await decide(noReview, "decline") == "declined" && acceptedPreviews.count == 2,
            "A chat decline reached the native app.")
        var race = reminderItem
        race["title"] = "Concurrent item"
        try require(try await decide(propose(race)) == "approved", "Race fixture did not save.")
        var request = try await managed(reminders, "concurrent item")
        request["operation"] = "reschedule"
        request["next"] = "2031-08-06"
        native.confirmChange = { change in
            reader.edited.insert(change.receipt.key)
            return .confirm
        }
        let modified = try await api("sources/apple/review", request)
        _ = try await api("sources/apple/confirm", ["id": modified["id"]!], status: 400)
        _ = try await api("sources/apple/review", request, status: 400)
        try require(reader.changes.count == 2, "A record edited while the sheet was visible was overwritten.")
        let staleGrant = try await propose(reminderItem)
        try require(await configure(.reminders, false) == .connected(reminders), "Disabling creation failed.")
        _ = try await propose(reminderItem, 400)
        try require(await configure(.reminders) == .connected(reminders), "Restoring creation failed.")
        try require(
            try await decide(staleGrant) == "failed" && acceptedPreviews.count == 3,
            "A disabled grant survived re-enabling creation.")
        native.confirmCreation = { _ in .cancel }
        try require(try await decide(propose(reminderItem)) == "declined", "Native cancellation was ignored.")
        native.confirmCreation = { _ in .unavailable }
        try require(try await decide(propose(calendarItem)) == "failed", "An invisible confirmation succeeded.")
        native.confirmCreation = { _ in
            reader.targets[.calendar] = AppleDestination(
                calendarId: "different", accountId: "test", account: "Test", name: "Events")
            return .confirm
        }
        try require(try await decide(propose(calendarItem)) == "failed", "A changed calendar accepted a save.")
        _ = try await propose(calendarItem, 400)
        let beforeRestart = try await propose(reminderItem)
        try require(
            reader.created.count == 3 && reader.requests.count == 3, "Unexpected side effect or OS prompt.")
        _ = try await api("connectors/" + calendar, nil, "DELETE", status: 204)
        _ = try await api("sources/detail", ["id": meeting["id"]!], status: 400)
        native.stop()
        try await Task.sleep(for: .milliseconds(50))
        let unavailable = try await api("sources", ["kind": "reminder"])
        try require((unavailable["errors"] as? [Object])?.count == 1, "Detached server still had Apple access.")
        let requestCount = reader.requests.count
        let attached = AppleSession(root: root, port: web.port, reader: reader)
        defer { attached.stop() }
        try await awaitReady(attached)
        _ = try await propose(reminderItem, 400)
        try require(
            try await decide(beforeRestart) == "failed" && reader.created.count == 3,
            "A grant survived reattachment.")
        let again = try await api("sources/detail", ["id": reminder["id"]!])
        try require(
            again["body"] as? String == "Three reams" && reader.requests.count == requestCount,
            "A reattached server lost the grant or requested permission.")
        reader.permissions.remove(.reminders)
        attached.resume()
        try await Task.sleep(for: .milliseconds(60))
        let denied = try await api("sources", ["kind": "reminder"])
        try require(
            (denied["errors"] as? [Object])?.count == 1 && reader.requests.count == requestCount,
            "Revocation failed or triggered an OS request.")
        _ = try await api("connectors/" + reminders, nil, "DELETE", status: 204)
        let state = try await api("state", nil, "GET")
        try require(
            (state["connectors"] as? [Object])?.allSatisfy({ ($0["kind"] as? String) != "apple" }) == true,
            "Disconnected source remained in list.")
        print(
            "Apple read, opt-in, synthetic creation, rescheduling, deletion, stale item and replay checks passed.")
    }
}
