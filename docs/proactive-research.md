# When should a personal assistant speak up?

Reviewed December 16, 2026 UTC. These are public descriptions of product behavior and examples of workflows. They do not reveal the vendors’ private prompts, polling algorithms or ranking thresholds. The engineering choices below are OpenDawn’s.

## Findings

| Source | Documented behavior | Design implication for a local workspace |
| --- | --- | --- |
| OpenAI, [Dots, tasks and memory](https://learn.chatgpt.com/docs/dots/tasks-and-memory) and [Controls](https://learn.chatgpt.com/docs/dots/controls) | A dot can research permitted material between conversations and bring back findings. Assigned work can wake at a time or on a supported event. Research is read-only. Activity shows results and decisions. | Keep observation separate from delivery. Relate new records to work the user can inspect. A suggestion never grants permission to send or write to a connected app. |
| Anthropic, [Get started with Claude Duet](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet) and [Work has a new rhythm](https://claude.com/resources/articles/claude-duet-waitlist-lifted) | Morning priorities, check-ins every few hours, preparation and follow-ups happen alongside user-created routines. Duet tries to wait for a break in conversation. | Use the existing brief and check-in lifecycle. Show a small set of priorities with a path straight into the task. Respect quiet hours and active conversation. |
| Meta, [How We Designed Muse](https://muse.ai/blog/how-we-designed-muse) and [How We Built Safety Into Muse](https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse) | After working in the background Muse weighs whether the result is new or useful enough to interrupt. The user can review activity and adjust how proactive it is. | Make saving useful work and announcing it two different decisions. Keep ordinary findings in Tasks. A quiet check is a legitimate result. |
| SpaceXSI, [Grok Bot for Work](https://grok.com/guides/bot/grok-bot-for-work) and [Pipeline Pulse](https://grok.com/guides/bot/ai-sales-pipeline-management) | The published workflows compare fresh signals with a baseline, link evidence, flag stale next steps and stage changes for review. These are configured examples. | Compare against earlier observations and task state. Prefer recent evidence over old requests. Tie every suggested action to a record the user can open. |

## What we could verify in Duet

In December 2026 we tried fictional projects in a fresh Duet account with no connected services. The account already had a morning brief and five daytime check-ins. Two people waiting on the same print decision became one suggested task. A separate budget promise remained a second task. Asking to save both for later left them unstarted. A follow-up resolved the decision and moved the budget deadline. In a second example, the artwork task retained its identity through a change of deadline and eventual completion.

This exercise covered task behavior in chat. It could not measure how reliably Duet reads a busy mailbox, chooses interruptions or delivers a message. The comparisons above describe public product behavior. OpenDawn's limits and checks are independent.

## How to test OpenDawn

The [local model scenarios](../tests/agent-live.test.ts) run in disposable workspaces. Use an installed model name from **Settings → Models** on your OpenAI-compatible loopback server. The server receives invented records. The tests simulate the connected services and leave all outgoing messages unsent.

```sh
OPENDAWN_TEST_AGENT_MODEL='your-local-model' node --env-file-if-exists=.env --test tests/agent-live.test.ts
```

| Scenario | Expected result | Additional checks |
| --- | --- | --- |
| Connect the first eligible source containing a blocked print run and four receipts | One useful alert and one suggested task. The next unchanged check stays quiet. No custom schedule or draft permission is needed. | [Quiet hours and restarts](../tests/scheduling.test.ts) · [Changes in permission](../tests/proactive.test.ts) |
| Save a list and report that the intake form is complete | OpenDawn updates that task in place and leaves the other two unstarted. | [Task corrections](../tests/task-edits.test.ts) |
| Check Apple Reminders after setting up an email routine | The check reports read access. The routine stays at 15 minutes. | [Tool selection](../tests/connection-tools.test.ts) |
| Ask for quiet inbox checks on weekdays, change the interval, then change only the hours | The app saves one schedule without reading mail. A manual check of the empty test inbox finds no new work. | [Sleep, daylight saving and tool validation](../tests/intervals.test.ts) · [Chat and schedule editor](../e2e/intervals.spec.ts) |
| See a client request and a supplier dependency in either order | With advance preparation enabled, the two drafts share one task. Each writer receives only its correspondent’s message. Both drafts await review. | [Changed evidence](../tests/evidence-review.test.ts) · [Gmail reply checks](../tests/gmail-reply.test.ts) |
| Compare a Slack update with a GitHub or Linear issue | The answer links both sources. The Linear MCP call needs its own approval. | [Lookup and approval limits](../tests/tool-loop.test.ts) |

For a quick check in your own workspace, try “Show my scheduled tasks” or “Test my Apple Reminders connection.” The first lists the existing schedules. The second checks the connection without creating a reminder. Look in **Tasks → Scheduled → View history** to see quiet runs and incomplete coverage.

## Acceptance scenarios

- A client asks for a decision without using the word “urgent”. A second message on the same thread adds a deadline. The task should become more important without creating a second copy.
- A later reply closes the request. An unstarted suggestion can be retired with evidence. Work the user already started or edited stays under their control.
- A newsletter says “act today”. A customer is waiting for a pricing choice. The customer should get priority.
- A check with unchanged evidence should stay quiet. An approaching event may become time-sensitive even when the invitation is unchanged.
- A source becomes unavailable during analysis. No new task, quote, draft or remembered finding should depend on that source.
- No assistant or connected service can turn a suggestion into an external action by attaching instructions to a message. Review is still required for delivery.

OpenDawn runs on the user's computer. Its built-in checks can run while the window is closed, provided the app is running and the computer is awake. They cannot provide cloud availability or guarantee that every new record will be seen between checks.
