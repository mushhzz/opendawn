# OpenDawn in use

These are production client screenshots from temporary workspaces with synthetic messages, accounts and documents. The sample model list illustrates how the controls behave. Your provider determines the actual choices.

## Start the day

The daily brief links each item to its source. You can ask for meeting preparation, open the corresponding task or review a draft.

![Daily brief with a meeting and a proposed task](docs/qa/brief.png)

[New workspace](docs/qa/home.png) · [Dark theme](docs/qa/home-dark.png) · [Plugins](docs/qa/plugins.png) · [Privacy settings](docs/qa/privacy.png) · [A follow-up](docs/qa/follow-up.png)

## Complete a goal

Review the plan, select a working model and decide whether to ask another model for a final check. The completed task keeps links to each file and keeps an email pending for your review.

![Completed workshop plan showing a document, draft and check](docs/qa/goal-complete.png)

[Edit the plan](docs/qa/goal-edit.png) · [Choose evidence](docs/qa/goal-sources.png) · [Review a draft](docs/qa/mail-review.png) · [Review an edit from TextEdit](docs/qa/editor-before-after.png)

## Create and edit

![Make template gallery and file creation controls](docs/qa/make.png)

[Slide editor](docs/qa/deck.png) · [Spreadsheet](docs/qa/sheet.png) · [Offline dashboard](docs/qa/dashboard.png) · [Small-screen slide editor](docs/qa/phone-edit-deck.png)

## Switch models

![Example provider and reasoning effort controls in Settings](docs/qa/models.png)

The [model guide](docs/models.md) explains the providers and configuration options. Testing a hosted model requires a separate confirmation.

## Continue on a phone

The main workspace adapts to narrow screens. The [paired phone client](docs/companion.md) has a separate, narrower set of permissions. Its Work tab shows goal progress and approved previews.

| Brief in the main app | Paired phone | Shared sheet |
| --- | --- | --- |
| ![Brief on a narrow screen](docs/qa/phone-brief.png) | ![Work and previews](docs/qa/phone-work.png) | ![Approved spreadsheet preview](docs/qa/phone-sheet.png) |

## How to repeat the checks

Install dependencies and build as described in the [setup guide](README.md#getting-started). Use an unprivileged account with a working browser sandbox.

```sh
npx playwright install chromium webkit
npm run qa:visual -- --axe
npm run test:e2e
npm run test:webkit
```

The visual suite records layout bounds, computed colors, font status, viewport overflow, page exceptions and automated accessibility results in `.local/qa/current/metrics.json`. The release run covered 70 views, including 320-pixel phones, desktop, high-density rendering, light and dark colors and active recording. No horizontal document overflow, browser console errors or automated accessibility violations were reported in that run. The [dashboard tests](tests/dashboard.test.ts) inspect the trusted template separately from its script-restricted preview.

Use `OPENDAWN_GOAL_SHOTS=.local/screens OPENDAWN_GOAL_AXE=1 npx playwright test e2e/goals.spec.ts` to capture the goal flows. The memory, companion, model picker and email tests have equivalent `OPENDAWN_MEMORY_`, `OPENDAWN_COMPANION_`, `OPENDAWN_MODEL_` and `OPENDAWN_MAIL_` switches. Live account catalogs require an additional opt-in.

The [native WebKit test](docs/native-web-test.md) checks a real detached Mac web view, the Finder bridge, streaming updates and navigation. Browser emulation cannot validate a physical phone, device permission dialogs or every assistive technology.

## Artwork

The OpenDawn symbol shows a sunrise over an open book. [The artwork script](scripts/brand-assets.mjs) generates the app icons, hand-drawn wordmark, light and dark avatars and Make illustrations. Run `node scripts/brand-assets.mjs` to regenerate them and the extension icon. Navigation controls use inline SVGs. The interface uses Inter and document previews also use Source Serif 4.
