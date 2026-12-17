# Connect tools to OpenDawn

Open **Plugins → OAuth**. You can also choose **Connect with OAuth** in **Settings → Plugins** or **My plugins**. Search for a service and open its entry to review what it can access.

| Section                   | How to connect                                                                                                                                                                                                                                  |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Direct sign-in            | An app registration is configured. Choose a source, sign in and review the account permissions.                                                                                                                                                 |
| Connect with OAuth        | Choose a hosted MCP server, click **Continue with** the provider and review the browser consent screen. Keep the OpenDawn page open until the tool list appears.                                                                                |
| Requires app registration | Add the provider's client settings, then restart OpenDawn. See [Google](connectors.md#optional-google-account), [Microsoft](work-connections.md) and the [five work services](work-oauth.md). Manual credentials are available where supported. |

The [hosted directory](../shared/mcp-catalog.ts) includes Airtable, Amplitude, Atlassian, ClickUp, Cloudflare, Figma, Granola, Intercom, Linear, Mixpanel, Notion, PostHog, Resend, Sentry, Square, Stripe, Supabase, Todoist, Vercel and Webflow. The **Guide** link on each entry opens the provider’s instructions. Some providers have plan, workspace or client restrictions. Public discovery alone cannot confirm that an account will accept a desktop client.

Choose the direct Notion plugin for a single page and optional briefings. Choose Notion MCP to review individual tool calls exposed by the hosted service. MCP tools never run during automatic checks.

## Ask in chat

Type “Show me the OAuth connection list” for a link to the directory or “Connect Linear” for a specific setup page. Browser consent is always yours. Testing an MCP connection in chat reports the saved tool list without starting a server or running a tool.

Once connected, try “Find my open issues in Linear.” Use the connection name if you have multiple accounts. OpenDawn gives the selected model your current message and a limited set of relevant tool definitions for that connection. Review the server, tool and arguments in chat before choosing **Allow once**, **Edit** or **Decline**. Results of an approved call can be summarized by your selected model. Claude Code and Codex can propose a call as structured text. Their own command and tool execution stays disabled.

You can also [compare connected records in chat](chat-tools.md). Try “Compare Linear issues to Slack updates and tell me what changed.” OpenDawn can use an approved result to choose the next lookup. Every MCP call gets its own signed review, including reads. Check any identifiers carried over from a previous result before approving.

## Add your own server

Open **Plugins → My plugins → Add custom connector**.

- **Server URL** accepts a [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) endpoint. Enter a name, confirm the HTTPS origin and choose **Sign in with OAuth** if supported. Leave the bearer token empty for OAuth. Use **Connect server** for a manually supplied token or an unauthenticated endpoint.
- **Local command** uses stdio. Enter an executable and one argument per line. Review it before choosing **Launch and connect**. OpenDawn spawns the executable without a shell, with a limited environment and the variables you specify. It runs with your user permissions. The program can access files and the network or install packages as soon as it starts, including at tool discovery. Check executable paths, package versions, arguments and environment variables first.
- **Import** can preview Claude Code user and project entries in `~/.claude.json`, Codex entries in `~/.codex/config.toml`, or JSON and TOML you paste or select. The app respects `CLAUDE_CONFIG_DIR` and `CODEX_HOME`. It leaves the source files unchanged. It reads no CLI session caches. Previewing starts no programs or provider sessions. Select servers, resolve naming conflicts and check any local commands against the original file. Select one eligible HTTPS server at a time for browser sign-in. A preview expires after five minutes. Scan again after a cancelled import or a failed connection.

The importer supports `mcpServers` and `mcp_servers`, static headers, selected environment references and `enabled_tools` or `disabled_tools`. Pasted or uploaded files cannot resolve variables from OpenDawn's environment. Disabled entries, dynamic header helpers and legacy SSE transports require another configuration. Review which values will be sent to each destination before connecting.

Loopback servers can use HTTP or HTTPS on `127.0.0.1`, `localhost` or `[::1]`. Remote servers use HTTPS. By default the user can trust one origin per connection. Setting `OPENDAWN_MCP_ORIGINS=https://tools.example.org,https://tools.example.net:9443` restricts all remote MCP endpoints, including the catalog, to those exact origins. Put paths in the server URL. The client rejects embedded URL credentials and HTTP redirects on provider requests.

## What sign-in does

Browsing creates no external registration. A click in the app and a one-use browser link start [authorization discovery](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization), dynamic client registration and an authorization code flow with S256 PKCE. The browser returns to the local server on its current port. Only the initiating window can finish setup after a successful tool listing. Sign-in expires after ten minutes. Closing the setup page cancels the pending attempt.

Custom OAuth requires a remote HTTPS URL without a query, fragment, variables, credentials or headers. Use a public endpoint path because the browser receives the resource URL during sign-in. The server must publish matching protected resource metadata and a single issuer on its own origin. The catalog pins additional, provider-specific origins where required. A service that requires a pre-registered client may need manual setup.

Review the actual provider permissions. Some grants permit writes or sending email. The app stores tokens, registration secrets and server configuration in the [encrypted connector store](connectors.md#review-privacy-and-limits). Tool definitions are ordinary workspace data. A tool call requires a separate signed approval, even for reads. OpenDawn checks the tool definition again and can refresh an expired token before execution. It never repeats an uncertain tool call. Check the destination before trying again.

Disconnecting removes local access. Revoke the grant separately at the provider, including after cancelling if you already accepted its consent screen. Existing chat excerpts and receipts can remain.

## Verification

Run `node --test tests/mcp-oauth.test.ts tests/mcp-import.test.ts tests/connectors-mcp.test.ts` and, after building the client, `npm run test:e2e -- oauth.spec.ts mcp.spec.ts`. The tests use temporary workspaces, simulated providers and local fixtures. To check only public discovery metadata, run `node scripts/check-mcp-catalog.mjs`. This contacts the listed providers without registering clients, opening a browser, sending credentials or running tools.
