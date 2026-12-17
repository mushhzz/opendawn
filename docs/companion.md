# Use OpenDawn on a phone

The optional phone app connects to one running workspace through a private [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) HTTPS address. It works in a current mobile browser or from a Home Screen icon. OpenDawn leaves the phone gateway off until the workspace owner enables it. It never signs in to Tailscale, changes the tailnet, starts Serve or enables public access.

The computer must stay awake and reachable. For a dedicated home computer, see the [Linux user service](linux.md). The phone view refreshes while visible and has no offline transcript. Optional Web Push can deliver a generic alert when the phone app is closed. Opening the update still requires the private connection.

## Decide what to share

All paired browsers share the same base permissions. Start with one ordinary, low-sensitivity channel. **Read-only is the default.** The owner can choose up to 12 channels, including Everything. Choosing Everything shares that channel’s content. It does not grant access to every channel. Each phone starts with notifications and email decisions off, including phones paired before this update.

| View  | What appears                                                                                                           | Optional actions                                                |
| ----- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Chat  | Up to 40 eligible messages from the latest 80 rows in the selected channel. Long text is shortened.                    | Ask a local Ollama model and stop your own running phone reply. |
| Tasks | Up to 50 task titles, states, priority and update times. Archived, suggested, goal-linked and Make tasks are excluded. | Save a task for later. Start it on the computer.                |
| Brief | The latest eligible brief or check-in, including calendar text and up to eight summary items.                          | Read only.                                                      |
| Work  | Optional live goal progress and individually reviewed Make previews for this channel.                                  | Read only.                                                      |
| Email | One pending Gmail draft explicitly released to this phone. Full text appears only when opened.                         | Send or decline the exact reviewed draft once.                  |

Shared chat and brief text can contain sensitive details copied from files, mail, calendars, other channels or earlier work. Read the selected conversations before enabling access. Private projects, attachments, source files, voice recordings, goal controls, general approval access, account management and desktop administration stay on the computer. Phone chat cannot run tools or send mail. A separate, time-limited control can authorize a specific email decision.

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

## Get alerts while the phone app is closed

This is optional. **Leaving notifications off avoids using the browser’s external push service.** Ordinary pairing, chat and email review work without it. The computer must be running OpenDawn with its companion listener active and able to reach the internet. The phone needs a supported browser and persistent pairing. On iPhone or iPad, use an installed [Home Screen web app on iOS or iPadOS 16.4 or later](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).

1. Match the short device ID in **Phone settings** to the ID beside that phone in **Computers → Phone access**. Open **Notifications · Off** for that device.
2. Choose one or more shared channels and alert types. You can select new visible briefs and check-ins, visible tasks needing input, ready for review, resolved or failed, and email reviews authorized for just this phone. Choosing review alerts never grants permission to read or send mail.
3. Enter a working contact email for the browser’s push service. Read the disclosure, check the consent box and choose **Allow notifications**. No alert is sent during setup.
4. On the phone, refresh, open **Phone settings → Enable notifications** and accept the browser permission prompt. This installs a notification-only service worker. If access is blocked, check the operating system and browser permissions. If the subscription is unavailable or the provider changes it, turn notifications off and enroll again.

**What leaves the computer.** Web Push sends an encrypted, fixed marker to the browser’s push service. Supported endpoints are Apple Web Push, Google Firebase Cloud Messaging and Mozilla Push. The service sees the contact email supplied for [VAPID](https://www.rfc-editor.org/rfc/rfc8292), the device subscription identifier, the public application key, network addresses and delivery timing. The browser or operating system may associate the site and subscription with a device or account. OpenDawn sends no chat, channel name, task, email, approval key, login or private URL in the alert. The lock screen can still reveal that you use OpenDawn and when something changed. Tapping an alert only opens the companion. There are no lock-screen approval buttons.

Only new activity after enrollment qualifies. The computer checks the same bounded, visible windows used by the phone. Quiet hours in the workspace time zone suppress alerts. OpenDawn groups updates and waits at least one minute between successful submissions per phone. Transient failures back off while updates are visible and less than 15 minutes old. The push service can queue an accepted alert for up to five minutes. A service receipt does not guarantee that the device displayed it. Offline devices, battery settings, Focus modes and browser policies can delay or suppress delivery.

Choose **Turn off notifications** on the phone or the computer to revoke this permission without disconnecting. Changing categories or channels requires fresh consent. Removing a shared channel also removes it from notification permissions. A lost subscription or permanent rejection stops delivery. Revocation cannot recall an alert already submitted to the service. To remove the browser permission itself, use your browser or OS settings.

## Allow a single email decision

The desktop must already have a pending Gmail send with an authorized sending account. Use an ordinary shared channel. Choose a standalone draft or a task with just the original request and its draft. Local-only drafts, source-linked replies, stale evidence, goals, follow-up discussions, attached files and messages over 12,000 characters stay on the computer. Other actions, such as changing calendar items or opening a browser, cannot be delegated. No notification subscription is needed.

1. In **Computers → Phone access**, check the device ID and open **Email review · Off**. Select the draft and choose **Review email for phone**.
2. Review the complete sender, To and Cc lists, subject and body. This is the text that phone can read. Check the permission box and choose **Allow one decision** within two minutes of opening the preview. No mail is sent at this step.
3. For up to 15 minutes, the chosen phone has a **Review email** button. Refresh if needed. Open the draft and check every field. **Send with Gmail → Confirm and send** submits the exact message immediately. **Decline draft → Confirm decline** declines it in OpenDawn without sending anything. Closing the draft leaves the decision pending. An opened review expires after three minutes. Reopen it within the original grant window to review again.

There is at most one active draft per device and one device per draft. The phone cannot edit the message, change accounts, browse other approvals or approve a future draft. The computer checks the signed proposal, current task, channel, account, access and standing rules again. A changed draft or task needs new desktop authorization. **Revoke email review** removes the grant while leaving the underlying draft alone. Restarting OpenDawn removes all outstanding email grants and tickets. Turning off alerts is independent of email authorization.

Once a decision is submitted it cannot be recalled. OpenDawn uses the same approval and provider receipt path as the desktop. If confirmation is lost, check the desktop review and Gmail’s Sent folder before taking any further action. The phone never automatically retries a send.

## Revoke or shut down

- If you share multiple channels, open **Manage shared channels → Stop sharing → Stop sharing now** on the computer. This removes the channel and its previews for every phone, cancels any open pairing code and stops phone questions in that channel. Archiving alone temporarily hides a channel. Restoring it can restore access unless you remove it from the grant. To remove the last channel, turn phone access off.
- If you lose a phone, immediately open **Computers → Phone access** on the desktop and choose **Revoke → Revoke now** next to its name. This revokes the key, alerts and outstanding email authorization and stops pending questions for that device. Already displayed information and existing workspace history cannot be recalled.
- On the phone, **Phone settings → Disconnect this phone** revokes that browser. If disconnected from the network, **Forget this phone** removes the local key and tries to unsubscribe this browser. Also revoke it on the computer.
- To stop all access or change sharing permissions, first press **Control-C in the Serve terminal** and check `tailscale serve status`. Then choose **Turn off phone access → Turn off and revoke all**. Set up again if needed. Stop Serve before quitting OpenDawn so another process cannot inherit traffic by reusing the local port.
- A previous grant reopens the local companion listener on workspace restart. OpenDawn does not restart the foreground Serve command. A busy port leaves the desktop available and shows **Unavailable** in the settings panel. Resolve the conflict, turn access off and set it up again.

## How access works

The gateway trusts only a local Serve proxy on a trusted machine. It checks the configured Host, forwarded host, HTTPS scheme, tailnet source address and exact user login. It rejects unexpected forwarding headers and public Funnel traffic. These checks rely on [Serve’s implementation](https://github.com/tailscale/tailscale/blob/main/ipn/ipnlocal/serve.go). Other processes on this computer are part of the trust boundary. Avoid shared or untrusted computers.

The phone receives a small allowlist of web assets. The data API requires same-origin JSON requests. No reusable secret is put in a URL or cookie. The browser generates a [non-exportable P-256 private key](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/generateKey) and stores it in IndexedDB if the browser permits [CryptoKey storage](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Structured_clone_algorithm). If storage is unavailable, the app warns that pairing only lasts in the current tab. Clearing site data may require pairing again.

The computer stores the registered public key, name, expiry and bounded write receipts. Each data request [signs](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/sign) the origin, device, payload and a fresh single-use challenge that expires after 45 seconds. The client requests no caching, clears displayed workspace content when hidden, and rechecks access on return. Protect the phone with a screen lock. A paired browser has access until revoked or expired.

Notification settings, a bounded set of event fingerprints and service acceptance times stay in the workspace. After explicit desktop consent, the push contact, private VAPID key and any subscription are stored in an authenticated encrypted envelope. Its separate local key is in `.companion-push.key` in the data directory. Protect that directory and its backups. These secrets are excluded from the workspace snapshot, exports and phone feed. Each push uses fresh [Web Push encryption](https://www.rfc-editor.org/rfc/rfc8291) and an allowlisted HTTPS service with redirects disabled. The worker never caches a feed, reads an approval or sends an action.

## Verification without a tailnet

After building the client and installing the repository’s Playwright browsers, run the checks below. They create disposable workspaces, simulate the Serve headers over loopback and use a synthetic model. They do not provision a real tailnet, install a service or use personal data.

```sh
node --test tests/companion.test.ts tests/companion-push.test.ts
npm run test:e2e -- e2e/companion.spec.ts
npm run test:webkit -- e2e/companion.spec.ts
OPENDAWN_COMPANION_AXE=1 npm run test:e2e -- e2e/companion.spec.ts
```

The tests cover previous grants, exact preview selection, hidden content, output history, computed cells, edits, withdrawn permission during a request, archived channels, workspace resets and a narrow mobile screen. Synthetic browser and provider fixtures also check one-use decisions, full email rendering, closed-app delivery, VAPID signatures, payload decryption, scope filters and retry behavior. These checks make no real Gmail or push-service requests. On an actual deployment, verify the printed private address, the phone’s identity, the channel list and revocation with a disposable low-sensitivity conversation first.
