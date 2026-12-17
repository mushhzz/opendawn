# Sources and approved actions

## Start locally

Use **Plugins** to add a local folder, or drop files into the **Local inbox** path shown in the app. The inbox lives in the workspace data directory. An optional **Examples** connection uses a different folder. It contains synthetic records and can be disconnected without touching the inbox. Try asking “What meetings are on my calendar today?” or “Search my files for workshop.” Opening a source fetches the current record.

The engine scans connected folders on demand. Search matches all entered terms in any order, ignoring case and accents. It uses message headers and bodies, event details, paths, and extracted document text. Pick a dedicated folder containing only files you want the assistant to read. With a hosted model, the app can include relevant excerpts and saved context in provider requests.

| Source                         | What the engine reads                                                                                                 | What a reviewer can allow                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Local files                    | UTF-8 Markdown, plain text, CSV, TSV, Org, reStructuredText, VTT, SRT, raw email and iCalendar                        | Create a new text-based file in the selected folder                                                        |
| Local PDF, DOCX, XLSX and PPTX | Extractable text only, up to 100,000 characters, with no OCR                                                          | Read only                                                                                                  |
| Apple Calendar                 | Events from the Mac’s calendars, including occurrences, locations, calendar names and notes                           | Create a reviewed event without guests. Eligible local creations allow one reviewed reschedule or deletion |
| Apple Reminders                | Incomplete reminders, list names, due dates and notes                                                                 | Create a reviewed reminder. Eligible local creations allow one reviewed due date change or deletion        |
| Gmail                          | Message search, inbox summaries, sender, recipients, formatted email and thread link                                  | Send email or archive and restore a message with separate permissions and individual reviews               |
| Google Calendar                | Primary calendar, including expanded recurring events                                                                 | Add an event and invite the listed guests, if event creation is enabled                                    |
| Google Drive                   | File search and links, text exports of Docs and Slides, first Sheet as CSV, text files and supported PDF/Office files | Read only                                                                                                  |
| GitHub                         | One repository’s issue and pull request descriptions, status and labels                                               | Read only                                                                                                  |
| Slack                          | Recent messages from one selected public or private channel                                                           | Post one reviewed message as yourself with optional [Slack OAuth access](work-oauth.md#slack)              |
| Notion                         | A single page’s title and top-level plain text                                                                        | Read only                                                                                                  |
| HubSpot                        | One linked company or deal with selected CRM fields                                                                   | Read only                                                                                                  |
| Calendly                       | Active bookings hosted by the signed-in individual, with times and invitee counts                                     | Read only                                                                                                  |
| Microsoft 365                  | Outlook Inbox mail and default calendar events, selected independently                                                | Read only                                                                                                  |
| Trusted MCP server             | Advertised tool names, descriptions and input schemas                                                                 | Run one tool with the exact reviewed arguments                                                             |

Mail and calendar exports can be ordinary `.eml` and `.ics` files. Floating calendar times and date-only query boundaries use the selected IANA time zone. Explicit timestamps must include an offset. Calendar end dates are exclusive. All-day events retain date-only values. The reader handles common recurrence rules, excluded dates, rescheduled instances and cancellations. Complex or malformed calendar feeds can be incomplete. For an authoritative record, open the original source.

Recent checks default to the past 14 days for files and mail, and the next seven days for events. The app can request a smaller window for a morning brief. Local history searches can include older documents and individual calendar events. Unbounded recurring calendar searches use a finite interval around today. A result may be partial if a provider denies access, a file fails to parse, or a limit is reached.

## Reading email

Open an email from a citation, task or connected source. **Source details** shows **Formatted** by default when Gmail, Outlook or a local `.eml` file provides usable HTML. Switch to **Plain text** without fetching the message again. Plain-only messages and oversized or unsupported layouts open as text. **Open original** takes you to the provider when a link is available.

The reader preserves headings, emphasis, lists, tables, quotes, HTTPS links and small embedded PNG, JPEG and WebP images. It adapts colors and spacing to your theme. Remote images, scripts, interactive forms and external styles are blocked. The layout can differ from the sender’s original. Opening a link takes you to an external site that can track your visit.

Formatting is built only for the open source view. Copying source text, searching, background checks and assistant requests continue to use plain text. Opening an email does not send it to a model.

## Optional Apple services

In the [Mac app](mac.md), connect **Apple Calendar** and **Apple Reminders** separately in **Plugins**. Access starts only after an explicit native confirmation and the selected service’s macOS grant. Apple’s [EventKit authorization model](https://developer.apple.com/documentation/eventkit/accessing-the-event-store) requires Full Access to read either service. Both plugins start in read-only mode.

Each source is queried on demand while the Mac app runs. Queries can include content from every calendar or list available to that service. The connector stores the connection metadata and no bulk copy of the records. Relevant excerpts can become part of chats, scheduled briefs and model requests. Use a local model for local processing. Disconnecting stops access and invalidates prior source links. Saved conversations remain. Revoke the system grant separately in **System Settings → Privacy & Security**.

Try “What’s on my calendar tomorrow?” or “Show my open reminders.” Reminders with due dates sort first. Without date filters, undated reminders are included too. Floating dates use the workspace time zone. The reader examines up to 1,000 candidates per query, including at most 730 days of recurring events. Each service returns up to 50 items per search. The system reminder API can supply a larger array before OpenDawn applies its scan cap. Results contain short excerpts, with up to 16 KiB of notes available on opening a record. Recurring events use their start time as part of the signed reference. A moved or removed item may require a fresh search.

### Create a single Apple item

1. Open the connected plugin in the Mac app. Turn on **Allow event creation** or **Allow reminder creation**. Check the account and the default calendar or list in the native prompt before choosing **Allow for This Session**. Pick a writable default in macOS first if none is available. Each service needs its own opt-in.
2. Choose **Create event** or **Create reminder** in the plugin, or ask in chat. Try “Create an event in Apple Calendar for lunch tomorrow at noon” or “Create an Apple Reminder to pick up the parcel on Friday.” Name Apple Reminders explicitly to distinguish it from a reminder scheduled within OpenDawn.
3. Review the destination, title, dates, time zone, location and notes in chat. Edit the draft if needed. Approve it while the OpenDawn Mac window is active. A second, native confirmation shows the exact item. Choose **Create Event** or **Create Reminder** within 45 seconds. Cancel is the default.

OpenDawn uses [EventKit to create a new item](https://developer.apple.com/documentation/eventkit/creating-events-and-reminders) only after both confirmations. The destination can sync through the account or be shared with others. Calendar supports timed and all-day events without guests. Reminders support no due date, a [date only or a date and time](https://developer.apple.com/documentation/eventkit/ekreminder/duedatecomponents). A due time does not set an explicit alarm. OpenDawn cannot invite attendees through Apple, schedule repeating items, complete reminders or change pre-existing user records. Calendar end dates in the review are exclusive for all-day events.

Turning off creation leaves read access intact. The creation grant ends when you disconnect, quit or lose the private Mac connection. OpenDawn checks the default destination again before saving. If the destination changed, enable creation again for the new destination and review a new item. Old approvals cannot be reused after a new grant. A failed or interrupted save can have an uncertain outcome. Check the Apple app before preparing another item.

### Reschedule or delete one local Apple item

Use the same Mac session and keep creation enabled. Open **Plugins → My plugins**, select the Apple connection and choose **Browse sources**. Open the event or reminder created by OpenDawn. If eligible, its detail shows **Created by OpenDawn on this Mac**. This workflow is available only from a source detail. Chat instructions, model tools, scheduled work and the general approval editor cannot initiate it.

1. Select **Reschedule** or **Set due date** and enter the new date or time. Review the displayed time zone and choose **Review change**. A timed event keeps its elapsed duration across daylight-saving changes. An all-day event keeps its number of civil days. The app rejects invalid, skipped or repeated local times. Select **Review deletion** to remove the item instead.
2. Check **Before** and **After**. The review expires after two minutes and the server consumes its ID on first confirmation. Choosing **Cancel** leaves the record alone.
3. Choose **Confirm change on Mac** or **Confirm deletion on Mac**. Check the same details in the foreground Mac sheet and choose the specific action within 45 seconds. Cancel is the default. OpenDawn cannot undo a deletion.

Eligibility is deliberately narrow. The native app keeps up to 128 creation receipts per service in memory. A receipt requires a local, writable default calendar or list, a stable [calendar item identifier](https://developer.apple.com/documentation/eventkit/ekcalendaritem/calendaritemidentifier), creation and modification timestamps and an unchanged original record. Synced or shared destinations, invitations, recurring or detached events, explicit alarms, completed reminders, and items that have changed are excluded. A missing or ambiguous receipt leaves the item read-only. Quitting, disconnecting, disabling creation, changing the grant or losing the private connection clears the affected receipts.

The app checks the original item on detail, review and before the native sheet. At commit it opens a fresh EventKit store, [refreshes the record](<https://developer.apple.com/documentation/eventkit/ekobject/refresh()>) and checks it again. It consumes the receipt before one [EventKit save or removal](https://developer.apple.com/documentation/eventkit/creating-events-and-reminders). EventKit does not expose a conditional write for these operations. A concurrent edit is still possible between the final check and the write. An interrupted or uncertain write is never retried automatically. Check the original Apple app before continuing.

## Optional Google account

1. In a Google Cloud project, enable the APIs you will use. Configure the OAuth consent screen and add your account as a test user if applicable. Create a **Desktop app** OAuth client. Follow [Google’s desktop OAuth guide](https://developers.google.com/identity/protocols/oauth2/native-app).
2. Set `OPENDAWN_GOOGLE_CLIENT_ID` and `OPENDAWN_GOOGLE_CLIENT_SECRET` in the environment of the local server before starting it. Keep them out of source control. An existing server must be restarted to pick up environment changes.
3. In Plugins, choose the services you need. Sending email, archiving and restoring Gmail messages, and creating Google Calendar events have separate opt-ins. Complete consent in your browser. The redirect is a loopback HTTP endpoint with single-use state and PKCE. Pending authorizations expire after ten minutes or when the server restarts.
4. Verify the account name, enabled services, and permissions. You can connect more than one account. Reauthorizing the same address replaces the old connection and invalidates previous approvals for it.

Only granted scopes enable features. Read access uses `gmail.readonly`, `calendar.events.owned.readonly` and `drive.readonly` as selected. Sending adds `gmail.send`. Creating events uses `calendar.events.owned` in place of its read-only scope. Account identification uses OpenID and email. A disconnected or expired grant may require fresh consent. See [Google identity](https://developers.google.com/identity/openid-connect/openid-connect), [Gmail filtering](https://developers.google.com/workspace/gmail/api/guides/filtering), [Gmail submission](https://developers.google.com/workspace/gmail/api/guides/sending), [Calendar event creation](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert) and [Drive export formats](https://developers.google.com/workspace/drive/api/guides/ref-export-formats).

Disconnect removes the local grant and stops subsequent use. It leaves the original account, files and saved conversations alone. To revoke the provider grant itself, use [Google Account connections](https://myaccount.google.com/connections). No Google account, credentials or private data are bundled with this project.

### Reviewing email addresses

Use an explicit address list, for example “Draft an email to Sam <sam@example.org> cc priya@example.org saying ‘The venue is confirmed.’” OpenDawn fills **To** and **Cc** from your request. For a reply it can use a single identifiable sender from the original email. Model-suggested addresses are ignored. Names alone, complicated phrasing and quoted address lists can leave fields empty. Review every address and edit it if necessary. Bcc requires downloading the draft and adding private recipients in your mail app.

For a new message you can specify the sender with “Draft an email from work@example.org to sam@example.org.” If several accounts can send and you leave the sender out, choose one in the editor.

To change accounts on a new message, choose **Edit**, select a Gmail account under **From**, then **Save changes**. Check the sender, recipients, subject and body in the updated review card. Only **Send** authorizes submission to Gmail. To keep the message local, choose **Local draft** under **From**. You can download an unsent `.eml` file without connecting an account.

### Replies in the original Gmail conversation

Choose **Draft reply** on a received Gmail message. OpenDawn reads the original message and keeps the sending account, original sender and decoded subject fixed. You can edit the body and review it in chat. A reply goes to one sender. If the message lacks a usable Message-ID, has conflicting From and Reply-To addresses, needs additional recipients, or the original account lacks Gmail read and send permissions, the draft stays local. You can still edit the body, copy the draft or download an unsent file. A download carries the text and visible address fields. Open the original conversation in Gmail to reply manually.

When you choose **Send**, OpenDawn checks the mailbox identity and reads the original message again. It compares the message content, thread and received time with the signed review, then checks the conversation for later mail, including your own sent messages. This last read requests only identifiers, dates and labels. If the original changed, another message arrived or the checks cannot finish, OpenDawn keeps the draft and stops. Review any flagged updates or request a new reply from the latest message. Saving changes never sends the reply.

For a verified reply, OpenDawn sends Gmail the [original thread ID](https://developers.google.com/workspace/gmail/api/guides/threads) and includes [In-Reply-To and References](https://www.rfc-editor.org/rfc/rfc5322#section-3.6.4) from the original headers. Gmail must return a message ID and the same thread ID. Acceptance by Gmail does not establish delivery or a response. The thread can change between the last read and the send. If confirmation is missing or the thread differs, **check Sent in Gmail**. OpenDawn will not retry the submission or send another approval for the same incoming message on that connection.

### Optional Gmail archive and restore

In **Plugins → Gmail**, turn on **Allow reviewed archive and restore** and complete Google consent. This is off by default. Changing a message’s Inbox label requires [Google’s broader `gmail.modify` permission](https://developers.google.com/workspace/gmail/api/auth/scopes) in place of `gmail.readonly`. The provider permission also allows composing, sending and moving mail to Trash. OpenDawn restricts this feature to changing the Inbox label. Sending through OpenDawn still requires its own switch, a granted `gmail.send` scope and a separate review.

Choose an individual message shown in Inbox. Review its account, sender, subject, received time and direction of change. Archiving removes only the [`INBOX` label from that message](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/modify). It remains in All Mail. Other messages in the same conversation retain their own labels, so a [conversation can remain in Inbox](https://developers.google.com/workspace/gmail/api/guides/labels). Read status is unchanged. Restore offers a fresh review to add the label back to a message OpenDawn successfully archived.

The server binds the review and restore receipt to the account, message and Gmail revision. A review expires within ten minutes. OpenDawn rechecks metadata and permissions just before the change. A concurrent Gmail change can still occur between that check and the label update. A moved, read or otherwise changed message may require a fresh review or a manual restore in Gmail. OpenDawn does not automatically retry an unconfirmed change. Check Gmail before continuing.

This flow is available only through Inbox. Chat, models and scheduled jobs cannot request it. The local Inbox record retains the signed source reference, a private restore receipt, subject, sender and received time after a confirmed archive. Reconnecting or disconnecting the account invalidates its old receipts.

## Optional work connections

See [GitHub, Slack, Notion, HubSpot, Calendly and Microsoft 365 setup](work-connections.md) for credentials, exact permissions, endpoints and search limits. Each connection starts with **Use in briefings and routines** turned off. Browsing the connection or requesting its records can read it immediately. Enable the switch for each source you want included in scheduled work and meeting prep.

## Private business reports

Under **Plugins → Small business**, choose [QuickBooks Online](invoices.md#quickbooks-online) for open invoices or [Docusign](invoices.md#docusign) for outstanding agreements. These optional CSV reports stay in the browser until you leave the review. They create no account connection or credential and are unavailable to source search, routine checks and briefings. Each saved follow-up is a local email draft. Sending still requires the separate Gmail review.

## Optional MCP server

Choose **Plugins → OAuth** for hosted services or **My plugins → Add custom connector** for a [Streamable HTTP endpoint, local command or imported MCP configuration](mcp.md). Only run a local server you trust. It has your user permissions from the moment it starts.

The client negotiates versions 2025-11-25, 2025-06-18 or 2025-03-26 and discovers up to 200 tools across eight pages. It supports JSON and SSE replies over Streamable HTTP and newline-delimited JSON over stdio. Resource subscriptions and long-running MCP tasks are unsupported. Background checks never call MCP tools. Approval is required even for tools marked read-only. A fresh session verifies the tool descriptor before dispatch. A changed descriptor requires reconnecting and reviewing the action again. The engine checks basic required arguments, types and enumerations. The server remains responsible for full [tool schema validation](https://modelcontextprotocol.io/specification/2025-11-25/server/tools).

## Review, privacy and limits

The UI stores a signed proposal before approval. The connector engine authenticates the proposal and revalidates the selected connection and its capabilities. It reserves both the proposal and approval IDs in SQLite before dispatch. A retry cannot reuse either ID, even after a crash. An interrupted external request may already have had an effect. Check the destination before approving a new draft. Gmail acceptance confirms submission only. A calendar action listing guests requests emailed invitations. A local file is created exclusively and an existing path is never overwritten.

Work connection tokens, Microsoft and Google access and refresh tokens, MCP endpoints and bearer credentials are encrypted with AES-256-GCM. The default key is `.connectors.key` in the workspace data directory with mode 0600. Back up the key separately if you need to recover connections. For an independently managed key, set `OPENDAWN_CONNECTORS_KEY` to a base64-encoded random 32-byte value before first use. Changing or losing the key invalidates existing credentials, signed source references and approvals. A person who can read both the key and the database can recover credentials. Connection names, folder paths, tool definitions, messages, review text and previously retrieved excerpts can be retained as ordinary workspace data.

Each local scan examines up to 4,000 entries, eight directory levels, 24 MiB total, and 2,000 matches. Individual UTF-8 or calendar files can be up to 1 MiB. Local email, PDF and Office files can be up to 8 MiB. Dotfiles, symlinks, multiply linked files and common dependency/build directories are excluded. The data directory is excluded except for its dedicated inbox and examples. File creation is limited to 128 KiB of text in one new file. Search returns up to 100 records, with a separate cap of 40 Gmail metadata reads. Google searches use bounded pages and omit attachment content. The engine reads a maximum of 8 MiB of Gmail raw response or Drive binary content, and 2 MiB of exported text. Unsupported Drive items show metadata.

## Verification

Apple tests use synthetic records and throwaway private Unix sockets. They exercise authentication, separate service grants, exact preview matching, stale or replayed approvals, malformed frames, changed destinations, one-time rescheduling and deletion, edits made while a confirmation is open, revocation and cancellation. Run `scripts/macos/test.sh` on macOS for the Swift and Node integration checks. These checks use no real calendars, reminders or OS permission prompts. The EventKit adapter is type-checked. Live saves and account sync remain unverified.

Run `node --test tests/connectors*.test.ts`. The tests use disposable SQLite stores and files. Google fixtures intercept outgoing requests and route them to an ephemeral loopback HTTP server. The MCP fixture serves JSON, open-ended event streams, stale definitions and explicit failures. Coverage includes refresh, partial consent, disconnected accounts, duplicate approval attempts, MIME round trips, DST changes, recurring events, calendar overrides, linked files and PDF/Office extraction. The tests require no personal data, live OAuth consent or external writes. Real provider acceptance, tenant policies and individual third-party tool behavior still require an authorized account for verification.
