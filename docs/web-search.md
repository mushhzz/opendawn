# Search the web

For an excerpt you already have, choose [Share a tab](browser-extension.md). You can bring in selected text from a signed-in page using a manual paste or the optional Chrome and Edge extension. Review the passage and model before sending. OpenDawn labels this as user-supplied evidence and makes no request to the site.

Choose **Search the web** from the composer menu or a research suggestion. Review the terms and source, then press **Search** or Enter. Opening the dialog, typing, and switching sources send no search requests. Each search contacts only the chosen provider. That provider can see the terms and network information such as the connection’s IP address. Leave sensitive details out of queries.

Use **Cancel** to stop waiting or Escape to close the dialog. Changing the source or editing the terms clears previous results and cancels pending work. A request already delivered to a provider cannot be recalled. Use ↓ from the terms to move to the first result, ↑ and ↓ to navigate, Home and End to jump, and Enter to choose.

Choosing a result puts its URL and your request in chat for visit approval. The request then follows normal chat history and model settings. Review the full address before approving. Result titles and snippets are untrusted previews. For a citation, read the page and verify the final URL and supporting text. The [isolated browser](browser.md) can also explore selected links.

## Compare sites or gather evidence for a plan

Use **Search the web → Compare sites** for a question such as “Compare these five products on price, billing period and features.” You can collect starting addresses from more than one search. A plan with a web step can open the same review with public addresses already filled in. Opening the review makes no page requests.

1. Enter up to six distinct HTTPS addresses, one per line. You can omit the scheme. For example, enter a product homepage or paste its pricing page directly. If you already searched, use the **+** beside a result to add it. During a plan, selecting an eligible search result adds its address instead of opening a separate browser.
2. If you have company names, choose **Find by name**. Enter one name per line. Select **Review searches**, check the terms and provider, then start the search. Only the listed terms go to the search provider. **Stop search** preserves finished matches. Check the displayed addresses carefully, select any you want and add them. No suggested site has been opened at this point.
3. **Only listed pages** is the default. For a related page on each site, choose **Pricing and plans**, **Product features** or **Company background**. Select **Review sites** to see each starting address and the allowed paths. **Start reading** authorizes that list for this run.
4. Follow the progress in the dialog. **Take control** pauses after the active request. Inspect a short quote from each completed page, then choose **Read** or **Skip** for any pending page, including a discovered link. **Hand back** resumes the remaining queue in display order. **Stop and review** interrupts the active read and keeps completed excerpts. Closing the dialog or pressing Escape discards the run. A request that already reached a site cannot be recalled.
5. Review the evidence and optionally expand **Full excerpt**. Select up to six excerpts. All start unchecked. Select one pricing page per competitor for a direct comparison. In ordinary chat, edit the request, choose the output and select **Send**. For a plan, check the displayed goal and use the selected excerpts in that plan. Only the checked excerpts, titles and addresses go into the web evidence for the model. A plan can also include other approved inputs.

The comparison reader works while the dialog remains open. Each starting page can add one link, only if an actual anchor matches the displayed path on the exact same HTTPS host. The reader accepts either spelling of a trailing slash. It prioritizes the paths in the order shown, skips repeated destinations and follows no further links. A starting page already on a matching path stays on that page. For example, the pricing focus considers `/pricing`, `/plans`, `/prices` and `/pricing-plans`. A page linking to another domain, a localized path or a query string requires a separate direct selection when eligible.

The reader can inspect up to twelve pages. Each uses a separate checked HTTPS request with the same network and document limits as the three-page flow below. A page with only static navigation can supply a permitted link but cannot itself be shared as evidence. No model chooses links or sees unselected website text. Static extraction can miss a price rendered by JavaScript or show another amount first. A currency match helps position the excerpt. It cannot determine which plan, discount, country or billing period applies. Verify the actual page before relying on the comparison.

### Looking up names

**Wikidata** is the default in **Find by name**. It uses the [Wikibase API](https://www.mediawiki.org/wiki/Wikibase/API) to match each name, then requests only the [website property](https://www.wikidata.org/wiki/Property:P856) for the selected item ID. It filters out entries marked deprecated or given an end date. A directory can be incomplete, out of date or ambiguous. Check the item description and domain. A direct address is often more reliable for products with common names.

**Wikipedia** returns reference articles. **SearXNG** searches more widely if you have configured it. Each lookup shows at most three eligible new matches. The dialog handles up to six searches in order with a pause between them, and stops on provider errors. It never silently switches providers. Internet searches can reveal terms and network information. Leave client names and other sensitive details out unless you intend to share them.

## Read several pages together

For a research brief, start a Wikipedia or SearXNG search and choose **Select pages**. This option appears when the search returns at least one eligible public page. Crossref DOI links stay on the individual visit path because they normally redirect to a publisher.

1. Select one to three pages. **Review pages** lists the exact addresses and makes no page requests. Check them, then choose **Read pages**. Each destination can see your connection’s IP address and the requested path.
2. Inspect the excerpts. Select the ones you want to share. Each starts unchecked. A failed page shows a reason and cannot be shared. No browser window or signed-in session is needed.
3. Edit **Your request**. When you started from a research suggestion, this field keeps the original question, including instructions you left out of the public search terms. Choose **Auto**, **Reply in chat**, **Document** or **Slides**.
4. Choose **Send**. The selected model receives your request and only the checked excerpts, page titles and URLs from this search. An online model can receive that material. The reply displays the selected sources with copyable URLs. Check the source text before relying on the answer.

Use Tab to move between controls, Space to toggle a checkbox, and Enter on a button to activate it. On Macs that skip controls with Tab, use Option-Tab. **Back** lets you revise destinations before reading. **Cancel reading**, **Back to search** after reading, or Escape discards the staged selection. A request already sent cannot be recalled. To read another set of pages, search again.

### Reviewing the result

For a research document, OpenDawn numbers the source list and links valid inline citation numbers to the corresponding selected page. The model sees the selected excerpts, your request and standing instructions. The search flow skips previous chat turns, saved memories and connected source lookups. A completed document retains its source titles and URLs. The app clears the temporary reading from the job when it finishes, fails or is stopped. A saved answer can still contain passages from the selected pages.

OpenDawn compares figures with the request and supplied excerpts, checks reference numbers and looks for an explicit word limit. For a document with an issue, local Ollama can produce one further draft. Remaining issues appear in the message and the file’s Sources panel. A matching number alone cannot verify what it means. Check the original pages for context, dates and scope. Choose **Search again** to review a new selection.

### What the read-only flow can retrieve

The reader makes one HTTPS GET per approved page, one at a time. It checks every DNS answer, connects only to a checked public address, and verifies TLS for the approved hostname. It supplies no account cookies or credentials. It skips redirects, attachments, links with query strings, likely action links and unsupported content types. It runs no scripts and loads no images. Only the comparison flow can follow a link within a chosen scope. If a site requires interaction, use the individual visit path and review the address again.

Each page has a nine-second deadline and a 2 MiB limit. A single batch can run at a time, with up to twelve page attempts per minute. The preview shows up to 3,200 characters from each uncompressed HTML or plain-text response. Static text extraction can miss content or include unrelated text. The excerpt is untrusted, and a page can change after reading.

## Sources

- **Wikipedia** searches English article titles and content through the [MediaWiki REST API](https://www.mediawiki.org/wiki/API:REST_API/Reference#Search_pages). Wikimedia receives the terms. OpenDawn identifies itself in the [User-Agent header](https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy).
- **Crossref** searches publication metadata through its [public REST API](https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication/). Results can show a journal, publisher, and year. DOI links may redirect to publishers. Access to the full article can vary.
- **SearXNG** is optional for general web search. It uses your own [SearXNG search API](https://docs.searxng.org/dev/search_api.html). Your instance and its configured engines may receive or retain terms. OpenDawn has no built-in broad web index.

Wikipedia and Crossref require no account. All sources require connectivity to the selected service. No API keys, paid requests, browser cookies, tracking pixels, or automatic fallback providers are used.

## Optional local SearXNG

Use an instance you control. Enable `json` in [the service's search formats](https://docs.searxng.org/admin/settings/settings_search.html), keeping other formats you need. For example, merge this into its existing configuration.

```yaml
search:
  formats: [html, json]
```

After applying the service configuration, start OpenDawn with the address in its environment.

```sh
OPENDAWN_SEARXNG_URL=http://127.0.0.1:8080 npm run dev
```

Use the actual port between 1024 and 65535, distinct from OpenDawn’s port. The service must be on HTTP loopback at `127.0.0.1` without credentials, a path, or parameters. OpenDawn posts the terms to `/search` with general categories, moderate SafeSearch, and JSON output. Engine support varies. Only ordinary HTTPS page addresses that pass the browser’s research filter appear. This can exclude useful results with query strings, downloads, or account-related paths.

## Limits and privacy

The dialog sends a same-origin JSON POST to `/api/web-search` with only `provider` and `query`. The local `X-OpenDawn-Research` header asks for temporary result keys. The server accepts up to 240 characters and returns up to eight matches. Public API requests use fixed HTTPS destinations and checked DNS addresses. Provider redirects, malformed JSON and responses over 1 MiB are rejected. No result page or thumbnail is prefetched.

The local server handles one search at a time, waits at least a second between searches per provider and respects provider rate limits. It stops waiting after ten seconds without retrying. The search dialog has no persistent search history or query logs.

The local server remembers up to eight selections in memory. Search result keys and comparison previews expire after five minutes. Once reading ends, you have another five minutes to review the excerpts. The comparison preview endpoint receives addresses and a focus. Subsequent reading, skipping and sharing use server-issued keys. Each step also needs the current plan revision. Sharing replaces the staged data with a one-use reference to the selected pages, valid for 60 seconds. Closing the dialog requests local cleanup. Resetting or shutting down the workspace invalidates pending references. Once sent, the selected excerpts enter the local job while it runs. Your request, reply, source references and resulting files follow normal workspace history.

Run `node --test 'tests/web-search*.test.ts'` for offline API fixtures and keyboard and narrow-screen checks with Playwright Chromium and WebKit. Set `OPENDAWN_WEB_AXE=1` to scan the comparison flow in Chromium and `OPENDAWN_WEB_CAPTURE=1` to save comparison screenshots under `.local/qa/webcompare/`. After building the app, run `npx playwright test e2e/search-research.spec.ts e2e/comparison.spec.ts` for the full path from chat to selected citations. These checks use synthetic pages and require no running search service.
