# Share a tab

If a reference is visible in your own browser, you can bring a short passage into OpenDawn. This works for a page you opened while signed in, provided you’re allowed to share the selected material. Stay in control of the site. OpenDawn receives a copy of the text you approve and has no access to your account.

## Paste a passage

1. Choose **Add to chat → Share a tab → Paste text**. For a plan, open **Choose web sources → Share a tab**. If the comparison view opened first, return to search.
2. Enter a public HTTP or HTTPS site address, a short page title and up to 2,600 characters of text. OpenDawn keeps the site only. For example, `https://studio.example.org/notes/blue?view=week#schedule` becomes `https://studio.example.org/`.
3. Choose **Review selection**. Read the source, excerpt and request. Use **Edit selection** to remove details, or close to discard.
4. Check the named model or models. If a hosted provider is selected, you must separately agree to send this material online. Choose **Send to chat** or **Use in plan** to proceed.

## Use the optional Chrome or Edge extension

Open **Share a tab → From extension → Get the extension**. Choose **Download extension**. Unzip `OpenDawn-Share.zip` and keep its folder. A checkout also contains the same files in [browser-extension](../browser-extension).

In [Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world) open `chrome://extensions`. In [Edge](https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/getting-started/extension-sideloading) open `edge://extensions`. Enable Developer mode if your organization permits it, choose **Load unpacked** and select the folder containing `manifest.json`. Use the browser’s extension manager to disable or remove it when finished. To update, replace the unpacked files from the new download and reload the extension.

1. Select a passage that fits in the visible part of the page. Open **OpenDawn · Share a selection** from the extensions menu. The popup waits for **Review selection** before it reads the active tab.
2. Optionally enable **Look for visible link labels** first. The extension can offer up to six labels, each at most 70 characters. Choose the ones to include. Their destinations stay on the original page.
3. Check the title, site and text. Remove names, confidential information and anything you don’t intend to share. Choose **Copy selection** or **Save file**. Both contain plain JSON. Treat the result as a private copy.
4. In OpenDawn, paste into **Selection from extension** or choose `opendawn-selection.json` using **Choose selection file**. Review again. Optional labels start unchecked in OpenDawn. Check only those the model should receive and confirm as above. Clear your clipboard and remove saved copies when finished, including cloud-synced copies if applicable.

## What the handoff can read

The unpacked Manifest V3 extension requests only [activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) and [scripting](https://developer.chrome.com/docs/extensions/reference/api/scripting). Opening its toolbar action grants temporary access. A second deliberate click runs a single reader in the active tab’s main frame, in the extension’s isolated world. The reader checks the selection, visible text layout, page title, site origin and optional visible labels. It never follows links or controls the page. The extension has no background process, standing access to sites, clipboard read access, cookie access, account connection or storage. Its [content security policy](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy) blocks network connections.

The reader excludes forms, editable fields, nested frames, hidden and off-screen text and private browser windows. It refuses pages with visible password, verification-code or payment fields. Scrolled, clipped, styled or dynamically rendered passages may need manual selection. Browser-protected pages can block extensions. Use **Paste text** for material you can safely copy.

Only an ordinary public-looking web origin with a standard port is supported. IP addresses, local names and several private or wildcard DNS suffixes are excluded. OpenDawn never resolves this address when importing. A public-looking host is no guarantee that content is public or that the domain name is safe to share. Subdomains are visible. There is no path, query, fragment, text selector, page markup, link destination or tab history in the file. Common URL and credential patterns are rejected in text fields. Detection is limited, and a page can be misleading. Always check the actual output and source.

## Review and retention

- The size limit is 24 KiB for a selection file, 100 characters for the title and 2,600 for the passage. Imported fields are validated in the UI and again by the local server. A saved file has no signature. The prefix **Shared tab selection** identifies the source as user-provided. It does not establish the authenticity of a quotation.
- Opening or editing the import makes no model request. **Review selection** puts the normalized selection in the current workspace’s local memory for up to five minutes. The review has a unique identifier. Approval can select only labels from that review. Source replacements, added fields and unreviewed labels are rejected.
- Final approval creates a single-use reference valid for one minute. Local-only approval excludes hosted recipients. For an online choice, the review records the displayed providers and model names. Editing the request or changing selected labels clears the checkbox. A plan may have an author and a separate reviewer.
- After sending, normal conversation and plan retention applies. Generated answers and saved work can repeat the quoted content. Closing the popup or removing the extension cannot recall an approved submission or remove a saved file.

Only the text and labels you approve become evidence for the current task. You handle navigation, sign-in and changes on the original site.

## Verification

Run `node --test tests/browser-transfer.test.ts tests/browser-extension.test.ts` with Playwright Chromium and WebKit available. The checks use disposable contexts, a fictional site intercepted locally, a simulated toolbar permission and clipboard, the actual popup reader, a Vite client built in memory and the local review API. They also compare the downloaded archive against every unpacked source file. They do not install an extension in a user profile, verify an actual toolbar grant, sign in to an account or contact an external model.

After a production build, `npx playwright test e2e/browser-transfer.spec.ts --workers=1` verifies the installed client download, the composer menu, the actual approval and chat routes, the single checked label and the final source in a disposable workspace with a test model. Set `OPENDAWN_BROWSER=webkit` to check the WebKit client separately.

### Actual Chrome toolbar test

For an opt-in native smoke, use [Playwright’s full Chrome for Testing](https://playwright.dev/docs/chrome-extensions) with a non-root account on a machine that supports Chromium sandboxing. The smaller headless shell cannot host the extension.

```sh
export PLAYWRIGHT_BROWSERS_PATH="$PWD/.local/extension-browser"
npx playwright install --no-shell chromium
OPENDAWN_TEST_TAB_EXTENSION=1 node --test tests/browser-extension-native.test.ts
```

This check installs only the unpacked extension in a temporary profile. It uses [Chrome’s extension action test command](https://developer.chrome.com/blog/debug-extensions-puppeteer-devtools-agents) to grant `activeTab` through the real toolbar flow and review a synthetic page. It runs inside the Chromium sandbox using Playwright’s private debugging pipe and Chrome’s extension test switch. There is no debugging port. External names are blocked and the test page is fulfilled from memory. The test checks the saved file after the original tab changes, closes the browser and removes the profile and download. It leaves the system clipboard alone. This exercises Chromium’s grant and popup. Edge and managed browser policies still need a separate installation check.
