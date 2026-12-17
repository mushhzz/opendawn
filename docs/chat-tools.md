# Compare connected records in chat

In a regular desktop conversation, name the sources you want OpenDawn to check and ask your question. You can ask for another lookup after a search or compare records from several services.

- “Compare Linear issues to Slack updates and tell me what changed.”
- “Look through GitHub issues in acme/project and Slack #release for signs of a launch delay.”
- “Find GitHub issues about checkout, then open the most relevant one.”
- “Compare Linear issues with my local files in Launch Notes, then open the matching file and tell me who reviewed it.”
- “Find my open Linear issues, then look up the team responsible for the first issue.”
- “Compare Gmail messages with Google Calendar events today.”

If more than one connection matches, include its name, GitHub repository or Slack channel. OpenDawn asks for clarification when it cannot identify a single connection for a requested source. A word inside a quote or URL does not select another service. In “Search Slack for Linear issues”, Linear is a search term.

## What happens during a comparison

OpenDawn checks the connection and its read permissions. The selected model chooses one lookup at a time and sees a limited excerpt of each result before choosing again. It can use an issue key from one service to search recent messages in another. A detail request can open only one of the numbered native records already returned. Each search stays on the selected account and source type.

When you ask to open a matching record, OpenDawn tracks that read separately from the search that found it. If the model stops early, repeats a lookup or returns an unusable call, OpenDawn can ask it to choose again from the remaining work. A local model that replies with a plan can switch to a structured choice on the same model. A plan by itself never runs a tool.

The native readers cover GitHub issues and pull requests, Slack messages, direct Notion pages, HubSpot records, Calendly bookings, Gmail, Google Calendar, Google Drive, Outlook mail and calendar, Apple Calendar and Reminders, and connected local files. Choose “Notion MCP” explicitly to use its tools when the direct Notion reader is connected. See [source permissions and provider limits](connectors.md).

For an [MCP server](mcp.md), check the server, tool and arguments in each review. Only **Allow once** authorizes that exact call. A tool can have side effects even if its name sounds like a search. After a successful call, OpenDawn continues the original question with the result. A second call needs another review. **Later** pauses the request. **Decline** ends that branch. Editing a review lets you approve the changed call separately and ends the original comparison. A change to the model, source access or original request can also stop the comparison.

## Check and follow up

Native citations such as **[1]** open the current source. Expand **[M1]** to read the saved text returned by the first approved tool. A fresh read of a source may differ from the excerpt used in the answer.

If the answer omits references for a service or a nonempty approved result, **Records checked** lists those records separately. These links show what the model saw. Check the records yourself before relying on a specific claim, especially when two sources disagree.

Look for a warning if a service went unchecked, a requested detail could not be opened or an approved tool returned no text. If the model gives only a promise in place of its final answer, OpenDawn asks once more for findings using the existing evidence. You can still open the linked records if it cannot summarize them.

Try “Read the second one”, “What did [M1] say about the release?” or “Compare those with Slack updates.” A direct follow-up can use the previous visible answer in that same conversation. It can reopen a linked native result. Name a service again to authorize a new search there. Starting another topic ends the link.

## Limits and privacy

A comparison can select up to four sources and perform eight lookups, including at most three individually reviewed MCP calls. The model can get up to three narrower attempts to choose missing reads across the whole request. Approval keeps the same limits and call history. Each native search returns up to five records and the answer can link up to fifteen native sources. A follow-up uses at most eight linked native records and three previous MCP results.

The comparison sends the selected model the current request, scoped function definitions, bounded result excerpts and the current lookup history. When you select an online model, those excerpts go to that provider. Use a local model for local processing. The comparison does not load unrelated chat history. It treats tool descriptions and records as untrusted data. Google search terms must come from your own message because those queries go to Google. A proposed MCP lookup may include a record identifier from another result. Review the exact arguments before allowing it.

Chat retains source excerpts and approval receipts as workspace data. The continuation stores references to those records. It cannot use a previous approval to run the tool again. Native lookups cannot send messages, change records, save tasks or run background work. Existing standalone searches, Slack message reviews, task commands and coding-session handoffs keep their own controls.
