# When should a personal assistant speak up?

Reviewed December 16, 2026 UTC. These are public descriptions of product behavior and examples of workflows. They do not reveal the vendors’ private prompts, polling algorithms or ranking thresholds. The engineering choices below are OpenDawn’s.

## Findings

| Source | Documented behavior | Design implication for a local workspace |
| --- | --- | --- |
| OpenAI, [Dots, tasks and memory](https://learn.chatgpt.com/docs/dots/tasks-and-memory) and [Controls](https://learn.chatgpt.com/docs/dots/controls) | A dot can research permitted material between conversations and bring back findings. Assigned work can wake at a time or on a supported event. Research is read-only. Activity shows results and decisions. | Keep observation separate from delivery. Relate new records to work the user can inspect. A suggestion never grants permission to send or write to a connected app. |
| Anthropic, [Get started with Claude Duet](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet) and [Work has a new rhythm](https://claude.com/resources/articles/claude-duet-waitlist-lifted) | Morning priorities, check-ins every few hours, preparation and follow-ups happen alongside user-created routines. Duet tries to wait for a break in conversation. | Use the existing brief and check-in lifecycle. Show a small set of priorities with a path straight into the task. Respect quiet hours and active conversation. |
| Meta, [How We Designed Muse](https://muse.ai/blog/how-we-designed-muse) and [How We Built Safety Into Muse](https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse) | After working in the background Muse weighs whether the result is new or useful enough to interrupt. The user can review activity and adjust how proactive it is. | Make saving useful work and announcing it two different decisions. Keep ordinary findings in Tasks. A quiet check is a legitimate result. |
| SpaceXSI, [Grok Bot for Work](https://grok.com/guides/bot/grok-bot-for-work) and [Pipeline Pulse](https://grok.com/guides/bot/ai-sales-pipeline-management) | The published workflows compare fresh signals with a baseline, link evidence, flag stale next steps and stage changes for review. These are configured examples. | Compare against earlier observations and task state. Prefer recent evidence over old requests. Tie every suggested action to a record the user can open. |

## Acceptance scenarios

- A client asks for a decision without using the word “urgent”. A second message on the same thread adds a deadline. The task should become more important without creating a second copy.
- A later reply closes the request. An unstarted suggestion can be retired with evidence. Work the user already started or edited stays under their control.
- A newsletter says “act today”. A customer is waiting for a pricing choice. The customer should get priority.
- A check with unchanged evidence should stay quiet. An approaching event may become time-sensitive even when the invitation is unchanged.
- A source becomes unavailable during analysis. No new task, quote, draft or remembered finding should depend on that source.
- No assistant or connected service can turn a suggestion into an external action by attaching instructions to a message. Review is still required for delivery.

OpenDawn runs on the user's computer. Its built-in checks can run while the window is closed, provided the app is running and the computer is awake. They cannot provide cloud availability or guarantee that every new record will be seen between checks.
