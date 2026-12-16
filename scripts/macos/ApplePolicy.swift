import Foundation

enum AppleService: String, Codable, CaseIterable, Sendable {
    case calendar, reminders
    var label: String { self == .calendar ? "Calendar" : "Reminders" }

    /// A page can request the confirmation sheet. It cannot ask for records, grant access or select a path.
    static func request(_ body: Any, trustedMainFrame: Bool) -> Self? {
        guard trustedMainFrame, let args = body as? [String: String], args.count == 2,
            args["action"] == "connect", let value = args["service"]
        else { return nil }
        return Self(rawValue: value)
    }
}

struct AppleCommand: Decodable {
    let type: String
    var challenge: String?
    var proof: String?
    var services: [AppleService]?
    var service: AppleService?
    var id: String?
    var connectorId: String?
    var query: String?
    var timeZone: String?
    var from: Int64?
    var until: Int64?
    var limit: Int?
    var key: String?
    var grant: String?
    var action: [String: String]?
    var preview: String?
}

extension Date {
    var appleMilliseconds: Int64 { Int64((timeIntervalSince1970 * 1000).rounded()) }
    init(appleMilliseconds: Int64) { self.init(timeIntervalSince1970: Double(appleMilliseconds) / 1000) }
}

/// Day-only values remain civil dates across time zones. The underlying instant is only for range checks.
struct AppleWhen: Encodable, Sendable {
    let ms: Int64
    let day: String?
    func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        if let day { try value.encode(day) } else { try value.encode(ms) }
    }

    init(_ instant: Date) {
        ms = instant.appleMilliseconds
        day = nil
    }
    init?(_ parts: DateComponents, in zone: TimeZone) {
        guard let year = parts.year, let month = parts.month, let date = parts.day,
            (1...9999).contains(year), (1...12).contains(month), (1...31).contains(date)
        else { return nil }
        let allDay = parts.hour == nil && parts.minute == nil && parts.second == nil
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = allDay ? zone : (parts.timeZone ?? zone)
        var clean = DateComponents(year: year, month: month, day: date)
        clean.hour = parts.hour
        clean.minute = parts.minute
        clean.second = parts.second
        guard let instant = calendar.date(from: clean) else { return nil }
        day = allDay ? String(format: "%04d-%02d-%02d", year, month, date) : nil
        ms = instant.appleMilliseconds
    }

    static func event(_ date: Date, allDay: Bool, calendarZone: TimeZone, zone: TimeZone) -> Self? {
        if !allDay { return Self(date) }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = calendarZone
        return Self(calendar.dateComponents([.year, .month, .day], from: date), in: zone)
    }
}

private func bounded(_ text: String?, _ limit: Int) -> String {
    let value = text ?? ""
    if value.utf8.count <= limit { return value }
    return String(decoding: value.utf8.prefix(limit - 6), as: UTF8.self) + "…"
}

struct AppleRecord: Encodable, Sendable {
    let id: String
    let title: String
    let list: String
    var text: String
    var location: String?
    var start: AppleWhen?
    var end: AppleWhen?
    var due: AppleWhen?
    var updated: Int64?
    var receipt: AppleChangeOffer?

    init?(identifier: String, title: String?, list: String?, notes: String?, eventStart: Date? = nil) {
        guard !identifier.isEmpty, identifier.utf8.count <= 1024, !identifier.utf8.contains(0) else { return nil }
        id = (eventStart.map { String($0.appleMilliseconds) + ":" } ?? "") + identifier
        self.title = bounded(title, 768)
        self.list = bounded(list, 512)
        self.text = bounded(notes, 16_384)
    }

    mutating func event(
        _ begin: Date, _ finish: Date, allDay: Bool, calendarZone: TimeZone, zone: TimeZone, location: String?
    ) {
        start = AppleWhen.event(begin, allDay: allDay, calendarZone: calendarZone, zone: zone)
        end = AppleWhen.event(finish, allDay: allDay, calendarZone: calendarZone, zone: zone)
        self.location = bounded(location, 768)
    }
}

struct ApplePage: Sendable {
    let items: [AppleRecord]
    let truncated: Bool
}

enum AppleReadError: Error { case missing, denied, failed }

struct AppleRead: Sendable {
    static let scanLimit = 1000
    static let day: Int64 = 86_400_000
    let id: String
    let service: AppleService
    let zone: TimeZone
    let from: Int64?
    let until: Int64?
    let limit: Int
    let key: String?
    let words: [String]
    let now: Int64

    static func normalized(_ text: String) -> String {
        text.folding(
            options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_US_POSIX"))
    }

    init?(_ request: AppleCommand, now: Date = Date()) {
        guard let id = request.id, UUID(uuidString: id) != nil, let service = request.service,
            let name = request.timeZone, name.utf8.count <= 128, let zone = TimeZone(identifier: name)
        else { return nil }
        self.id = id
        self.service = service
        self.zone = zone
        self.now = now.appleMilliseconds
        let valid: ClosedRange<Int64> = -62_135_596_800_000...253_402_300_799_999
        if request.type == "detail" {
            guard let key = request.key, !key.isEmpty, key.utf8.count <= 2048, !key.utf8.contains(0) else {
                return nil
            }
            self.key = key
            limit = 1
            words = []
            if service == .calendar {
                guard let selector = key.firstIndex(of: ":"), let ms = Int64(key[..<selector]), valid.contains(ms)
                else { return nil }
                // A recurring event identifier can represent several distinct occurrences.
                from = ms - 1000
                until = ms + 1000
            } else {
                from = nil
                until = nil
            }
        } else {
            guard request.type == "search", let limit = request.limit, (1...50).contains(limit),
                let query = request.query, query.utf8.count <= 2048, request.key == nil
            else { return nil }
            self.limit = limit
            self.key = nil
            words = Self.normalized(query).split(whereSeparator: { $0.isWhitespace }).map(String.init)
            from = request.from
            until = request.until
            if let from, !valid.contains(from) { return nil }
            if let until, !valid.contains(until) { return nil }
            if let from, let until {
                guard until > from, service != .calendar || until - from <= 730 * Self.day else { return nil }
            } else if service == .calendar {
                return nil
            }
        }
    }

    func page(_ candidates: [AppleRecord], clipped: Bool = false) throws -> ApplePage {
        var matches = [AppleRecord]()
        for var item in candidates.prefix(Self.scanLimit) {
            if service == .calendar {
                guard let start = item.start?.ms, let end = item.end?.ms, end >= start else { continue }
            }
            if let key {
                if key == item.id { return ApplePage(items: [item], truncated: false) }
                continue
            }
            if let start = (item.start ?? item.due)?.ms {
                let end = item.end?.ms ?? start
                if let from, end > start ? end <= from : start < from { continue }
                if let until, start >= until { continue }
            } else if from != nil || until != nil {
                continue
            }
            if !words.isEmpty {
                let text = Self.normalized(
                    [item.title, item.text, item.location ?? "", item.list].joined(separator: " "))
                if !words.allSatisfy({ text.contains($0) }) { continue }
            }
            item.text = bounded(item.text, 1024)
            matches.append(item)
        }
        if key != nil { throw AppleReadError.missing }
        matches.sort { a, b in
            if let first = a.start?.ms, let second = b.start?.ms {
                if (first >= now) != (second >= now) { return first >= now }
                return first >= now ? first < second : first > second
            }
            if (a.due != nil) != (b.due != nil) { return a.due != nil }
            if let first = a.due?.ms, let second = b.due?.ms { return first < second }
            return (a.updated ?? 0) > (b.updated ?? 0)
        }
        return ApplePage(
            items: Array(matches.prefix(limit)),
            truncated: clipped || candidates.count > Self.scanLimit || matches.count > limit)
    }
}

/// The fixture executable implements this protocol without linking EventKit or touching a real account.
protocol AppleReading: AnyObject {
    func allowed(_ service: AppleService) -> Bool
    @MainActor func request(_ service: AppleService) async -> Bool
    func read(_ query: AppleRead) async throws -> ApplePage
    func release(_ service: AppleService)
    func destination(_ service: AppleService) async -> AppleDestination?
    func create(_ item: AppleCreation) async -> (AppleWriteResult, AppleReceipt?)
    func unchanged(_ receipt: AppleReceipt) async -> Bool
    func apply(_ change: AppleChange) async -> AppleWriteResult
}

/// This command configures an existing connection. It cannot carry an event or reminder.
struct AppleCreationPermission {
    let service: AppleService
    let connectorId: String
    let allow: Bool
    init?(_ body: Any, trustedMainFrame: Bool) {
        guard trustedMainFrame, let args = body as? [String: String], args.count == 3,
            let action = args["action"], ["allowCreation", "disableCreation"].contains(action),
            let raw = args["service"], let service = AppleService(rawValue: raw),
            let connector = args["connectorId"], UUID(uuidString: connector) != nil
        else { return nil }
        self.service = service
        connectorId = connector
        allow = action == "allowCreation"
    }
}

private func safeAppleText(_ value: String, multiline: Bool = false) -> Bool {
    !value.isEmpty
        && value.unicodeScalars.allSatisfy { scalar in
            if multiline && (scalar == "\n" || scalar == "\t") { return true }
            return scalar.properties.generalCategory != .control && !scalar.properties.isBidiControl
                && (multiline || (scalar.value != 0x2028 && scalar.value != 0x2029))
        }
}

/// The EventKit identifiers remain in the native process. Only the human-facing label crosses IPC.
struct AppleDestination: Equatable, Sendable {
    private let calendarId: String
    private let accountId: String
    let label: String
    init?(calendarId: String, accountId: String, account: String?, name: String) {
        let parts = [account, name].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.filter {
            !$0.isEmpty
        }
        let label = parts.joined(separator: " · ")
        guard !calendarId.isEmpty, !accountId.isEmpty,
            !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            label.utf16.count <= 520, safeAppleText(label)
        else { return nil }
        self.calendarId = calendarId
        self.accountId = accountId
        self.label = label
    }
}

struct AppleCreationGrant: Equatable, Sendable {
    let token: String
    let service: AppleService
    let connectorId: String
    let destination: AppleDestination
}

enum AppleWriteResult: String, Sendable {
    case saved, cancelled, expired, inactive, invalid, stale, busy, failed
}
enum AppleWriteDecision: Sendable {
    case confirm, cancel, unavailable, expired
}

/// Validate ISO timestamps against the named zone including the selected DST offset.
/// A civil date remains a date for reminders and uses local midnight for floating all-day events.
struct AppleCreationTime: Sendable {
    let date: Date
    let allDay: Bool
    let components: DateComponents

    init?(_ text: String, zone: TimeZone) {
        let day = text.utf8.count == 10
        guard day || text.utf8.count == 25 else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = day ? .current : zone
        if day {
            let numbers = text.split(separator: "-").compactMap { Int($0) }
            guard numbers.count == 3, numbers[0] > 0, numbers[0] <= 9999 else { return nil }
            var civil = DateComponents(year: numbers[0], month: numbers[1], day: numbers[2])
            civil.calendar = Calendar(identifier: .gregorian)
            guard let instant = calendar.date(from: civil) else { return nil }
            let parts = calendar.dateComponents([.year, .month, .day], from: instant)
            guard String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!) == text else {
                return nil
            }
            date = instant
            components = civil
        } else {
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime]
            formatter.timeZone = zone
            guard let instant = formatter.date(from: text),
                formatter.string(from: instant).replacingOccurrences(of: "Z", with: "+00:00") == text
            else { return nil }
            date = instant
            var parts = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: instant)
            parts.calendar = calendar
            parts.timeZone = zone
            // DateComponents cannot express the second fold of a repeated hour. Pin that exact offset.
            if calendar.date(from: parts) != instant {
                parts.timeZone = TimeZone(secondsFromGMT: zone.secondsFromGMT(for: instant))
            }
            guard calendar.date(from: parts) == instant else { return nil }
            components = parts
        }
        allDay = day
    }
}

/// Closed set of fields: no existing record IDs, invitation, recurrence, alarm, URL or arbitrary operation.
struct AppleCreation: Sendable {
    let grant: AppleCreationGrant
    let title: String
    let zone: TimeZone
    let notes: String?
    let location: String?
    let start: AppleCreationTime?
    let end: AppleCreationTime?
    let due: AppleCreationTime?
    let preview: String
    let fields: [String: String]

    init?(_ command: AppleCommand, grant: AppleCreationGrant) {
        guard command.type == "create", command.service == grant.service, command.grant == grant.token,
            let action = command.action, action["connectorId"] == grant.connectorId,
            let title = action["title"], safeAppleText(title), title.utf16.count <= 500,
            let name = action["timeZone"], name.utf8.count <= 100, let zone = TimeZone(identifier: name),
            let preview = command.preview
        else { return nil }
        self.grant = grant
        self.title = title
        self.zone = zone
        var allowed: Set<String> = ["type", "connectorId", "title", "timeZone"]
        var lines = [String]()
        switch grant.service {
        case .calendar:
            allowed.formUnion(["start", "end", "location", "description"])
            guard action["type"] == "create_event", let from = action["start"], let until = action["end"],
                let start = AppleCreationTime(from, zone: zone), let end = AppleCreationTime(until, zone: zone),
                start.allDay == end.allDay, start.date < end.date
            else { return nil }
            self.start = start
            self.end = end
            due = nil
            location = action["location"]
            notes = action["description"]
            lines = [
                "Apple Calendar: " + grant.destination.label, "Title: " + title, "Start: " + from,
                (end.allDay ? "End (exclusive): " : "End: ") + until, "Time zone: " + name,
            ]
            if let location {
                guard location.utf16.count <= 500, safeAppleText(location) else { return nil }
                lines.append("Location: " + location)
            }
            lines.append("No invitations")
        case .reminders:
            allowed.formUnion(["due", "notes"])
            guard action["type"] == "create_reminder" else { return nil }
            start = nil
            end = nil
            location = nil
            notes = action["notes"]
            if let text = action["due"] {
                guard let value = AppleCreationTime(text, zone: zone) else { return nil }
                due = value
            } else {
                due = nil
            }
            lines = [
                "Apple Reminders: " + grant.destination.label, "Title: " + title,
                "Due: " + (action["due"] ?? "No due date"), "Time zone: " + name,
            ]
        }
        guard Set(action.keys).isSubset(of: allowed) else { return nil }
        if let notes {
            guard notes.utf8.count <= 4096, safeAppleText(notes, multiline: true) else { return nil }
            lines += ["", "Notes:", notes]
        }
        guard lines.joined(separator: "\n").utf8.elementsEqual(preview.utf8) else { return nil }
        self.preview = preview
        fields = action
    }
}

/// Retained only by the native session, after successfully saving one new local object.
/// A changed creation date or last-modified date invalidates the original identity.
struct AppleIdentity: Equatable, Sendable {
    let identifier: String
    let external: String?
    let created: Date
    let modified: Date
    let zone: String?
    let attributes: [String]

    init?(
        identifier: String, external: String?, created: Date?, modified: Date?, zone: String?,
        attributes: [String]
    ) {
        guard !identifier.isEmpty, identifier.utf8.count <= 1024, !identifier.utf8.contains(0),
            let created, let modified, modified >= created
        else { return nil }
        self.identifier = identifier
        self.external = external
        self.created = created
        self.modified = modified
        self.zone = zone
        self.attributes = attributes
    }
}

/// The server receives a nonce only for a fresh detail read. It never receives the native proof.
struct AppleChangeOffer: Encodable, Sendable {
    let nonce: String
    let timeZone: String
    let start: String?
    let end: String?
    let due: String?
}

struct AppleReceipt: Sendable {
    let original: AppleCreation
    let identity: AppleIdentity
    let nonce = UUID().uuidString.lowercased()
    var key: String {
        (original.start.map { String($0.date.appleMilliseconds) + ":" } ?? "") + identity.identifier
    }
    var offer: AppleChangeOffer {
        AppleChangeOffer(
            nonce: nonce, timeZone: original.fields["timeZone"]!, start: original.fields["start"],
            end: original.fields["end"], due: original.fields["due"])
    }
}

/// Only a date change preserving event duration, or deletion of the one receipted object.
/// Validate the server-supplied preview independently before showing a native sheet.
struct AppleChange: Sendable {
    let receipt: AppleReceipt
    let removing: Bool
    let start: AppleCreationTime?
    let end: AppleCreationTime?
    let due: AppleCreationTime?
    let preview: String

    init?(_ command: AppleCommand, receipt: AppleReceipt) {
        let original = receipt.original
        let grant = original.grant
        let event = grant.service == .calendar
        guard command.type == "change", command.service == grant.service, command.key == receipt.key,
            command.grant == grant.token, let fields = command.action, let preview = command.preview,
            fields["connectorId"] == grant.connectorId, fields["receipt"] == receipt.nonce,
            let operation = fields["operation"], ["delete", "reschedule"].contains(operation),
            let zoneName = original.fields["timeZone"]
        else { return nil }
        func timing(_ values: [String: String]) -> String {
            var lines = [String]()
            if let start = values["start"], let end = values["end"] {
                lines = ["Start: " + start, (end.count == 10 ? "End (exclusive): " : "End: ") + end]
            } else {
                lines = ["Due: " + (values["due"] ?? "No due date")]
            }
            lines.append("Time zone: " + zoneName)
            return lines.joined(separator: "\n")
        }
        let before = [
            (event ? "Apple Calendar: " : "Apple Reminders: ") + grant.destination.label,
            "Title: " + original.title, timing(original.fields),
        ].joined(separator: "\n")
        self.receipt = receipt
        removing = operation == "delete"
        let after: String
        var allowed: Set<String> = ["operation", "receipt", "connectorId"]
        if removing {
            start = nil
            end = nil
            due = nil
            after = event ? "Delete this event from the local calendar." : "Delete this reminder from the local list."
        } else {
            if event {
                allowed.formUnion(["start", "end"])
                guard let a = original.start, let b = original.end, let from = fields["start"],
                    let until = fields["end"], let c = AppleCreationTime(from, zone: original.zone),
                    let d = AppleCreationTime(until, zone: original.zone),
                    c.allDay == a.allDay, d.allDay == a.allDay, c.date != a.date, c.date < d.date
                else { return nil }
                if a.allDay {
                    var calendar = Calendar(identifier: .gregorian)
                    calendar.timeZone = .current
                    let old = calendar.dateComponents([.day], from: a.date, to: b.date).day
                    let new = calendar.dateComponents([.day], from: c.date, to: d.date).day
                    guard let old, old > 0, old == new else { return nil }
                } else {
                    guard b.date.timeIntervalSince(a.date) == d.date.timeIntervalSince(c.date) else { return nil }
                }
                start = c
                end = d
                due = nil
            } else {
                allowed.insert("due")
                guard let text = fields["due"], let value = AppleCreationTime(text, zone: original.zone),
                    value.allDay == (original.due?.allDay ?? true), value.date != original.due?.date
                else { return nil }
                start = nil
                end = nil
                due = value
            }
            after = timing(fields) + "\nAll other details stay the same."
        }
        let exact = "Before\n" + before + "\n\nAfter\n" + after
        guard Set(fields.keys) == allowed, exact.utf8.elementsEqual(preview.utf8) else { return nil }
        self.preview = preview
    }
}
