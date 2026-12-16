# Local browser

Already have the page open in your own browser? [Share a tab](browser-extension.md) brings a selected passage into chat or a plan. You can paste text directly or use the optional local Chrome and Edge extension. The isolated browser below stays separate from your signed-in session.

The local server opens one isolated, sandboxed Chromium process on demand. Install the matching binary in the same user account as the server.

```sh
npx playwright install --only-shell chromium
```

Use a non-root account with Chromium sandbox support. If the matching headless shell is missing, the launcher tries Playwright’s full Chromium and then installed Google Chrome. Each uses a fresh temporary profile. A sandbox failure stops launch. The isolated process exits when you end the session, approve a replacement site, or stop the server. Sessions also expire after ten minutes without interaction or thirty minutes in total. Polling the preview does not reset those limits.

## Try it

1. Ask OpenDawn to read a public URL, for example `https://example.com/`. Review the link and approve the visit.
2. Open the live card to watch the page or choose **Take control**. While you have control, the model cannot read the page. The main chat card hides the preview.
3. Click in the live view, type, paste or scroll. Escape releases keyboard focus. The toolbar lets you change the address, navigate back and forward, reload, or switch between phone and desktop widths. On touchscreens select a page field, then use the keyboard icon to enter text.
4. Before choosing **Hand back**, finish or clear sensitive forms. The selected model can receive visible page text, the page title, and public links. Choosing a remote model can send that material off your machine. To leave privately, choose **End session** and confirm.

The browser does not make your browsing anonymous. A website can see your network address, requests, and anything you submit. Local browser traffic to the site is separate from model traffic. A normal link may change state on some websites, so review the actual destination before approving a visit. Prefer HTTPS.

## Ask for the next link

Use **Help me navigate** in the live browser while OpenDawn has control. This can find links added by JavaScript that the static comparison reader missed.

1. Enter a short public topic such as “pricing” or “product documentation”. Leave out personal or confidential information.
2. By default OpenDawn matches keywords locally. To ask a model, turn on **Use local Ollama**. Select **Suggest next step**. This does not open any of the links.
3. Check the proposed label, full address and explanation. **Back** discards the proposal. **Open page** authorizes a single read and replaces the current tab only after a successful load. A failed read leaves the previous page in place.
4. Review the updated live view. Ask again for another step, use **Take control** to scroll or inspect it yourself, or select **End browser session** in the header and confirm. **Stop** interrupts matching or loading. Requests already delivered to a server cannot be recalled.

Each suggestion is for a visible link in the current viewport on the same public HTTPS origin. The reader ignores links in forms, cross-site addresses, query strings, fragments, downloads and likely account or action links. It declines pages with visible password or payment fields and turns off suggestions after keyboard input on the site. A filter cannot recognize every sensitive page. Use this on public pages only.

The optional [Ollama structured response](https://docs.ollama.com/capabilities/structured-outputs) selects an opaque identifier from a list. Only the topic, eligible visible labels and temporary identifiers enter the model prompt. It receives no addresses, page body, browser images, form values, workspace content or previous messages. The local connector uses its preferred installed Ollama model and rejects Ollama cloud aliases. If no usable choice returns, OpenDawn tries keyword matching. Choosing a link never sends a chat message. Handing the browser back after manual control follows the normal chat model settings.

The server keeps a [reference to the rendered links](https://playwright.dev/docs/api/class-jshandle) for up to two minutes. Opening requires the same session, control state, page revision, URL, visible link elements, labels and destinations. A changed tab or a replaced link needs fresh review. The model cannot provide its own address, script, click coordinates or browser commands. Taking control, requesting a different suggestion or ending the session invalidates the old one.

### What opens

OpenDawn fetches the exact approved address with a checked, cookie-free HTTPS GET. It displays the result in a fresh [offline Chromium context](https://playwright.dev/docs/api/class-browsercontext#browser-context-set-offline) and may also fetch up to 16 same-origin JavaScript or CSS files through the same checked transport. The site sees your IP address and the requested paths. Each response is limited to 2 MiB, with an 8 MiB budget for the whole view. It rejects server redirects, attachments and compressed responses. The browser does not click the original element or run its click handler.

The read-only copy can render JavaScript that ships with the page. Live data requests, external images, embedded pages, cross-origin resources and form submissions are blocked. Some sites will look incomplete or display no useful content. Cookies and history from the previous tab are discarded on replacement. To resume ordinary interactive browsing, take control and explicitly reload the page or type another address.

## Compare several sites

For a goal such as comparing five services, use **Search the web → Compare sites**. You can look up names, choose public addresses and authorize a constrained reading plan. The local reader can follow one matching link per starting page, then show you the exact evidence before sending it to your model. The [comparison guide](web-search.md#compare-sites-or-gather-evidence-for-a-plan) explains the scopes and limits.

**Take control** in a comparison lets you decide the order of the remaining reads and skip unwanted steps. **Hand back** resumes automatic navigation. **Stop and review** keeps completed results. The reader works with static documents and shares no cookies with the interactive browser. For a site that needs a click or a form, start a separate interactive visit and review the destination first.

## Explore links

This local research workflow keeps the original page in place. It works while OpenDawn has the browser. You decide which pages to visit and which results the model can use.

1. Choose **Explore links**. Expand **Read current page text** for a text alternative to the browser image. Larger lists have a local filter. Opening the list or typing in the filter does not fetch linked pages.
2. Check up to three links, then choose **Review links**. Check the full HTTPS addresses, even when the labels look familiar. **Edit selection** returns to the list. **Visit** requests each selected page once in the order shown.
3. Inspect **Read excerpt** for the original page and each successful result. Uncheck any linked result to exclude it. **Share with OpenDawn** sends the original excerpt, selected excerpts, their titles and addresses to the configured model for comparison and citation. A remote model receives that material off-device.
4. Expand the source count on the resulting chat card to copy a cited address. The card keeps the selected source titles and URLs after the browser closes.

**Cancel**, **Back to page**, Escape or closing the panel discards the pending group. Taking control also cancels pending research and clears the browser’s last shared group. Cancellation stops remaining visits and attempts to interrupt a current request. It cannot recall a request that reached a site. Already delivered model context and saved messages are unaffected.

### Research limits

- The picker examines rendered main-page anchors and lists at most 40 distinct eligible destinations. It excludes query strings, form links, downloads, obvious account or action paths, many opaque identifiers and non-HTTPS addresses. Fragments are removed. These rules intentionally skip some harmless pages. They cannot determine every site’s behavior or detect every private path.
- The local API accepts one-use selection keys from the active page. It rechecks the selected labels and destinations before visiting. A changed page, stale key, duplicate selection or expired session requires another review.
- Each linked page uses one direct HTTPS GET to a checked public IP, with the original host for TLS verification. This separate reader supplies no cookies, sign-in state, referrer or tracking parameters. It follows no redirects and accepts uncompressed HTML or text up to 2 MiB per response. It skips downloads and reports unreadable pages individually.
- A fresh offline Chromium context renders each response. Page scripts, forms, external assets and secondary navigation are blocked. The result can differ from the original site, especially for pages that rely on JavaScript or external styles. Each excerpt is limited to 5,000 characters. The original page contributes at most 2,000 characters, including any link labels already visible in that text.
- The browser keeps the latest approved group in memory until replacement, takeover or session expiry. While a new group awaits approval, its text is unavailable to the model. Inspect excerpts for sensitive material, misleading page content and unsupported claims before relying on citations.

## Boundaries

- Each approved starting URL opens a clean session. The model can receive a public-page reading or explicitly shared research excerpts. Clicks, typing, submissions and live navigation are manual controls, and are unavailable as AI tools. A new task cannot reuse an active manual session.
- A reading contains up to 14,000 characters of rendered main-document text and up to 40 links. The extractor skips ordinary form values and editable nodes, and strips query strings and fragments from result URLs. It cannot detect sensitive information shown as ordinary text, copied into other parts of a page, or placed in paths or titles. Pages are untrusted inputs.
- Browser frames are JPEGs generated on demand for the local UI. The browser module does not record them or send them to models. The app can keep the original request, approved destination, message and generated summary. Chromium discards its temporary session data when it exits.
- The live tab’s loopback-only authenticated proxy checks DNS answers before connecting to a specific public IP. IP literals, local names, private addresses, non-default ports and non-web schemes are refused. HTTP only supports reads. HTTPS uses Chromium's normal certificate checks. The session has a 100 MiB budget for proxy traffic and research bodies, and a 2,500-request limit.
- The browser announces `OpenDawn-Agent/1.0`. Popups, downloads, service workers, streaming media and WebSockets are restricted. Some sites require those features, reject automated browsers or require human verification. The local browser does not implement hosted VM isolation, saved credentials, 1Password, native OS access or a persistent shopping cart. Actual site changes made manually survive session disposal.

## Verification and references

Run `node --test tests/browser.test.ts tests/browser-guidance.test.ts`. The tests use public-looking synthetic URLs with in-memory responses, a real sandboxed browser process and Chromium and WebKit clients for the React panel. Research tests substitute DNS and HTTPS responses. Navigation tests exercise a loopback Ollama fixture, stale links, rejected redirects, cancellation, cookie isolation, JavaScript rendering, resource limits, keyboard use and a 288-pixel viewport. Set `OPENDAWN_WEB_AXE=1` for additional accessibility checks and `OPENDAWN_WEB_CAPTURE=1` for screenshots under `.local/qa/webguide/`. Chromium integration tests skip under root. Run them as a normal user for coverage.

Unattended navigation is limited to approved public documents and specific linked paths. Switch to manual control before exploring elsewhere.

The transport uses [Chromium’s proxy behavior](https://chromium.googlesource.com/chromium/src/+/HEAD/net/docs/proxy.md), [Playwright’s context controls](https://playwright.dev/docs/api/class-browsercontext) and the [IPv4](https://www.iana.org/assignments/iana-ipv4-special-registry/) and [IPv6](https://www.iana.org/assignments/iana-ipv6-special-registry/) special-purpose address registries. It is not a separate network or machine sandbox.

## Turn a page into a file

Try “Create a short report from https://example.com/”. Inspect the destination and approve that page to start. The selected model receives visible text, then the result opens in Make. Documents include a Sources section. The file’s **Sources** control preserves the titles and addresses supplied by the browser independently of model-generated prose. Stored file references omit query strings and fragments, so some deep links may reopen at a more general address. The original chat and visit approval can retain the full address.

Use **Add to chat → Search the web** to [find a source first](web-search.md). Choosing a result creates a separate browser review. Search results alone never authorize a visit.

The standard browser and preview tests use isolated fixtures. To verify the full local model and public-page workflow with disposable data, run `OPENDAWN_LOCAL_ONLY=1 OPENDAWN_TEST_WEB=1 node --test tests/research-live.test.ts` after a production build. This deliberately visits the IANA example domain.
