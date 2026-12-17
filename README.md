# OpenDawn

A local personal assistant for conversations, scheduled work and editable files. Give it a goal, choose the sources it can use and review the results in one workspace. It runs on your computer with a local model by default.

[Getting started](#getting-started) · [Choose a model](docs/models.md) · [Mac app](docs/mac.md) · [What works](docs/capabilities.md) · [Screenshots](design-qa.md)

![OpenDawn workspace with a daily brief, sources and tasks](docs/qa/brief.png)

- **Chat and remember.** Keep separate channels, search past conversations and review suggested preferences before saving them.
- **Work through a goal.** Edit a plan, assign a worker and an optional reviewer, pause the work or give new instructions.
- **Make and revise.** Create documents, sheets, slide decks and interactive pages. Inspect versions and export files you can keep.
- **Check in later.** Schedule briefs and reminders, revisit unanswered commitments and prepare messages for approval.
- **Choose what leaves your computer.** Use Ollama or another local server. Hosted model subscriptions and third-party connections are optional.

## Getting started

Use a current Node.js 24 LTS release (24.12 or newer) or Node 26, npm and [Ollama](https://ollama.com/download). Use a non-root account for the sandboxed browser. Commands run from the repository root. The initial downloads require internet access.

```sh
git clone https://github.com/mushhzz/opendawn.git
cd opendawn
npm ci
ollama pull qwen3.5:4b
npx playwright install --only-shell chromium
npm run voice:setup
npm run build
npm run doctor -- --require-local
npm start
```

Start the Ollama app or run `ollama serve` in another terminal first if your model service is stopped. Allow about 4 GB for the default Qwen download. The voice setup step is optional for typing. The browser download enables live browsing, interactive page previews and PDF rendering. The start command listens on [127.0.0.1:4417](http://127.0.0.1:4417/). Stop a terminal-owned instance with Control-C.

To build an independent desktop app on a Mac, install the Xcode Command Line Tools and complete the model, browser and speech downloads above. Stop any separate project server on port 4417 before launching the app.

```sh
npm run mac:package
npm run mac:check-package
open "./OpenDawn.app"
```

The packaged app includes its own Node runtime, speech model, browser engine and document tools. The smaller `npm run mac:build` developer launcher under `.local/mac-build` uses this checkout, its dependencies and its separate workspace. Both launchers are locally signed. Closing the window leaves tasks running. Quitting stops the processes the app launched. A separately started server has its own lifetime. The computer must stay awake for scheduled work.

## First five minutes

1. Open **Everything**. Try “Remember that I prefer concise notes and Australian spelling.” Start a channel for a topic you want to revisit. **⌘K** finds saved work. **⌘,** opens settings.
2. In **Plugins**, open the local inbox or try **Examples** for fictional data. Ask “Give me my morning brief.” Open a source reference to check it. Disconnect Examples to stop including those records.
3. Attach [market-sales.csv](examples/market-sales.csv) in chat. Ask “Which market had the highest sales? Quote the row.” Follow with “Build a dashboard for Sales from this CSV, with Region filters.” Click **Run → Run offline** on the page to activate the controls.
4. In **Make**, start from a template or describe a file. Try “Make a four-slide briefing on a community garden launch. Include speaker notes.” Edit the file, add a comment, compare versions and download the one you want.
5. Try “Every Friday at 3 pm, list what I committed to this week.” Inspect the next run in **Tasks → Scheduled**. Pause or remove it there if it was just a test.

With a local model, ask for related results directly in desktop chat. Try “Compare two workshops for 40 people. A has 32 seats at $49 each. B has 45 seats at $56 each. Make two slides and draft an email to robin@example.org.” A self-contained job can start inline and leave the email unsent for review. Use **Add to chat → Start a goal** or type `/goal` to review the steps first, choose sources or assign a reviewer. [Follow the worked example](docs/goals.md) before using real addresses.

For a research report, try “Research solar eclipses and write a short report.” Open **Search the web**, check the search terms and choose **Select pages**. Review the destinations, read them, then choose which excerpts to share. **Document** saves a report in Make with its sources.

For a local coding project, try “Start a coding session named Garden.” Then try “Tell the Garden coding session to create a single HTML page for a plant diary.” Review the message, its destination and the model. The session shows proposed file changes for separate approval.

Your first run has three starter suggestions. Personal accounts, imported conversations and sample customer data start disconnected. Approving a draft can have a real effect if you enable a live connector. Check the destination and contents.

Open **Plugins → OAuth** or **Settings → Plugins → Connect with OAuth** for the [sign-in directory](docs/mcp.md). You can also add a custom server or import MCP definitions from Claude Code or Codex in **My plugins → Add custom connector**. Some [work services](docs/work-oauth.md) require an app registration.

## Configuration and data

Defaults work without a paid account, API key or cloud database. See [.env.example](.env.example) for optional overrides. Create a private `.env` file in the workspace folder and restart the server. For the movable app that folder is `~/Library/Application Support/OpenDawn`. For `npm start` it is this checkout. `OPENDAWN_NAME` sets the initial display name. Change it later under **Settings → Account**. The default workspace uses the system time zone.

- **Models.** OpenDawn reads model choices and supported effort levels directly from each provider. Use **Test model** to send a fixed test request before saving. Choose Ollama, a loopback OpenAI-compatible server, or an installed Claude Code or Codex CLI under **Settings → Models**. The subscriptions use internet services and their own quotas. Switching to an online provider can send the current conversation, selected files, connected data and relevant history to that service. There is no automatic switch from a local model. [Provider setup and limits](docs/models.md)
- **Offline use.** Use an installed local model and local folders. `OPENDAWN_LOCAL_ONLY=1` disables hosted models and the Stripe lookup. It still allows user-initiated web activity, configured connectors and local services. Keep those disconnected for an offline workspace. A browser extension or another local application can have its own network activity.
- **Storage.** `.data/opendawn.sqlite` holds local work, including messages, attachments and versions. The data directory also contains the inbox, private application files and connector keys. The transcription cache and Mac build are in `.local/`. The database has no separate disk encryption. Protect the OS account and backups. Keep the server bound to loopback on a trusted personal computer.
- **Backup.** Quit the launcher and stop any standalone server before copying the entire data directory to a private location. Keep any separately configured connector key safe. **Settings → Account → Export** downloads readable workspace data. It omits attachment and recording bytes, credentials and the separate index of imported conversations. External project folders and original source files require their own backups. Resetting the workspace removes local records and disconnects plugins. It cannot undo a sent email or an approved file change.

## Guides

| Work | Guide |
| --- | --- |
| Plan a longer job, pick sources, pause and check results | [Goals](docs/goals.md) · [OpenMausBot research](docs/openmausbot.md) |
| Model discovery, local thinking and hosted effort settings | [Models](docs/models.md) · [Provider harness research](docs/t3code.md) |
| Remember a preference, verify the source or forget it | [Memory and privacy](docs/memory.md) |
| Mail and calendar restrictions | [Rules](docs/rules.md) |
| Tasks, quiet hours, morning briefs and follow-ups | [Routines](docs/routines.md) · [Event watches](docs/watches.md) · [Inbox coverage](docs/mail-coverage.md) · [Research and model tests](docs/proactive-research.md) |
| Client priorities, connected searches and reusable work | [Work memory](docs/work-memory.md) · [Compare across apps](docs/chat-tools.md) · [Workflows](docs/workflows.md) |
| Running away from the desk | [Private Linux host](docs/linux.md) · [Phone access, alerts and single email reviews](docs/companion.md) |
| Tables, dashboards, exact edits and generated pages | [Make](docs/make.md) |
| Word, Excel, PowerPoint, PDF and editable imports | [File formats](docs/files.md) |
| Projects, scratch sessions and reviewing diffs | [Local coding](docs/projects.md) |
| Folders, Gmail, Calendar, Drive, Apple services and MCP | [Connectors](docs/connectors.md) |
| GitHub, Slack, Notion, Microsoft 365, HubSpot and Calendly | [Work connections](docs/work-connections.md) |
| Triage, reversible decisions and separate mail permissions | [Inbox](docs/inbox.md) |
| CSV, optional Stripe reads and unsent reminders | [Invoices](docs/invoices.md) |
| Import selected Claude, ChatGPT and OpenDawn conversations | [Past chats](docs/past-chats.md) |
| Public web sources, page control and references | [Web search](docs/web-search.md) · [Browser](docs/browser.md) · [Share from Chrome](docs/browser-extension.md) |
| Private, offline HTML interaction | [Preview](docs/preview.md) |
| Voice messages, English dictation, calls and device voices | [Voice](docs/voice.md) |
| Menu bar, login, power, TextEdit and Apple apps | [Mac app](docs/mac.md) · [TextEdit](docs/mac-tools.md) |
| A phone browser and an always-on host | [Pair a phone](docs/companion.md) · [Linux](docs/linux.md) |

## Development and verification

`npm run dev` runs the development server on port 4418 using `.local/dev`. It is separate from the production workspace unless you explicitly set `OPENDAWN_DATA_DIR`. Run `npx playwright install webkit` before browser testing. The automated tests use disposable workspaces and synthetic data.

| Command | Coverage |
| --- | --- |
| `npm run check` | Strict TypeScript for client, service, test fixtures and browser tests |
| `npm run verify` | Build, offline tests, Chromium and WebKit end-to-end checks, rendered screens and axe |
| `npm run test:local` | Offline tests plus live local goals, text, image, speech, file and assistant flows with the installed models |
| `OPENDAWN_TEST_AGENT_MODEL='your-local-model' npm run test:assistant` | After a build, run the chat, tool, inbox, memory, file and draft tests sequentially on a named model at your local OpenAI-compatible endpoint. Uses disposable accounts and workspaces. |
| `OPENDAWN_TEST_AGENT_MODEL='your-local-model' node --env-file-if-exists=.env --test tests/agent-live.test.ts` | Test chat task edits, schedule safety, first-connection triage, isolated drafts and cross-service searches with a named local model and simulated accounts. |
| `OPENDAWN_TEST_WEB=1 npm run test:local` | Also exercise the explicitly approved public example.com research flow |
| `OPENDAWN_TEST_RESEARCH=1 node --test tests/research-search-live.test.ts` | Review Wikipedia search excerpts and create a report through local Qwen |
| `npm run mac:test` | Swift type checks and isolated process, permission and data bridge tests |
| `npm run mac:check-package` | Exercise the movable bundle in an empty profile, including local speech, browser exports and restart |
| `npm run mac:web-test` | [Production client in a detached real WKWebView](docs/native-web-test.md) |
| `npm run doctor -- --require-local` | Dependencies, build assets, speech cache, browser and local model availability |

Application code lives in `src/`, shared contracts and spreadsheet calculations in `shared/`, and the Node service and worker in `server/`. The client streams changes over server-sent events. SQLite stores queued work and revision history. The production server serves the built client itself. No container, hosted database, separate scheduler or external frontend service is required.

## Project notes

OpenDawn is a single-user application for a trusted machine. It does not include a shared authentication service or a hosted task runner. [Review the limits](docs/capabilities.md#boundaries) before exposing the software to sensitive data. The repository contains the source and build tools. Install model weights, browser binaries, language runtimes and optional platform components separately.

Interface icons use [Phosphor](https://phosphoricons.com/). Inter and Source Serif 4 come from [Fontsource](https://fontsource.org/). Third-party packages and external services have their own licenses and terms. The OpenDawn mark and product illustrations are original artwork for this project.
