# Browser sign-in for work plugins

Once the operator registers a provider app, open **Plugins**, select the service and choose **Continue with** that provider. Sign in using your normal browser, review the permissions and return to OpenDawn. Select one source and choose **Connect**. **Use in briefings and routines** starts off. You can cancel or switch to [manual setup](work-connections.md) at any time before saving.

OpenDawn ships without provider credentials. If the plugin shows **Set up sign-in**, complete the registration for that service first. GitHub public repositories also work without registration. The account or organization may need to approve the provider app.

## Operator setup

1. Create a dedicated app using the service-specific instructions below. Register the exact callback for the running OpenDawn server. The Mac default is port `4417` and the development default is `4418`. The unconfigured plugin shows the current local callback.
2. Set the listed environment variables in `~/Library/Application Support/OpenDawn/.env` for the Mac package or `.env` in the checkout for the Node server. See [the environment template](../.env.example). Keep this file private. Never bundle a client secret in a distributed Mac app or commit it. These settings support a private, operator-managed installation.
3. Restart OpenDawn and connect from **Plugins**. Keep the plugin open while signing in and complete the flow within ten minutes. Repeat setup for another source.

| Service  | Default local callback                                                    | Required variables                                             |
| -------- | ------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Slack    | `http://localhost:4417/api/connectors/work/slack/callback`                | `OPENDAWN_SLACK_CLIENT_ID`                                     |
| GitHub   | `http://localhost:4417/api/connectors/work/github/callback`               | `OPENDAWN_GITHUB_CLIENT_ID`, `OPENDAWN_GITHUB_CLIENT_SECRET`   |
| Notion   | `http://localhost:4417/api/connectors/work/notion/callback`               | `OPENDAWN_NOTION_CLIENT_ID`, `OPENDAWN_NOTION_CLIENT_SECRET`   |
| HubSpot  | `http://localhost:4417/api/connectors/work/hubspot/callback` for testing  | `OPENDAWN_HUBSPOT_CLIENT_ID`, `OPENDAWN_HUBSPOT_CLIENT_SECRET` |
| Calendly | `http://localhost:4417/api/connectors/work/calendly/callback` for Sandbox | `OPENDAWN_CALENDLY_CLIENT_ID` for native PKCE                  |

HubSpot and Calendly require [HTTPS redirects](#production-https-redirects) in production. Use the registered URL exactly, including the port, path and any trailing slash.

## Slack

1. Create a dedicated [Slack app](https://api.slack.com/apps). In **OAuth & Permissions** enable [PKCE](https://docs.slack.dev/authentication/using-pkce/) and register the localhost redirect. Enabling PKCE is a one-way change. The desktop flow uses a public client with user scopes. Use the **Client ID** from **Basic Information**. No client secret or bot token is required.
2. Use the **User Token Scopes** corresponding to the channel type you will select. Public channels need `channels:read` and `channels:history`. Private channels need `groups:read` and `groups:history`. Sending requires the additional [`chat:write` user scope](https://docs.slack.dev/reference/scopes/chat.write/). Leave out bot, direct-message, impersonation and unrelated scopes.
3. In OpenDawn choose **Public channels** or **Private channels**. Optionally enable **Send as me**. Continue with Slack, check the workspace and grant, then choose a channel. Slack can carry forward scopes from an earlier installation. OpenDawn rejects unexpected grants. If changing access, revoke the old grant in Slack first or use a dedicated registration.

Slack grants permissions by channel type. For example, a user token with public history access can read public channels outside your memberships. OpenDawn lists only your active [channel memberships](https://docs.slack.dev/reference/methods/users.conversations/) and limits reads to the selected channel. It excludes direct messages and group DMs. Standard `*.slack.com` workspaces are supported. Workspace policy, retention and API rate limits still apply.

**To send**, open the connected channel in Plugins, choose **Draft Slack message**, write plain text and choose **Review in chat**. Review the sender, channel, sharing status and exact text before selecting **Allow once**. You can edit or decline instead. OpenDawn posts once as the [signed-in user](https://docs.slack.dev/authentication/tokens/#user-tokens) using [`chat.postMessage`](https://docs.slack.dev/reference/methods/chat.postMessage/). The Slack permission itself is broader than one channel. Sending is independent of briefing access.

OpenDawn checks your identity, channel membership, visibility and sharing status again before each post. It also checks the participating workspace IDs when Slack returns them. It does not retrieve individual member lists. If access or sharing changed, reconnect the channel and review a new message.

Drafts are stored in the local review history. Posts are limited to 4,000 characters. Broadcast mentions are blocked, and automatic formatting, link previews and mention parsing are disabled. There are no DM, thread, edit or delete actions. If delivery is uncertain, check Slack before drafting again. OpenDawn never retries the post automatically. The manual bot-token alternative remains read-only.

## GitHub

[Register a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) with the callback above. Use only read access to **Issues**, **Pull requests** and the automatic **Metadata** permission. Leave webhooks off. Install it on the selected repositories. Use the GitHub App's client ID and a generated client secret. A classic OAuth app with the broad `repo` scope is unsupported.

OpenDawn uses the [web authorization flow](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) with S256 PKCE and `offline_access` for expiring user tokens. It verifies the user and lists [accessible app installations and repositories](https://docs.github.com/en/rest/apps/installations). It verifies the selected repository ID again before saving. If the list is empty, check the installation, organization approval and SSO session, then refresh the list.

## Notion

Create an [OAuth integration](https://developers.notion.com/guides/connections-and-tokens/oauth-integrations/overview) in the Notion Developer portal. Limit installation to the intended workspaces and select only **Read content**. Notion controls capabilities at registration. Its token response does not enumerate them, so verify them on the [authorization screen](https://developers.notion.com/guides/authorization/overview). An internal integration token is for manual setup.

Select the pages to share with Notion’s picker. OpenDawn lists [accessible page titles](https://developers.notion.com/reference/post-search) and pins one page ID. Newly shared pages may take time to appear. Choose **Refresh list** after indexing. OpenDawn reads the selected page's top-level text when requested.

## HubSpot

Configure a [HubSpot OAuth app](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/oauth/working-with-oauth) with `oauth` and the applicable record scope. For **Companies** use `crm.objects.companies.read`. For **Deals** use `crm.objects.deals.read`. If both options are needed, configure those record scopes as conditionally required so only one goes into each authorization request. HubSpot requires every mandatory scope on each install.

The [2026-09 token exchange](https://developers.hubspot.com/docs/api-reference/latest/authentication/oauth-tokens/refresh-oauth-token) identifies the HubSpot account. Authorization covers all records of the selected type in that account. Setup requests names for the picker. After selection, OpenDawn verifies the account, record type and ID on each read.

## Calendly

[Create a Calendly OAuth app](https://developer.calendly.com/docs/authentication/creating-an-oauth-app) with only [`users:read` and `scheduled_events:read`](https://developer.calendly.com/docs/authentication/scopes). Use Sandbox for local testing. The [native token flow](https://developer.calendly.com/api-docs/calendly-o-auth/o-auth/post-oauth-refresh-token) uses S256 PKCE and the client ID. Set `OPENDAWN_CALENDLY_CLIENT_SECRET` only for a confidential server client that also requires HTTP Basic authentication.

Confirm the signed-in email. OpenDawn matches the token owner against `/users/me` and probes scheduled event access. The provider’s event permission also permits invitee access. OpenDawn never calls the invitee endpoints.

## Production HTTPS redirects

Set `OPENDAWN_HUBSPOT_REDIRECT_URI` or `OPENDAWN_CALENDLY_REDIRECT_URI` to the exact HTTPS URL registered with the provider. Notion also accepts `OPENDAWN_NOTION_REDIRECT_URI` when the registration requires HTTPS. Use a dedicated domain and path under your control without credentials, query parameters or a fragment.

The HTTPS endpoint must redirect the **browser** back to the matching fixed local callback on the user's computer. It must preserve the provider's `state` and `code` or `error`. Keep the endpoint free of analytics, access logs, caching, user-controlled destinations and third-party scripts. It can see the temporary authorization code. Never expose or proxy the OpenDawn server or other API routes to the internet.

For example, a dedicated Caddy site on an operator-owned domain can return fixed redirects. Replace the example domain and port with the registered values. The URLs for this example end in `/hubspot` and `/calendly`.

```caddyfile
oauth.example.org {
    header Cache-Control no-store
    header Referrer-Policy no-referrer
    redir /hubspot http://localhost:4417/api/connectors/work/hubspot/callback?{query} 303
    redir /calendly http://localhost:4417/api/connectors/work/calendly/callback?{query} 303
    respond 404
}
```

## Storage, cancellation and verification

Authorization uses single-use random state per provider and a separate random handle for the initiating window. PKCE uses S256 for Slack, GitHub, Calendly and HubSpot. Notion uses the documented code exchange with HTTP Basic client authentication. The browser callback alone cannot connect a source. The picker keeps a temporary authorization in memory for up to ten minutes and shows at most 1,000 choices over 20 pages. Filtering uses loaded results locally. Cancelling, closing the plugin or resetting the workspace discards pending access.

Confirmed access and refresh tokens are encrypted in the existing connector store. OpenDawn refreshes expiring tokens on demand and checks the provider identity again. An unauthorized read can trigger one refresh and retry. A revoked or expired refresh token requires sign-in again. Slack PKCE refresh tokens expire after 30 days. Disconnect removes local access. Revoke provider grants separately, especially after cancelling consent or changing permissions. Existing chat excerpts, drafts and receipts can remain.

Run `npm run check` and `node --test tests/connectors-work-oauth.test.ts tests/slack-posting.test.ts tests/connectors-work.test.ts tests/connectors-business.test.ts tests/plugins-ui.test.ts`. To check the browser return flow in WebKit, run `OPENDAWN_BROWSER=webkit node --test --test-name-pattern='work OAuth in Plugins' tests/plugins-ui.test.ts`. Tests use synthetic accounts, intercepted provider requests and isolated local workspaces. Provider approval policies, real accounts and production redirects require separate operator verification.
