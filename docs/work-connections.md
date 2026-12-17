# Work connections

In **Plugins**, choose GitHub, Slack, Notion, HubSpot, Calendly or Microsoft 365. Each connection is optional and starts read-only. Slack can also post a message as you when you enable **Send as me** during sign-in and approve the exact message in chat. These services require internet access even with a local model.

For browser sign-in, follow the [one-time OAuth setup](work-oauth.md), choose **Continue with** the provider, review its consent screen and return to OpenDawn to select a source. The steps below cover manual access as well. Use **Public repository or token** for GitHub or **Use manual setup** for the other providers when sign-in is configured.

For offline reviews, open **Plugins → Small business** and choose [QuickBooks Online](invoices.md#quickbooks-online) or [Docusign](invoices.md#docusign). A local report import needs no account grant. Only drafts you choose to save enter chat. These reports stay out of scheduled checks and connected search.

## What you control

- Connect the smallest useful source. You can repeat setup for another repository, channel, page, HubSpot record, Calendly host or Microsoft account. Keep tokens out of chat, notes and prompts. The plugin setup forms send credentials to the local OpenDawn server.
- Open **Browse sources** on a connection to inspect its records. Search, open a result and use **Open original** to check it against the provider. For Calendly, **Open Calendly meetings** opens your meetings list. A reference in a conversation reopens the current record where it is still available.
- **Use in briefings and routines** starts off. Turn it on per connection to allow automatic checks, scheduled work and related lookups during meeting prep. Turn it off again from the connection’s details. Manually browsing sources or asking for connected records can still read that connection.
- The selected model may receive excerpts from matching records. Choose a local model to keep that processing on this computer. Search terms are matched locally for these six plugins. Requests to the providers still include the selected repository, channel, page, record identifiers, date windows or pagination data. A direct GitHub number lookup sends that issue number. Other connected providers can use different search methods.
- **Disconnect** removes the local grant and stops further reads. Revoke tokens or app access with the provider as well. Existing conversations can retain retrieved material. Credentials are encrypted separately from public metadata such as labels, account addresses and target IDs. See [storage and recovery](connectors.md#review-privacy-and-limits).

## GitHub

Try “Find GitHub issues about Jacaranda” or “Show my GitHub issue #18.”

1. Enter an owner and repository, such as `owner/repo`, or paste the GitHub.com repository URL. Leave the token blank for public access.
2. For a private repository, create a [fine-grained personal access token](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) limited to the selected repository. Use read access to **Issues** and **Pull requests** with repository metadata access. Organization policy may require approval.
3. Choose **Connect GitHub**. OpenDawn checks the repository identity and issue visibility. It checks the saved numeric repository ID on later reads to catch a replacement at the same name.

OpenDawn uses the [GitHub REST API](https://docs.github.com/en/rest/about-the-rest-api/api-versions) with `X-GitHub-Api-Version: 2026-03-10`. It reads [repository metadata](https://docs.github.com/en/rest/repos/repos?apiVersion=2026-03-10#get-a-repository) and the [repository issues and pull requests](https://docs.github.com/en/rest/issues/issues?apiVersion=2026-03-10#list-repository-issues) under `https://api.github.com/repos/{owner}/{repo}`, using GET on the repository, `/issues` and `/issues/{number}`.

A normal search examines up to 100 recently updated issues and pull requests, including open and closed items. An exact `#18` query looks up that number directly. The returned text covers the title, author, status, labels and description. OpenDawn skips repository files, diffs, reviews and comment threads. GitHub Enterprise Server and classic tokens are unsupported.

## Slack

Try “Search my Slack messages for Jacaranda” or “Summarize my latest Slack messages.”

For [Slack sign-in](work-oauth.md#slack), choose public or private channels and optionally enable **Send as me**.

With sending enabled, type **Send a Slack message to #project saying “The build is ready.”** in desktop chat, or use **Draft Slack message** in the plugin. Name one connected channel with its # prefix and check the workspace, sender, sharing status and text before approval. OpenDawn won’t send DMs or broadcast mentions.

For read-only manual access, follow these steps.

1. Use an internal Slack app with a bot token. For public channels grant `channels:read` and `channels:history`. For private channels grant `groups:read` and `groups:history`. Install or reinstall the app in the workspace after changing permissions.
2. Invite the bot to the selected channel. Copy its **Channel ID** from channel details and enter the ID and the bot token in **Plugins → Slack**.
3. Choose **Connect Slack**. A bot in a standard `*.slack.com` workspace must be a member of the selected channel. Direct messages and group DMs are excluded.

OpenDawn calls [`auth.test`](https://docs.slack.dev/reference/methods/auth.test/) by POST, then [`conversations.info`](https://docs.slack.dev/reference/methods/conversations.info/) and [`conversations.history`](https://docs.slack.dev/reference/methods/conversations.history/) by GET under `https://slack.com/api/`. Manual setup checks access with a single history item. Searching reads up to 100 recent channel messages over at most two pages. Slack may impose smaller pages, retention limits or rate limits. A rate-limited detail read can leave only the search preview. OpenDawn uses the channel and exact timestamp for [original links](https://docs.slack.dev/reference/methods/chat.getPermalink/). It skips hidden or deleted messages, file contents and separate thread traversal. Mentions can appear as Slack IDs.

## Notion

Try “Find Jacaranda in my Notion notes.”

1. Create an [internal Notion connection](https://developers.notion.com/guides/get-started/create-a-notion-integration) with **Read content** enabled. On the intended page, add that connection from the page menu. Limit the pages shared with it.
2. In **Plugins → Notion**, enter the page’s Notion link or UUID and the internal integration token. Choose **Connect Notion**.

OpenDawn uses [`Notion-Version: 2026-12-01`](https://developers.notion.com/reference/versioning). It reads [page metadata](https://developers.notion.com/reference/retrieve-a-page) from `GET https://api.notion.com/v1/pages/{page_id}` and [top-level blocks](https://developers.notion.com/reference/get-block-children) from `GET https://api.notion.com/v1/blocks/{page_id}/children?page_size=100`. It searches the page title and up to 16,384 characters of text from the first 100 blocks, including headings, lists, checkboxes, quotes and code. Nested blocks, other pages, database rows, files and embeds are skipped. Open a particular connection in **Browse sources** to see its page even if it has not changed recently.

## HubSpot

Try “Find Jacaranda in my HubSpot companies” or “Show my HubSpot deal #471.”

1. In HubSpot, a super admin or someone with Developer tools access can create a [service key](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/account-service-keys) in **Development → Keys → Service keys**. Use a new, dedicated key. For a company choose only `crm.objects.companies.read`. For a deal choose only `crm.objects.deals.read`. These scopes cover an object type across the account, so keep the key private.
2. Open the company or deal in HubSpot. Copy the record link from the browser, such as `https://app.hubspot.com/contacts/2048/record/0-2/456`. Regional HubSpot app links are supported. In **Plugins → HubSpot**, enter the link and service key. Connect additional records individually.
3. OpenDawn checks that HubSpot returns the same account, record type and ID. A missing or mismatched link, an archived record or a missing name stops the read. OpenDawn drops query parameters and fragments from the link. If the record moves, disconnect it before adding its current link.

OpenDawn uses only GET requests to `https://api.hubapi.com/crm/objects/2026-09`. The OAuth picker lists names for the chosen record type. Once connected, each read requests one of the following resources, with `archived=false` and an explicit `properties` list. The credential travels in the authorization header. OpenDawn discards unrelated fields, associations and record history.

| Record                                                                                                | Endpoint          | Fields                                              |
| ----------------------------------------------------------------------------------------------------- | ----------------- | --------------------------------------------------- |
| [Company](https://developers.hubspot.com/docs/api-reference/latest/crm/objects/companies/get-company) | `/companies/{id}` | `name`, `domain`, `industry`, `city` and `country`  |
| [Deal](https://developers.hubspot.com/docs/api-reference/latest/crm/objects/deals/get-deal)           | `/deals/{id}`     | `dealname`, `dealstage`, `pipeline` and `closedate` |

Stage and pipeline values are HubSpot IDs. OpenDawn uses `updatedAt` for recent activity. Open a connected record directly to inspect it even when it falls outside the recent window. Searches never enumerate the rest of the account. A request for companies skips connected deals and vice versa. There are no contacts, notes, activity, amount, association or write requests.

## Calendly

Try “Show my Calendly bookings for tomorrow” or “Prepare me for my next Calendly meeting.”

1. Open **Developer tools → Personal access tokens** in Calendly and [create a dedicated token](https://developer.calendly.com/docs/authentication/how-to-authenticate-with-personal-access-tokens). Choose only [`users:read` and `scheduled_events:read`](https://developer.calendly.com/docs/authentication/scopes). Calendly also permits invitee reads under the latter scope. OpenDawn never calls invitee endpoints.
2. In **Plugins → Calendly**, enter your Calendly account email and token. OpenDawn verifies the email against [`GET /users/me`](https://developer.calendly.com/api-docs/calendly-api/users/get-current-user) before checking access to scheduled events with a one-minute, one-result request. The connection keeps the user URI and rechecks both it and the email on each read. Reconnect if the email changes.
3. Use **Browse sources** to inspect active bookings. OpenDawn shows the booking name, start, end, duration and active invitee count when available. The API can return other fields. OpenDawn discards guest identities, host email addresses in events, meeting notes, join links and cancellation or rescheduling URLs. Names may themselves contain personal information.

All booking requests go to `https://api.calendly.com` with a bearer token. [`GET /scheduled_events`](https://developer.calendly.com/api-docs/calendly-api/scheduled-events/list-scheduled-events) uses only the signed-in user's URI, active status and a bounded UTC start window. Only events listing that user as a host are accepted. Calendly may include bookings from past organizations for the same user. The connector never requests an organization or group listing. [`GET /scheduled_events/{uuid}`](https://developer.calendly.com/api-docs/calendly-api/scheduled-events/get-scheduled-event) verifies one cited booking again.

A recent read defaults to the next seven days. An undated keyword search in Sources covers the next 90 days. Explicit ranges are capped at 366 days. Results include up to the first 100 bookings by start time, with an incomplete-results notice for additional pages or a shortened range. A signed OpenDawn reference opens the individual booking. Calendly’s API returns authenticated resource URLs, so the provider link opens the [host’s Meetings page](https://calendly.com/app/scheduled_events/user/me). No bookings are created, moved or cancelled.

## Microsoft 365

Try “Search Outlook for Jacaranda” or “Show my Outlook calendar for tomorrow.” A named Gmail or Google Calendar request stays with Google. A named Outlook request stays with Microsoft. A generic request for the inbox can include multiple connected providers.

### Set up a public client

1. Register a dedicated application using the [Microsoft Entra desktop app guide](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-registration). Choose the account types you plan to use and enable **Allow public client flows**. Use delegated Microsoft Graph permissions. No client secret is required. Your organization can restrict device sign-in or require administrator consent.
2. Set `OPENDAWN_MICROSOFT_CLIENT_ID` to the application’s client ID (UUID) on the OpenDawn server. Set `OPENDAWN_MICROSOFT_TENANT` to your tenant UUID for a single organization. Other accepted values are `common` (default), `organizations` and `consumers`. Restart OpenDawn.
3. In **Plugins → Microsoft 365**, choose **Outlook Mail**, **Outlook Calendar** or both. Neither service is preselected. Choose **Continue with Microsoft**. Open Microsoft’s verification page yourself from the dialog. Enter only the code generated by the sign-in you just started. Check the app and permissions on the Microsoft page.
4. Verify the address in OpenDawn and choose **Connect this account**. Cancel to discard the pending authorization. Disconnect and repeat sign-in to change the services on an existing account.

### Permissions and endpoints

The [device authorization flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-device-code) uses `POST https://login.microsoftonline.com/{tenant}/oauth2/v2.0/devicecode` and `POST https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token`. The latter handles both authorization polling and refresh. OpenDawn accepts sign-in pages on `https://microsoft.com/devicelogin` and `https://microsoft.com/link`, including the `www` forms. The server keeps the provider’s device code in memory until completion, cancellation or expiry. The dialog receives a short user code and an opaque local handle. Neither is saved to the workspace.

| Requested scope                                  | Why it is needed                                                                                                                                                       | Endpoints                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `User.Read`                                      | Verify the signed-in account and recheck its identity after refresh.                                                                                                   | [`GET https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName`](https://learn.microsoft.com/en-us/graph/api/user-get?view=graph-rest-1.0)                                                                                                                                                                 |
| `offline_access`                                 | Obtain a [refresh token](https://learn.microsoft.com/en-us/entra/identity-platform/scopes-oidc#the-offline_access-scope) so a confirmed connection can stay signed in. | Microsoft token endpoint above                                                                                                                                                                                                                                                                                          |
| `Mail.Read`, only when Mail is selected          | Microsoft grants mailbox read access. OpenDawn limits reads to Inbox message previews and details.                                                                         | [`GET https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages`](https://learn.microsoft.com/en-us/graph/api/user-list-messages?view=graph-rest-1.0) and [`GET https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/{id}`](https://learn.microsoft.com/en-us/graph/api/message-get?view=graph-rest-1.0) |
| `Calendars.Read`, only when Calendar is selected | Microsoft grants calendar read access. OpenDawn uses only the default calendar, including recurring occurrences.                                                           | [`GET https://graph.microsoft.com/v1.0/me/calendar/calendarView`](https://learn.microsoft.com/en-us/graph/api/calendar-list-calendarview?view=graph-rest-1.0) and [`GET https://graph.microsoft.com/v1.0/me/calendar/events/{id}`](https://learn.microsoft.com/en-us/graph/api/event-get?view=graph-rest-1.0)           |

The app rejects missing or extra Graph permissions and checks the selected service before every read. If an earlier grant included different services, revoke the old grant at Microsoft or use a separate app registration. When the configured app ID or tenant changes, reconnect the account.

Each Graph list reads one page of up to 80 items per service. Additional pages are reported as incomplete. Mail search uses subjects, addresses and previews. Calendar search uses event metadata and previews in a finite time window. By default, recent reads cover 14 days of mail and seven days of events. A calendar keyword search without dates covers the previous 14 days and the next 45 days. Opening a matching result can fetch up to 16,384 characters of body text. The app uses [immutable Outlook IDs](https://learn.microsoft.com/en-us/graph/outlook-immutable-id), checks the returned ID and omits cancelled events. Attachments, other folders, shared mailboxes and secondary calendars are outside this connector.

## Verification

Run `node --test tests/connectors-work.test.ts tests/connectors-business.test.ts tests/connectors-microsoft.test.ts` for the server and `node --test tests/plugins-ui.test.ts` for the Chromium flows. The test accounts and tokens are fictional. Controlled responses exercise validation, consent, source links, disconnects, cancellation, refresh, partial coverage and permission changes. A live account, organization policies, provider rate limits and each installation’s actual permissions still need verification by the account owner.
