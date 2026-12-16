# Use OpenDawn on a phone

The optional phone app connects to one running workspace through a private [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) HTTPS address. It works in a current mobile browser or from a Home Screen icon. OpenDawn leaves the phone gateway off until the workspace owner enables it. It never signs in to Tailscale, changes the tailnet, starts Serve or enables public access.

The computer must stay awake and reachable. For a dedicated home computer, see the [Linux user service](linux.md). The phone view refreshes while visible. There is no offline transcript, background delivery or push notification service.

## Decide what to share

All paired browsers share the same permissions. Start with one ordinary, low-sensitivity channel. **Read-only is the default.** The owner can choose up to 12 channels, including Everything. Choosing Everything shares that channel’s content. It does not grant access to every channel.

| View  | What appears                                                                                                           | Optional actions                                                |
| ----- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Chat  | Up to 40 eligible messages from the latest 80 rows in the selected channel. Long text is shortened.                    | Ask a local Ollama model and stop your own running phone reply. |
| Tasks | Up to 50 task titles, states, priority and update times. Archived, suggested, goal-linked and Make tasks are excluded. | Save a task for later. Start it on the computer.                |
| Brief | The latest eligible brief or check-in, including calendar text and up to eight summary items.                          | Read only.                                                      |
| Work  | Optional live goal progress and individually reviewed Make previews for this channel.                                  | Read only.                                                      |

Shared chat and brief text can contain sensitive details copied from files, mail, calendars, other channels or earlier work. Read the selected conversations before enabling access. Private projects, attachments, source files, voice recordings, goal controls, approvals, account management and desktop administration are unavailable through the phone gateway. It cannot operate the computer, run tools or send mail.

When phone chat is enabled, OpenDawn pins the current Ollama model and sends it the question and up to eight recent, completed text turns from this shared channel. Desktop instructions, saved memories and connector retrieval are excluded. A model change pauses phone chat. Only one phone question can run per device at a time. Messages and saved tasks become ordinary workspace history. A later desktop action may use them with the model or integrations chosen on the computer. For stricter local use, see [model configuration](models.md).

## Follow work from a phone

Both Work permissions start off. Existing pairings gain neither permission when the app updates. To add one, stop Serve, turn off phone access and set it up again. Review the new sharing choices on the computer before pairing. Every phone on that registration gets the same selection.

**Share goal progress** includes up to 12 recent visible goals per selected channel, including goals created later. The phone shows the phase, step count, update time and, when eligible, the title and current stage. While a goal is still being planned or uses private sources, notes, attachments, extra instructions or email, the phone shows a generic label with progress only. The progress view omits plan instructions, model answers, review notes, app records, drafts and error details. Pause, resume, review and approval stay on the computer.

**Choose Make previews to share** lets you select up to eight specific results across the selected channels. Choose a document, presentation, sheet or data table. Select **Review phone preview**, read the actual excerpt and choose **Share this preview** only if the visible text and figures are safe for the intended phones. Repeat for other results, then review the consent box. Choosing a channel or sharing goal progress alone grants no preview access.

- A document or presentation shows up to 6,000 characters of plain text. Speaker notes, comments, image data, link targets and code blocks stay off the phone. A table shows up to 24 rows including the heading, eight columns and 120 characters per cell. Calculations show values only. Swipe sideways for more columns.
- A preview is tied to the reviewed version and content. A changed or deleted result becomes unavailable on the next check. New versions, other files and future results are never added automatically. A completed goal’s eligible file can be reviewed separately. The phone cannot browse revision history, open HTML apps, edit, download or run results.
- Results with linked sources, attachments, hidden task discussions or private sessions are unavailable. OpenDawn also skips unsupported formats, results over 160,000 characters and results linked to more than 40 messages. Copied material may still appear in reviewed text or tables. Inspect the exact preview, including any names, quoted passages or calculated values, before granting access.
- The phone requests preview content only when you open that result. Work contents are kept out of phone chat’s model context. On the desktop, **Stop sharing goals** or **Remove** next to a preview withdraws that permission from all phones without disconnecting them. This also cancels any outstanding pairing code. Already read material cannot be recalled.

## Set up the private connection

1. Use a trusted personal computer and phone already connected to the same tailnet. The phone needs a user identity. Tagged clients do not receive Serve identity headers. Restrict tailnet access to the intended devices. Check that private HTTPS is available. [Tailscale explains](https://tailscale.com/docs/how-to/set-up-https-certificates) that publicly logged TLS certificates reveal the machine’s fully qualified name. Choose the hostname accordingly.
2. On the computer, run `tailscale serve status`. Choose a **dedicated, unused HTTPS origin**. Do not share the same hostname and port with other apps, paths or old service workers. OpenDawn accepts `https://computer.tailnet.ts.net:8443` or the default HTTPS port at `https://computer.tailnet.ts.net`. Replace the example with this machine’s actual Tailscale name.
3. On the desktop, open **Settings → General → Computers → Open → Phone access → Set up**. Enter that address and your exact Tailscale user login, typically an email address. Select the channels. Optionally include goal progress, reviewed Make previews, local questions or saving tasks for later. Review the sharing notice, check the consent box and select **Enable phone access**. This binds a second listener to `127.0.0.1` only.
4. Copy the foreground [Serve command](https://tailscale.com/docs/reference/tailscale-cli/serve) from the settings panel and run it on that same computer. Leave its terminal open. With the default checkout and HTTPS port 8443, the command is `tailscale serve --https=8443 http://127.0.0.1:4427`. The [Linux service](linux.md) uses local port 4429 by default. The `OPENDAWN_COMPANION_PORT` environment variable can select another unused local port before launching OpenDawn.
5. Match the printed Serve address to the address you entered. If it differs, stop Serve with Control-C and correct the setup. On the phone, open the exact HTTPS address while connected to Tailscale. Use the root URL with no extra path, query string or code.

**Never serve the main OpenDawn ports, Ollama or a whole checkout. Never use Funnel, a public tunnel or port forwarding from the internet.** The desktop ports are ordinarily 4417, 4418 or 4419. Never reuse another app’s Serve configuration or put another reverse proxy between Serve and this gateway.

## Pair and use a browser

If you want a Home Screen icon, install it first and open it from that icon. On iPhone, use the browser’s Share menu and **Add to Home Screen**. On Android, use the browser’s install or Home Screen action. A browser and an installed [web app](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable) can have separate storage and require separate pairing.

On the computer choose **Pair a phone**. On the phone, enter a recognizable name and the eight-digit code. Codes work once and expire after five minutes or five unsuccessful code attempts. Issuing a new code replaces the previous one. Cancel any code you no longer need. Up to five browsers can pair for 30 days each.

Use the top-left button to change channels. Tap the face to refresh, or the phone icon to check permissions and expiry. The bottom bar switches between Chat, Tasks and Brief. **Work** appears when the selected channel has a goal or preview permission. Questions and saved tasks accept up to 1,600 characters. Times use the workspace’s time zone.

## Revoke or shut down

- If you share multiple channels, open **Manage shared channels → Stop sharing → Stop sharing now** on the computer. This removes the channel and its previews for every phone, cancels any open pairing code and stops phone questions in that channel. Archiving alone temporarily hides a channel. Restoring it can restore access unless you remove it from the grant. To remove the last channel, turn phone access off.
- If you lose a phone, immediately open **Computers → Phone access** on the desktop and choose **Revoke → Revoke now** next to its name. This revokes the key and stops pending questions for that device. Already displayed information and existing workspace history cannot be recalled.
- On the phone, **Phone settings → Disconnect this phone** revokes that browser. If disconnected from the network, **Forget this phone** only removes the local key. Also revoke it on the computer.
- To stop all access or change sharing permissions, first press **Control-C in the Serve terminal** and check `tailscale serve status`. Then choose **Turn off phone access → Turn off and revoke all**. Set up again if needed. Stop Serve before quitting OpenDawn so another process cannot inherit traffic by reusing the local port.
- A previous grant reopens the local companion listener on workspace restart. OpenDawn does not restart the foreground Serve command. A busy port leaves the desktop available and shows **Unavailable** in the settings panel. Resolve the conflict, turn access off and set it up again.

## How access works

The gateway trusts only a local Serve proxy on a trusted machine. It checks the configured Host, forwarded host, HTTPS scheme, tailnet source address and exact user login. It rejects unexpected forwarding headers and public Funnel traffic. These checks rely on [Serve’s implementation](https://github.com/tailscale/tailscale/blob/main/ipn/ipnlocal/serve.go). Other processes on this computer are part of the trust boundary. Avoid shared or untrusted computers.

The phone receives a small allowlist of web assets. The data API requires same-origin JSON requests. No reusable secret is put in a URL or cookie. The browser generates a [non-exportable P-256 private key](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/generateKey) and stores it in IndexedDB if the browser permits [CryptoKey storage](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Structured_clone_algorithm). If storage is unavailable, the app warns that pairing only lasts in the current tab. Clearing site data may require pairing again.

The computer stores the registered public key, name, expiry and bounded write receipts. Each data request [signs](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/sign) the origin, device, payload and a fresh single-use challenge that expires after 45 seconds. The client requests no caching, clears displayed workspace content when hidden, and rechecks access on return. Protect the phone with a screen lock. A paired browser has access until revoked or expired.

## Verification without a tailnet

After building the client and installing the repository’s Playwright browsers, run the checks below. They create disposable workspaces, simulate the Serve headers over loopback and use a synthetic model. They do not provision a real tailnet, install a service or use personal data.

```sh
node --test tests/companion.test.ts
npm run test:e2e -- e2e/companion.spec.ts
npm run test:webkit -- e2e/companion.spec.ts
OPENDAWN_COMPANION_AXE=1 npm run test:e2e -- e2e/companion.spec.ts
```

The tests cover previous grants, exact preview selection, hidden content, output history, computed cells, edits, withdrawn permission during a request, archived channels, workspace resets and a narrow mobile screen. On an actual deployment, verify the printed private address, the phone’s identity, the channel list and revocation with a disposable low-sensitivity conversation first.
