# Windowless macOS WebKit check

This optional check runs the production web client in the Mac’s installed `WKWebView`. It requires a non-root macOS graphical login, an installed Swift toolchain with a macOS 14 or newer SDK, the project’s Node dependencies and a production build. It runs locally on the Mac. The script exits with an error if the build or graphical login is missing.

Run from the checkout root. Build first if the client has changed.

```sh
npm run build
scripts/macos/native-web-test.sh
```

The script reports the OS and WebKit versions. A successful run verifies the following steps.

1. The production HTML and its same-origin connection policy load. The sidebar and composer have measurable layout in a detached web view. Eight inline SVG controls must have visible geometry at 18 by 18 pixels.
2. The isolated native receiver stages the approved synthetic file **Finder review.txt** once. Replaying the approval fails. The test removes the attachment and verifies the outgoing message contains no files.
3. The script enters a synthetic message through the composer and clicks Send. The server holds the final fragment until the web view displays the middle fragment. The fixture checks that the production event stream carried a reply frame and SQLite contains the completed response.
4. **Settings → Plugins → Connect with OAuth** opens the OAuth tab. A simulated Google registration puts Gmail, Drive and Calendar in **Direct sign-in**. The check verifies that each hosted service has a labelled button with measurable width and Slack appears under **Requires app registration**. No sign-in starts.
5. The client closes Plugins, switches to Make and returns to the conversation with the final reply intact.
6. The launcher’s URL policy rejects a different loopback port in memory. The live navigation delegate cancels an attempt to open an API endpoint as a document. The original chat stays loaded.

## Isolation and cleanup

The Swift executable uses a prohibited activation policy, creates no window and checks that it stays inactive. The test uses a nonpersistent website data store, a temporary content rule list restricted to one loopback origin and a random per-run client token. Unexpected dialogs, additional windows, authentication challenges, file pickers and media requests fail the test. Notifications, sounds and scheduled work stay disabled.

A private temporary directory holds a snapshot of the production client, a fresh SQLite workspace, the Swift executable and module cache, and WebKit rule files. The wrapper sets temporary `HOME`, `CFFIXED_USER_HOME` and `TMPDIR` values. The harness uses explicit paths for its files because macOS may choose its own temporary location internally. The fixture serves only the client resources, local state and event stream, one synthetic attachment and its removal, one specific synthetic message and a test-only stream continuation. It does not start the desktop launcher, Apple integrations, model discovery or a model process.

Compilation has a 90-second limit. The Swift check has a 32-second deadline and its parent enforces a 45-second process limit. On exit the driver closes the fixture and removes its temporary directory. A timeout reports the last step reached.

The check exercises the installed WebKit engine and the shared navigation policy. It does not check visible window behavior, pixel appearance, actual user gestures, OS permission prompts, model quality or native notification delivery.
