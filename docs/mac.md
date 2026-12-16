# OpenDawn for macOS

Double-click **OpenDawn.app**. Quit the app before moving it to another folder on this Mac. If the bundle moves or is replaced while its server is running, the server stops within a few seconds. Quit and reopen the app from its new location. Saved work stays in Application Support. If you are starting from the ZIP, extract it first. The app includes its service, client, browser, speech model and Node runtime. It uses the installed Ollama service and its model store, or a different provider you choose. No additional Node installation is required to run the package.

```sh
# Reveal the packaged version in Finder from this project directory.
open -R "./OpenDawn.app"
```

The app opens the local workspace in a resizable Mac window. Closing the window keeps the web view and server alive. Reopen it from the Dock or choose **Show OpenDawn** from the menu bar icon. Your current page, scroll position and unsent drafts stay in that window while the app runs.

Use **File → Open in Browser** for browser-specific permissions, unsupported downloads or a fallback if embedded capture is unavailable. It opens the current workspace route in your default browser. Both windows share saved data through the same local server. In-progress form edits and browser downloads stay with the window that created them.

## Workspace and backup

**File → Show Workspace in Finder** opens `~/Library/Application Support/OpenDawn`. The hidden `.data` subfolder contains the private SQLite workspace, connected inbox and related keys. Use **⌘⇧G** in Finder and enter `~/Library/Application Support/OpenDawn/.data` to open it directly. A private `.env` belongs in the parent **OpenDawn** folder. A tab is tied to the workspace it opened. Switching the server on the same port or resetting the workspace stops updates in older tabs. Close and reopen them to use the new workspace. Unsent browser drafts are scoped to the original workspace and browser tab. Stop the app and any standalone server before backing up this folder. A copy of the application alone does not contain the workspace.

This is a personal, ad hoc signed build for local use. It has no Apple distribution signature, notarization, auto-updater or background installer. Automatic startup is opt-in. The package tested here is for Apple silicon. Rebuild on the intended architecture for a different Mac. Check the [model guide](models.md) for Ollama and optional subscription CLI setup.

## Menu bar, sleep and login

In the Mac window, choose **Settings → General → Mac app**. The launcher saves menu and sleep choices in your macOS preferences for this workspace. These controls stay out of browser sessions, phone access and workspace exports.

- **Show OpenDawn in the menu bar** starts on. Hide the icon to make room, then use the Dock or **⌘O** in OpenDawn to reopen the window. Closing the window still leaves the app running. Use **⌘Q** to quit.
- **Show your status in the menu bar** starts off. When enabled, the icon shows **Working** during an OpenDawn job or local TextEdit model request and **Ready** otherwise. It drops the label if the service cannot be verified. Hiding the icon also turns status off. OpenDawn checks only its own work. It never checks other apps, calls, keyboard activity or your screen to infer availability.
- **Keep this Mac awake while OpenDawn works** starts off. While work is running, OpenDawn requests a [temporary delay of idle system sleep](https://developer.apple.com/documentation/foundation/processinfo/activityoptions/idlesystemsleepdisabled) for up to two continuous hours. The display can sleep. This may use more battery. The hold ends when work stops, the connection fails, you turn the switch off or you quit. A new interval follows an idle reading. The app never wakes a sleeping Mac, changes energy settings or holds the Mac awake waiting for a scheduled run.
- **Open OpenDawn at login** uses [Apple’s main app registration](https://developer.apple.com/documentation/servicemanagement/smappservice/mainapp). The packaged app asks you to confirm adding or removing it. The switch shows the current macOS result. If [approval is required](https://developer.apple.com/documentation/servicemanagement/smappservice/status-swift.enum/requiresapproval), choose **Open Login Items…** to approve it or **Remove login item** to cancel. No helper or launch agent is installed.

Keep the packaged app in a stable folder before enabling login. The developer launcher and temporary copies cannot request registration. If macOS rejects this locally signed build, use **System Settings → General → Login Items** to add or remove the app manually. Check this list again after moving or replacing the app. Login and sleep controls are additional conveniences in OpenDawn.

While either status or sleep prevention is enabled, the launcher verifies its local workspace and checks a single yes-or-no value roughly every four seconds. This continues with the window closed. The activity response contains no task names, message text, timestamps, counts or workspace identifiers. A waiting approval or an upcoming routine does not count as active work.

## Keyboard shortcuts

| Action                                                | Shortcut   |
| ----------------------------------------------------- | ---------- |
| Show or hide the workspace while OpenDawn is active | ⌘\\        |
| Show the workspace                                    | ⌘O         |
| Open in Browser                                       | ⇧⌘O        |
| Talk with OpenDawn                                        | ⌃⌘T        |
| Maximize or restore window width                      | ⇧⌘M        |
| Toggle full screen                                    | ⌃⌘F        |
| Zoom in, zoom out or reset page size                  | ⌘+, ⌘−, ⌘0 |
| Reload the local page                                 | ⌘R         |
| Close the window                                      | ⌘W         |
| Quit OpenDawn                                       | ⌘Q         |

The **Edit** menu provides Undo, Redo, Cut, Copy, Paste, Paste and Match Style, and Select All. The shortcuts apply to the active app. No global keyboard hooks, Accessibility permission or login item are required.

**Quit OpenDawn** stops only the Node and Ollama processes this launcher started. Previously running services stay running. Scheduled work depends on the computer being awake and the workspace server running. Force-quitting the launcher can leave a child process running.

## Attaching files from Finder

Drag a file onto **OpenDawn** in the Dock or use **Open With** in Finder. If the app is missing from the list, choose **Other…**, enable **All Applications** and select **OpenDawn.app** in the project folder. Leave **Always Open With** unchecked. The app uses Apple’s [drop-only handler rank](https://developer.apple.com/library/archive/documentation/General/Reference/InfoPlistKeyReference/Articles/CoreFoundationKeys.html) to leave your default apps alone.

1. Wait for the workspace to open. The Mac window shows the destination conversation, each file name and its size. If a dialog is open or the draft is busy, finish that step and open the files again.
2. Choose **Cancel** to discard the request, or **Attach file** or **Attach files** to copy the files into the current local draft. Check the attachment chips. Use **Remove** on any chip you want to discard.
3. Select **Send** when ready. An online AI provider can receive the attachment contents with the message.

The Finder handoff accepts nonempty TXT, Markdown, CSV, TSV, JSON, HTML, EML, ICS, PDF, DOCX, XLSX, PPTX, PNG, JPEG and WebP files. Use distinct file names. A draft holds up to eight files. The limit is 15 MB per file and 30 MB per Finder batch. Download cloud placeholders locally first. Directories, hidden files, aliases and linked files are excluded.

The launcher checks metadata for files explicitly passed through [AppKit’s open event](<https://developer.apple.com/documentation/appkit/nsapplicationdelegate/application(_:open:)>). Only approval starts reading. The launcher checks file identity and the active draft again before passing names, sizes and bytes to the ordinary attachment flow. Full paths stay in the native process. Switching away from OpenDawn during review cancels it. The app never watches Finder or your folders for new attachments.

## Choosing a local folder

Open **Plugins → Local folder** or **New session → Use a project**. In the Mac window, **Choose folder…** opens a system sheet for one existing directory. **Choose** fills the editable path. **Cancel** keeps the previous text. You can also type the path or paste it from Finder with **⌥⌘C** to copy and **⌘V** to paste. The manual field works in a browser too.

Review the path before continuing. **Connect folder** makes supported files in that directory and its subfolders available to the plugin. **Choose files** opens a [coding session](projects.md) where you select the files to share with your model.

The sheet requires a recent click in the foreground workspace’s main frame. It checks the selected directory’s metadata and returns only its path. The sheet never reads file contents, uploads a directory or stores an access token. The local server checks the path independently when you continue.

## Apple Calendar and Reminders

In the Mac window, choose **Plugins → Apple Calendar** or **Plugins → Apple Reminders**. Select **Connect**, confirm the native sheet and review the macOS permission dialog. Each service has its own permission. Opening the app, browsing the plugin directory and searching unconnected services never request access.

Apple [requires Full Access to read events or reminders](https://developer.apple.com/documentation/eventkit/accessing-the-event-store). Each source starts in read-only mode. It can search titles, times, locations, list names and notes. Connected sources can contribute to briefs and chats, including requests to a hosted model if you selected one. Choose a local model to keep that processing on this Mac.

To create an item, open the connected plugin, allow creation for this session and confirm the named default destination. Review the exact proposal in chat. A second native sheet asks for confirmation in the foreground and expires after 45 seconds. You can add a single Calendar event without invitees or a single Reminder. The chosen destination may sync or be shared with others. Repeating items and reminder completion are unsupported. See [the Apple connector guide](connectors.md#create-a-single-apple-item) for limits and examples.

An unchanged item OpenDawn created in a local calendar or list during this session may also be eligible for a [one-time reschedule or deletion](connectors.md#reschedule-or-delete-one-local-apple-item). Open the item in **Browse sources** to review the exact change. A separate foreground confirmation is required. Existing user records and synced destinations stay read-only for these changes.

Keep OpenDawn running for these sources. Closing the window is fine. A browser sharing this workspace can search connected sources while the app runs. Only the Mac window can initiate consent. Choose **Plugins → My plugins → Disconnect** to stop reading a service. To revoke its system permission too, use **System Settings → Privacy & Security → Calendars** or **Reminders**. Revoking a permission does not erase existing chat history.

The app attaches to a production server started by the launcher or separately in the same workspace. An owner-only file named `.apple-4417.json` in the workspace data directory identifies the private Unix socket and contains a server-specific key. The native client checks the workspace, port, user and socket peer process ID. Both ends authenticate the session with fresh HMAC proofs. The key never travels through WebKit or HTTP. The connector exposes no shell commands, file browser or general-purpose EventKit API. Under long paths, only the socket moves into a private temporary directory. Normal shutdown removes the locator and socket. Treat the Mac account and its local processes as trusted.

If an Apple source appears offline, use **⌘R** in the Mac app. Check that both processes use the same private, owner-only data directory (normally `.data`, mode 0700). When using a custom `OPENDAWN_DATA_DIR`, supply it in the launcher environment as well as the server environment. Finder does not load the server’s `.env` file. If a different checkout, development server or older version owns the port, quit OpenDawn, stop the standalone instance and reopen the current app. The app will never kill a server it didn’t launch.

## Optional completion alerts

Alerts start off. Choose **Settings → Notifications → Get notified** in the Mac window. Confirm the in-app sheet, then review the [macOS notification permission](<https://developer.apple.com/documentation/usernotifications/unusernotificationcenter/requestauthorization(options:completionhandler:)>) if it appears. Launching OpenDawn never requests that permission. Turn off **Get notified** to remove this workspace’s opt-in and clear its delivered alerts.

With OpenDawn running, a completed reply can show a generic banner while the window is hidden, closed or minimized. Click a banner to reopen the conversation or task. The banner says that a reply or review is ready and includes no message text, account or channel name. The app suppresses repeated message IDs and limits bursts to five alerts per ten seconds. System notification preferences, Focus, sleep and web process suspension can delay or suppress banners. Quitting closes the delivery channel.

The notification [WebKit message handler](https://developer.apple.com/documentation/webkit/wkscriptmessagehandlerwithreply) accepts only status, enable, disable and completion requests from the local main frame. It accepts a message UUID and a review flag for completions. The Mac app stores a random opt-in identifier in `.local/mac-build/notifications-enabled` under the private workspace folder. The file is created only after approval. The setting also works when the system previously granted permission to another build of OpenDawn, in which case the in-app confirmation still applies.

## Setup or rebuild

For a movable package, complete the source setup in the [README](../README.md), including the speech model and Playwright shell. Use Xcode Command Line Tools and Node 24.12 or newer on the build Mac. Run these from the checkout root.

```sh
npm run mac:package
npm run mac:check-package
```

The packager downloads [Node 24.24.0](https://nodejs.org/dist/v24.24.0/) once and checks the [published SHA-256](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt) and macOS signature. It installs runtime dependencies from the lockfile into a temporary build, copies the Chromium shell and specific Whisper files, and signs the new app. It verifies the app in a disposable workspace, including PDF round-trip conversion, Office formats, local speech and restart, before replacing the prior package. It excludes home paths, credentials, `.env`, data and Ollama weights. It can retain relative CLI installation paths under the user’s home folder. Use `OPENDAWN_TEST_APP_OLLAMA=1 npm run mac:check-package` for one additional local text generation.

For the lightweight developer launcher, the following steps target macOS 13 or newer. The developer launcher uses the checkout’s `.data`, installed Node and npm dependencies. It can create a shortcut named **OpenDawn.app** if that name is unused. Rebuilding it leaves an existing movable app alone.

```sh
npm run build
scripts/macos/build.sh
".local/mac-build/OpenDawn.app/Contents/MacOS/OpenDawn" --check
```

The first command builds the production web client. The second compiles and ad hoc signs the launcher for this Mac’s architecture. The third checks the recorded paths and production build without showing a window or starting a service.

Rebuild the developer launcher if the project or Node moves. The developer launcher records paths to the project and detected executables. Use **File → Show Project in Finder** to reveal the source folder.

For changes to the web client, run `npm run build` and reload the app. Quit and reopen the launcher to pick up server changes. Recompile the launcher when its Swift code changes. An ad hoc signature can change after a rebuild and macOS may ask for permissions again. If an Apple plugin shows **Permission needed**, choose **Reconnect**. If access is still denied, check **System Settings → Privacy & Security → Reminders** or **Calendars**. Reconnecting starts with read access. Creation requires a separate grant each session.

## Startup and privacy

- The launcher checks `http://127.0.0.1:4417/api/health` for a healthy OpenDawn instance. It reuses an existing instance for this workspace or starts a private Node process. A fresh challenge checks the server against the owner-only locator before opening a window or handing off to the browser. The app also checks again before reading and delivering approved Finder files. A different workspace, unsafe locator, redirect or malformed response stops the handoff. This does not request Calendar or Reminders access.
- The launcher checks `127.0.0.1:11434` for Ollama. When the port is free and the build found Ollama, the launcher can start `ollama serve` on loopback with [Ollama cloud features disabled](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features). It never pulls a model. An existing Ollama instance keeps its own settings. You can use another configured provider without Ollama.
- The native window retains one WebKit view across closes and reopens. Its [in-memory website store](<https://developer.apple.com/documentation/webkit/wkwebsitedatastore/nonpersistent()>) is discarded when the app quits. Workspace settings, conversations, saved email drafts and connections persist in the workspace’s data directory. Save in-progress edits before quitting.
- The web view accepts the local app routes on exactly `http://127.0.0.1:4417`. Only blank or inline documents can load as preview subframes. The launcher blocks file URLs, unexpected popups and automatic external navigations. Clicking an ordinary external web link opens it in the default browser. Web content has no native shell command or general-purpose file access.
- Google sign-in requires a separate confirmation before handing the local app’s authorization request to your default browser. [Google’s desktop OAuth guide](https://developers.google.com/identity/protocols/oauth2/native-app#disallowed_useragent) documents browser-based authorization and restrictions on embedded sign-in. After consent, the browser returns to the loopback callback. The workspace refreshes connected accounts in both windows.
- **View → Talk with OpenDawn** opens [voice chat](voice.md) with the microphone off. Starting a call or dictation in the active Mac window can request microphone access. Camera access is blocked. Hiding, covering or minimizing the window pauses the call and cancels dictation. Silence or mute for 90 seconds ends a call, as does one hour of elapsed time. Computer or display sleep also ends the call.
- The native upload picker accepts regular, nonempty files up to 15 MB each. It rejects folders, symbolic links and aliases. The native download handler accepts local attachments, exports, generated files and same-origin blob URLs for supported document, media and text formats. It uses a Save panel and requires a **new file name** with the original extension, consistent with [WebKit’s download destination requirements](<https://developer.apple.com/documentation/webkit/wkdownloaddelegate/download(_:decidedestinationusing:suggestedfilename:completionhandler:)>). It never opens a saved file automatically. Review generated HTML or SVG before opening it.
- The launcher installs no background service. Its own health checks use loopback. The workspace can contact configured hosted providers, remote connectors and approved sites. Choose a local model and local folders for offline work.
- Finder launches do not source your shell profiles. The server reads the workspace’s optional `.env` file. The launcher always uses port 4417. For another port, run the server from a terminal and visit that instance directly.

If the server cannot start, check that a different copy is not using port 4417. For developer startup output run `npm start` in the project directory. For the package, run the embedded service in its workspace from Terminal. Stop it with Control-C before moving the app. The launcher never searches for or kills processes by name or port.

```sh
app="$PWD/OpenDawn.app/Contents"
mkdir -p -m 700 "$HOME/Library/Application Support/OpenDawn"
cd "$HOME/Library/Application Support/OpenDawn" && \
  "$app/Helpers/node" "$app/Resources/Workspace/server/main.ts" --packaged --port 4417
```

## Headless checks

`npm run mac:web-test` exercises the production client and a disposable local server inside macOS WebKit. The test simulates declining and approving a Finder attachment, rejects a replay and removes the attachment before sending the test message. It uses a detached view and never displays a window or requests permissions. See [Native web view verification](native-web-test.md) for the full checks and limitations.

`scripts/macos/test.sh` type-checks the AppKit and WebKit code and runs Foundation-only tests for local navigation, external links, Google callback and scope validation, upload and download restrictions, symbolic links and existing destinations. Synthetic folder requests cover trusted gestures, cancellation, stale pages, invalid selections and directory paths with spaces and Unicode. The script starts temporary loopback fixtures and the actual Node backend with isolated data on an ephemeral port. It checks cold start, reuse, invalid health responses, redirect rejection, startup cancellation and owned-process shutdown.

Mac preference tests simulate clicks, login registration, pending approval, cancellation, a failed registration, external changes, work starting and stopping, the two-hour cap and quitting. The headless fixture has no Service Management dependency and never changes a real login item or power setting. Browser tests use a fake bridge and the native gesture script. Live menu-bar appearance, login registration and sleep behavior require an interactive Mac test.

A synthetic notification service checks opt-in, cancellation, permission revocation, dismissal, deduplication, rate limiting and click targeting. Synthetic Apple services exercise the authenticated socket with the isolated backend, separate consent, rejected requests, reattachment, signed details, date filtering, optional creation, stale grants, destination changes and disconnect. Voice fixtures exercise the native foreground and origin checks. The headless test binary has no EventKit or AppKit dependency. It never requests macOS permissions, sends real alerts, starts a real Ollama service, opens windows or completes third-party sign-in. Window appearance, menu shortcuts, browser handoff, native file panels, live EventKit reads and writes, actual notification delivery and interactive voice permissions still require a manual launch.
