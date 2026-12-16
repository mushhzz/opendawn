import EventKit
import Foundation

extension AppleService {
    fileprivate var entity: EKEntityType { self == .calendar ? .event : .reminder }
}

/// No event store is created at launch. Only an explicitly approved service can enter the read queue.
final class EventKitReader: AppleReading, @unchecked Sendable {
    private let queue = DispatchQueue(label: "local.opendawn.eventkit", qos: .userInitiated)
    private var stores = [AppleService: EKEventStore]()
    private struct Fetch {
        let store: EKEventStore
        let token: Any
        let continuation: CheckedContinuation<ApplePage, Error>
    }
    private var pending = [String: Fetch]()

    func allowed(_ service: AppleService) -> Bool {
        let status = EKEventStore.authorizationStatus(for: service.entity)
        if #available(macOS 14, *) { return status == .fullAccess }
        return status == .authorized
    }

    @MainActor func request(_ service: AppleService) async -> Bool {
        if allowed(service) { return true }
        let status = EKEventStore.authorizationStatus(for: service.entity)
        guard status != .restricted && status != .denied else { return false }
        let store = EKEventStore()
        do {
            let granted: Bool
            if #available(macOS 14, *) {
                switch service {
                case .calendar: granted = try await store.requestFullAccessToEvents()
                case .reminders: granted = try await store.requestFullAccessToReminders()
                }
            } else {
                granted = try await store.requestAccess(to: service.entity)
            }
            return granted && allowed(service)
        } catch { return false }
    }

    func release(_ service: AppleService) {
        queue.async {
            self.stores[service] = nil
            if service == .reminders {
                for id in Array(self.pending.keys) { self.cancel(id) }
            }
        }
    }

    private func cancel(_ id: String) {
        guard let fetch = pending.removeValue(forKey: id) else { return }
        fetch.store.cancelFetchRequest(fetch.token)
        fetch.continuation.resume(throwing: AppleReadError.failed)
    }

    func read(_ query: AppleRead) async throws -> ApplePage {
        try Task.checkCancellation()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                queue.async {
                    guard self.allowed(query.service) else {
                        return continuation.resume(throwing: AppleReadError.denied)
                    }
                    let store = self.stores[query.service] ?? EKEventStore()
                    self.stores[query.service] = store
                    if query.service == .calendar {
                        continuation.resume(with: Result { try self.events(query, store) })
                    } else {
                        self.reminders(query, store, continuation)
                    }
                }
            }
        } onCancel: {
            self.queue.async { self.cancel(query.id) }
        }
    }

    private func events(_ query: AppleRead, _ store: EKEventStore) throws -> ApplePage {
        guard let from = query.from, let until = query.until else { throw AppleReadError.failed }
        // EventKit predicates use the Mac's zone. Include neighboring dates for floating all-day
        // items and then enforce the exact half-open range in the requested workspace zone.
        let buffer = query.key == nil ? 2 * AppleRead.day : 0
        let predicate = store.predicateForEvents(
            withStart: Date(appleMilliseconds: from - buffer), end: Date(appleMilliseconds: until + buffer),
            calendars: nil)
        var records = [AppleRecord]()
        var count = 0
        store.enumerateEvents(matching: predicate) { event, stop in
            count += 1
            if count > AppleRead.scanLimit {
                stop.pointee = true
                return
            }
            guard event.status != .canceled, let start = event.startDate, let end = event.endDate,
                var item = AppleRecord(
                    identifier: event.calendarItemIdentifier, title: event.title,
                    list: event.calendar?.title, notes: event.notes, eventStart: start)
            else { return }
            if let key = query.key, key != item.id { return }
            item.event(
                start, end, allDay: event.isAllDay, calendarZone: event.timeZone ?? .current,
                zone: query.zone, location: event.location)
            records.append(item)
            if query.key != nil { stop.pointee = true }
        }
        return try query.page(records, clipped: count > AppleRead.scanLimit)
    }

    private func reminder(_ item: EKReminder, zone: TimeZone) -> AppleRecord? {
        guard !item.isCompleted,
            var record = AppleRecord(
                identifier: item.calendarItemIdentifier,
                title: item.title, list: item.calendar?.title, notes: item.notes)
        else { return nil }
        record.due = item.dueDateComponents.flatMap { AppleWhen($0, in: zone) }
        record.updated = (item.lastModifiedDate ?? item.creationDate ?? Date()).appleMilliseconds
        return record
    }

    private func reminders(
        _ query: AppleRead, _ store: EKEventStore, _ result: CheckedContinuation<ApplePage, Error>
    ) {
        if let key = query.key {
            guard let found = store.calendarItem(withIdentifier: key) as? EKReminder,
                let record = reminder(found, zone: query.zone)
            else {
                return result.resume(throwing: AppleReadError.missing)
            }
            return result.resume(with: Result { try query.page([record]) })
        }
        let predicate = store.predicateForIncompleteReminders(
            withDueDateStarting: query.from.map { Date(appleMilliseconds: $0 - 2 * AppleRead.day) },
            ending: query.until.map { Date(appleMilliseconds: $0 + 2 * AppleRead.day) }, calendars: nil)
        let token = store.fetchReminders(matching: predicate) { items in
            self.queue.async {
                guard let fetch = self.pending.removeValue(forKey: query.id) else { return }
                guard let items else { return fetch.continuation.resume(throwing: AppleReadError.failed) }
                let rows = items.prefix(AppleRead.scanLimit).compactMap { self.reminder($0, zone: query.zone) }
                fetch.continuation.resume(
                    with: Result { try query.page(rows, clipped: items.count > AppleRead.scanLimit) })
            }
        }
        pending[query.id] = Fetch(store: store, token: token, continuation: result)
        queue.asyncAfter(deadline: .now() + 10) { self.cancel(query.id) }
    }
}

extension EventKitReader {
    private func target(_ service: AppleService, in store: EKEventStore) -> (EKCalendar, AppleDestination)? {
        let chosen =
            service == .calendar ? store.defaultCalendarForNewEvents : store.defaultCalendarForNewReminders()
        guard let calendar = chosen, calendar.allowsContentModifications,
            calendar.allowedEntityTypes.contains(service == .calendar ? .event : .reminder),
            let source = calendar.source,
            let target = AppleDestination(
                calendarId: calendar.calendarIdentifier, accountId: source.sourceIdentifier,
                account: source.title, name: calendar.title)
        else { return nil }
        return (calendar, target)
    }

    func destination(_ service: AppleService) async -> AppleDestination? {
        guard !Task.isCancelled, allowed(service) else { return nil }
        return target(service, in: EKEventStore())?.1
    }

    /// One fresh object in a fresh store. No existing item is touched. Never retry an uncertain commit.
    func create(_ item: AppleCreation) async -> (AppleWriteResult, AppleReceipt?) {
        let service = item.grant.service
        guard !Task.isCancelled, allowed(service) else { return (.stale, nil) }
        let store = EKEventStore()
        guard let (calendar, current) = target(service, in: store), current == item.grant.destination else {
            return (.stale, nil)
        }
        func stillAllowed() -> Bool {
            !Task.isCancelled && allowed(service) && target(service, in: store)?.1 == current
        }
        do {
            let saved: EKCalendarItem
            switch service {
            case .calendar:
                guard let start = item.start, let end = item.end else { return (.invalid, nil) }
                let event = EKEvent(eventStore: store)
                event.calendar = calendar
                event.title = item.title
                event.notes = item.notes
                event.location = item.location
                event.isAllDay = start.allDay
                event.timeZone = start.allDay ? nil : item.zone
                event.startDate = start.date
                event.endDate = end.date
                guard stillAllowed() else { return (.stale, nil) }
                try store.save(event, span: .thisEvent, commit: true)
                saved = event
            case .reminders:
                let reminder = EKReminder(eventStore: store)
                reminder.calendar = calendar
                reminder.title = item.title
                reminder.notes = item.notes
                reminder.dueDateComponents = item.due?.components
                guard stillAllowed() else { return (.stale, nil) }
                try store.save(reminder, commit: true)
                saved = reminder
            }
            // A successful creation is never retried, even if no safe receipt can be established.
            let proof = identity(saved, for: item, in: store)
            return (.saved, proof.map { AppleReceipt(original: item, identity: $0) })
        } catch { return (.failed, nil) }
    }

    private func identity(_ row: EKCalendarItem, for item: AppleCreation, in store: EKEventStore) -> AppleIdentity? {
        let service = item.grant.service
        guard !Task.isCancelled, allowed(service), !row.isNew, !row.hasChanges,
            let (calendar, current) = target(service, in: store), current == item.grant.destination,
            let list = row.calendar, list.calendarIdentifier == calendar.calendarIdentifier,
            list.source?.sourceIdentifier == calendar.source?.sourceIdentifier,
            list.type == .local, list.source?.sourceType == .local, list.allowsContentModifications,
            !list.isSubscribed, !list.isImmutable, !row.hasRecurrenceRules, !row.hasAlarms, !row.hasAttendees,
            row.recurrenceRules?.isEmpty != false, row.alarms?.isEmpty != false, row.attendees?.isEmpty != false,
            row.url == nil, row.title == item.title, row.notes == item.notes, row.location == item.location
        else { return nil }
        let attributes: [String]
        switch service {
        case .calendar:
            guard let event = row as? EKEvent, let identifier = event.eventIdentifier, !identifier.isEmpty,
                !event.isDetached, event.status != .canceled, event.organizer == nil,
                event.structuredLocation?.geoLocation == nil,
                let start = item.start, let end = item.end, event.isAllDay == start.allDay,
                event.startDate == start.date, event.endDate == end.date
            else { return nil }
            attributes = [identifier, String(event.status.rawValue), String(event.availability.rawValue)]
        case .reminders:
            guard let reminder = row as? EKReminder, !reminder.isCompleted, reminder.completionDate == nil,
                reminder.priority == 0, reminder.startDateComponents == nil
            else { return nil }
            if let due = item.due {
                guard let parts = reminder.dueDateComponents, let actual = AppleWhen(parts, in: item.zone) else {
                    return nil
                }
                if due.allDay {
                    guard actual.day == item.fields["due"] else { return nil }
                } else {
                    guard actual.day == nil, actual.ms == due.date.appleMilliseconds else { return nil }
                }
            } else if reminder.dueDateComponents != nil {
                return nil
            }
            attributes = [reminder.dueDateComponents?.timeZone?.identifier ?? ""]
        }
        return AppleIdentity(
            identifier: row.calendarItemIdentifier, external: row.calendarItemExternalIdentifier,
            created: row.creationDate, modified: row.lastModifiedDate, zone: row.timeZone?.identifier,
            attributes: attributes)
    }

    /// A fresh store and an exact identifier are required at every gate. Never fall back to title or date search.
    private func verified(_ receipt: AppleReceipt, in store: EKEventStore) -> EKCalendarItem? {
        guard !Task.isCancelled, allowed(receipt.original.grant.service),
            let row = store.calendarItem(withIdentifier: receipt.identity.identifier), row.refresh(),
            identity(row, for: receipt.original, in: store) == receipt.identity
        else { return nil }
        return row
    }

    func unchanged(_ receipt: AppleReceipt) async -> Bool {
        verified(receipt, in: EKEventStore()) != nil
    }

    func apply(_ change: AppleChange) async -> AppleWriteResult {
        let store = EKEventStore()
        let original = change.receipt.original
        let service = original.grant.service
        guard let row = verified(change.receipt, in: store) else { return .stale }
        func stillAllowed() -> Bool {
            !Task.isCancelled && allowed(service) && target(service, in: store)?.1 == original.grant.destination
        }
        do {
            if let event = row as? EKEvent, service == .calendar {
                if change.removing {
                    guard stillAllowed() else { return .stale }
                    try store.remove(event, span: .thisEvent, commit: true)
                } else {
                    guard let start = change.start, let end = change.end else { return .invalid }
                    event.startDate = start.date
                    event.endDate = end.date
                    guard stillAllowed() else { return .stale }
                    try store.save(event, span: .thisEvent, commit: true)
                }
            } else if let reminder = row as? EKReminder, service == .reminders {
                if change.removing {
                    guard stillAllowed() else { return .stale }
                    try store.remove(reminder, commit: true)
                } else {
                    guard let due = change.due else { return .invalid }
                    reminder.dueDateComponents = due.components
                    guard stillAllowed() else { return .stale }
                    try store.save(reminder, commit: true)
                }
            } else { return .stale }
            return .saved
        } catch { return .failed }
    }
}
