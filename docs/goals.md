# Give OpenDawn a longer job

A goal is one task with an editable plan, several outputs and a final check. Use it when the work depends on the same evidence. The task and its chat card stay in sync, even after closing the browser. Keep the computer and the local service running.

## Ask for the results in chat

With a local model selected, try this in ordinary desktop chat.

> Compare the courtyard and the library for our spring workshop. The courtyard fits everyone and includes lunch. The library is too small. Write a report and draft an email to team@example.org summarizing the recommendation.

OpenDawn can start the work in chat when the message is self-contained and the planner agrees on the requested outputs. Watch the steps, pause or add instructions on the card. The report appears in Make and the email stays in a separate review. Nothing is sent automatically.

This path accepts two to four distinct output types and can include a comparison. It uses only the current message and the results of earlier steps. Requests for independent tasks can still split into separate cards. If the plan adds work, needs other inputs or is uncertain, check the proposed steps first. Use `/goal` to always review the plan or choose sources, guidance and a reviewer before starting.

## Try a comparison without connecting anything

Open **Everything → Add to chat → Start a goal** or paste this in the composer.

> /goal Compare these workshops for a group of 40 people. Workshop A has 32 seats and costs $49 per person. Workshop B has 45 seats and costs $56 per person. Make a two-slide presentation and draft an email to robin@example.org explaining the tradeoff. No need for web access.

1. Choose **Review plan**. Check the order and the instructions for each step. Add an analysis first if it is missing. Leave web and apps off for this example.
2. Use the installed model for the work. Keep the built-in checks, or choose a model to provide a second opinion. Select **Start goal**.
3. Watch the steps finish. The capacity comparison should rule out A for the whole group. Forty places at B cost $2,240. Check those facts in the deck and draft.
4. Open the slides in **Make**. Use **Ask about this work** for a follow-up such as “How many spare seats would we have?” To revise a specific file, name the title or the kind of file.
5. Read the draft in its own review. This example uses a reserved address. Dismiss the draft. Finishing a goal never delivers mail.

For a table example, attach [market-sales.csv](../examples/market-sales.csv). Request a chart of Sales and a dashboard with a Region filter in a single goal. Check **Data** and **Web page** in the plan. Where the requested columns and operations are supported, the host reads the original rows and does the arithmetic. See [Make](make.md) for the interactive preview and export formats.

## Decide what each model gets

The initial planning request uses the model selected in the workspace and the words of your goal. Keep private details out of that first message if you use an online model. A plan can suggest sources. You choose what it can actually read.

| Selection | What happens |
| --- | --- |
| Web | Choose approved [public pages](browser.md), inspect the text, and share up to six excerpts. [Selected tab text](browser-extension.md) can also be used. Search providers and sites receive requests during browsing. |
| Apps | Choose up to six connections and inspect the search terms. OpenDawn gathers up to 12 matching records. An empty query requests recent records. App providers see the queries sent to them. |
| Attachments | Files and images submitted with the goal become working material. Use the page selection control for a long PDF. |
| Rules, memories and skills | Choose up to eight enabled items, 10,000 characters total. The worker and optional reviewer receive the chosen versions. [Checks on actions](rules.md) apply regardless of this selection. |
| Work and check models | Each choice applies to this goal. An online worker or reviewer requires confirmation of where your files, sources, guidance and results may go. A local model can still be configured by its operator to forward requests. |

A plan can have one to seven output steps. Choose an analysis, document, presentation, spreadsheet, whiteboard, visualization, web page, design, animation or email draft. One draft is allowed per goal. Give different instructions to repeated output types. The model cannot add arbitrary tools to the plan. See [provider setup](models.md) for local and subscription options.

## Change course or recover

- **Pause goal** stops the active step. **Add instructions** steers the remaining work. Resume from the last saved step. A completed file stays in Make. Earlier evidence is tied to the saved version, even if you subsequently edit the file.
- **Needs your input** explains a failed or interrupted step. Check the source, model or permissions. Review changed guidance, or continue without it. Reconnect a source only if you intend to use it. A newly created connection cannot silently replace an approved connection.
- The host saves the file and its progress together. A result arriving after a pause, cancellation or change of plan is discarded. A restart can resume local work. Interrupted hosted generation needs another decision. A late or uncertain external action is never submitted automatically.
- A run has a 24-hour window from starting work. The limit is 20 model requests per goal, including planning, retries, corrections and model checks. Calculations and built-in checks can use fewer than the estimate. Expand the request count for the model names and history.
- **Cancel goal** ends the run and clears its working source copies. Check existing results, messages, saved drafts and source references separately. Cancellation does not erase them.

## How to read a check

Built-in checks look for missing or changed files, unresolved steps and possible errors in citations, quantities and source attribution. They cannot prove every claim or assess the taste or quality of a design. Select a reviewer for a separate model request. It gets bounded excerpts and can miss details in long files. A malformed verdict needs attention. A favorable verdict cannot remove a built-in warning.

When both models are local, you can allow one proposed revision of an eligible result. The host checks the candidate again before saving. A failed candidate leaves the original available. If you edited a file in the meantime your newer version wins. A separate model request can use the same model, so the two responses can make the same mistake.

A question in a completed goal’s task thread can use excerpts of its completed analysis and current files. It does not re-fetch the connected accounts, upload the original attachments again or include the draft body from a separate approval. Specific edits create a new file version. An ambiguous request to change several possible targets asks you to name one.

## Implementation and checks

See the [research notes](openmausbot.md), [worker tests](../tests/goals.test.ts), [browser flows](../e2e/goals.spec.ts) and [live examples](../tests/goals-live.test.ts). To run the live jobs against the installed local model with disposable data, run `OPENDAWN_TEST_GOALS=1 node --test tests/goals-live.test.ts`.
