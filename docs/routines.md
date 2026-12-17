# Tasks, schedules and daily briefs

Open **Tasks** to see active requests, decisions, suggestions and resolved work. Use its plus menu to save an idea for later, schedule work or start from a connected source. Open a task to see its thread, linked work, activity and decision cards. A request such as “Create a three-slide deck on a garden workshop and draft an email to lee@example.com inviting them to it” can produce two linked tasks. Each has its own retry and review. Use **Add to chat → Start a goal** to put several outputs in one [reviewed plan](goals.md) with shared sources and a check. The ordinary task splitter recognizes small, explicit lists of deliverables. It deliberately avoids guessing how to split quoted text or conditional requests.

## Find and act on tasks in chat

With a local model, type “What needs my attention?”, “How many tasks do I have?” or “Show my suggested tasks” in desktop chat. OpenDawn shows the total and up to six numbered tasks from that conversation. You can also ask for important tasks, tasks waiting for review or input, tasks saved for later, completed tasks, overdue tasks or tasks due today. Date-only deadlines last through the end of the day in your workspace time zone.

The model chooses the view from your question. OpenDawn gets the rows from your workspace without sending task titles or mail to the model for that choice. The list skips starter examples, routines, archived work and suggestions whose sources are no longer available. It shows saved work without checking your inbox again. For a fresh check that includes your calendar, ask “What needs my attention today?”

Select **Show more tasks** or type “Show more” for the next page. Each page starts at 1. If the order or contents change between pages, OpenDawn starts from the top. A moved or deleted task leaves a gap in its old list.

You can start with “What should I do first?” OpenDawn shows the list and recommends an available task. If you were just discussing something else, name your tasks explicitly so a short follow-up stays on topic. Once you have a list, “Which should I tackle first?” picks the highest-ranked available task on that page. The order reflects any enabled work priorities, important flags, requests for review and deadlines.

An inbox suggestion uses the date of the original message. Catching up on old mail cannot make the request look new. Suggestions over two days old move behind current work unless the deadline is within a day of now or an enabled work priority applies. A blocker or decision breaks a tie between otherwise similar requests. Work waiting on someone else comes later. A quiet topic, routine receipt, past meeting or suggestion awaiting a source check still appears when you ask for the list, but OpenDawn skips it when picking a task to start. Reviews and tasks you saved keep their own status.

Ask “Why did you flag #2?” to see its status, any deadline and the saved excerpt for a source-linked suggestion. OpenDawn shows the earlier evidence without refreshing your mailbox. A follow-up like “Go ahead and start it” refers to the recommendation or the row you just inspected. You can answer “Yes please” directly after an offer to prepare one task. That offer expires after ten minutes. A different conversation or a change to that row breaks the reference.

Try “Mark #1 done”, “Save 1 and 2 for later” or “Move the deadline for #3 to Friday.” For a linked suggestion, choose **Start** or type “Start the second one.” OpenDawn prepares the original task and checks its linked sources. You review any draft before sending. If a row changed, ask for the list again. A group edit requires every selected row to be available and unstarted.

“Draft replies to #1 and #3” can start up to three independent preparations. Overlapping conversations, a missing row or an unverified selection stop the whole batch before queuing. Once queued, each task reads its own original sources and can fail independently. A request to start later never starts the work immediately.

After a local model suggests a list, try “Make the tasks” or “Save the first and last for later.” OpenDawn uses the latest eligible list in that chat. You can also name an earlier list. The saved tasks stay unstarted. To report progress, try “I finished the intake form.” Check the linked task in the reply to see what changed.

For a direct save, completion report or schedule edit, OpenDawn gives the local model the current request and the available choices. It can switch once between a function call and structured arguments if the first response is missing or unreadable. A refusal or an invalid selection ends that attempt. Timing comes from your request. The app rechecks the selected rows or schedule before applying a change. No email is sent by saving or finishing a task.

“Is the intake form done?” lets the model see the recorded status. “The intake form is almost done” leaves it open. For less direct wording such as “I took care of the intake form,” a local model first checks the current sentence on its own. If it identifies a completion, OpenDawn offers only that change for matching tasks in this chat. This can take an extra model turn. Check the task link in the reply to confirm what changed.

## Try a routine

| Message                                                                             | What happens                                                                                                 |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| “Remind me tomorrow at 9 am to call Sam.”                                           | A single reminder appears in this conversation.                                                              |
| “Remind me to renew my pass.”                                                       | OpenDawn asks when. Reply with a future time in the same conversation within ten minutes.                    |
| “Check my inbox every 15 minutes from 8 am to 10 pm on weekdays.”                   | The first slot each weekday is 8 am. The last is 9:45 pm. The schedule is saved in chat.                     |
| “Make it hourly.”                                                                   | Immediately after that request, OpenDawn can update the existing schedule. The days and hours stay the same. |
| “Every Friday at 3 pm, list what I committed to this week.”                         | A recap links explicit commitments in your own messages and shows tracked tasks separately.                  |
| “Every Friday at 3 pm, list my open tasks and summarize what I finished this week.” | An activity review counts open work and tasks resolved this week. It links up to ten of each.                |
| “Pause all scheduled tasks.”                                                        | Pause scheduled work, including automatic drafts already in the queue. Foreground chat stays active.         |
| “Resume all scheduled tasks.”                                                       | Recalculate the next recurring runs. Overdue single reminders remain eligible.                               |

Open **Tasks → Scheduled** to check the parsed time and channel, edit a schedule, inspect history, run it immediately, pause, delete or restore it. Deleted schedules are restorable for 14 days. A previous run can remain in chat after a schedule is deleted. For unusual phrasing, use the editor for exact times, multiple weekdays, fortnightly repeats, a monthly date or intervals. Times are in the workspace time zone. A monthly date beyond the length of a month falls on its last day. Recurrences use calendar dates so the wall clock time follows daylight saving.

A reminder posts its saved text. An ordinary routine submits its prompt as a new job. Choosing **Run now** explicitly starts a run even if scheduled work is paused. A schedule that fails validation at execution time is paused and its error appears in the conversation. Correct the prompt and time before re-enabling it.

### Limit an interval to selected hours

Include both times with am or pm, or use a 24-hour range such as “08:00–17:00”. If OpenDawn asks which hours you meant, reply with just the range in the same chat within ten minutes. A follow-up such as “Only from 9 am to 5 pm please” can change the hours of the interval you just discussed. You can also select days and **Limit hours** in the schedule editor.

Spelled-out times also work. Try “Check my inbox every fifteen minutes from eight am to ten pm on workdays.” Workdays mean Monday through Friday, including public holidays. An interval repeats until you pause or delete it. Requests with an unclear frequency like “every few minutes” or a temporary limit like “for two hours” ask for clarification and leave your schedules unchanged.

Constrained intervals start at the opening time, or midnight for a days-only restriction. They repeat in local clock time and stop before the end time. An overnight window belongs to the day it opens. The clock skips missing daylight-saving times and uses the first occurrence of a repeated time. If your Mac wakes outside the window, the scheduler waits for the next eligible start. Queued checks that missed their window also skip that run. A check already underway can finish afterward. **Run now** still works outside the window. These limits apply to this schedule alone. The built-in brief and check-ins keep their own hours.

## How the day starts

With a local model and the default check-in schedule, OpenDawn can check for changes when the first source with briefing access becomes available. This works even if a scheduled check already ran before you connected anything. You don’t need to create a job. Quiet hours and the five-minute pause after chat activity still apply. If you switch to an online model or disconnect the source during that pause, OpenDawn restores the regular time. Choosing **Run now** with a connected source counts as the first check.

OpenDawn groups related items into suggestions, links the supporting sources and keeps unchanged findings quiet. The built-in inbox, Examples and MCP tools don’t trigger an early check. [Mail coverage](mail-coverage.md) explains how long inboxes and partial checks work.

A newer message that settles the original conversation can retire an untouched suggestion. Updates to supporting conversations leave the main request open. Unclear changes pause automatic drafting. Replies that affect prepared drafts put them on hold, preserve your edits and show the new evidence in chat. Choose **Preview update** or **Keep my wording** for each draft, then review it again. If two messages share a timestamp and OpenDawn cannot tell which came last, check the conversation and start a fresh reply.

“Check my emails every 15 minutes and suggest tasks” creates a routine in chat. A local model can recognize an inbox watch and reuse the same checks so repeated messages aren’t presented as new work. A request for a specific report follows the ordinary routine path. Ask to change the interval immediately after creating a routine, or manage it in **Tasks → Scheduled**. The app checks a requested interval against the time in your message.

You can also ask a local model “Could you keep an eye on my inbox every 15 mins from 8 am to 10 pm on weekdays and only tell me if there’s something I need to do?” For informal requests like this, the model selects a general inbox check or a recurring summary before any mail is read. The app takes the interval, hours and days from your message. Look for **Next run** under the confirmation. If a change cannot be verified, the existing timing stays in effect.

The defaults are a morning brief at 7:30 am, quiet hours from 11 pm to 7:30 am, and checks at 8 am, 11 am, 2 pm, 5 pm and 8 pm. Choose **Settings → Notifications** to adjust those schedules, quiet hours, time zone, alerts and background behavior. Changing the end of quiet hours also moves the standard morning brief. Setting both quiet-hour times equal turns that quiet period off.

- A scheduled brief can stay silent if it has nothing useful to show. An explicit “Give me my morning brief” returns an answer. Briefs show calendar times, bounded source excerpts, links and actual task status. Partial coverage is flagged when available.
- Quiet hours defer briefs and check-ins. An ordinary reminder or an explicitly timed routine can still run. Check-ins also wait for five minutes after activity in chat. A check with no important change stays in schedule history.
- Check-ins consider upcoming timed events and imminent reminders. A local model looks for decisions, requests and blockers in recent records. Optional [work priorities](work-memory.md) can promote a client or quiet routine receipts. Review the linked source to check the summary. [Mail coverage](mail-coverage.md) explains how a backlog is handled.
- **Later** postpones an approval. It can return in the next brief or an eligible check-in after 30 minutes. Other unattended decisions can return after 24 hours. Each unchanged decision is resurfaced once. Up to four outstanding items are shown per pass.
- **Prepare drafts ahead of time** starts off. Turn it on at **Tasks → Suggested**, on a relevant local check-in in chat or in **Settings → Notifications**. This is a workspace preference for future checks. Enabling it does not start a draft for the message in front of you. Choose **Start** for that. A scheduled brief or check-in may start work on up to two tasks. A local model can prepare a meeting agenda or up to three separately reviewed email drafts for one task. Each writer receives its own sender’s message. Each outgoing action needs approval. Changing the selected model changes where future model requests run.

## Follow up on a conversation

For a conditional request, attach a Gmail message and type “When the supplier replies, prepare a reply.” Or try “If nobody responds by Friday, let me know.” OpenDawn starts a [one-time watch](watches.md) in the conversation. You can inspect or cancel it under **Tasks → Scheduled**. A watch can also follow a connected GitHub pull request.

For one message, open its menu and choose **Follow up in two days**. The message shows the due time. You can cancel before it appears. A due follow-up is offered in an eligible brief or check-in. The follow-up keeps a link to the original message. Choose **In a day** to revisit it or **Done** to close it.

To surface promises such as “I’ll confirm the room”, turn on **Follow up on commitments** in **Settings → Notifications**. OpenDawn checks your own ordinary messages from two to seven days ago using local text rules. A direct reply to the original message suppresses the suggestion. Archived channels, private project sessions and task-only conversations are excluded. Turning off cross-chat history confines the check to the current channel. This option starts off.

Gmail has a [separate check after sending](inbox.md#after-a-reviewed-send). Neither feature sends a follow-up message automatically. See the [follow-up tests](../tests/quiet.test.ts) and [browser walkthrough](../e2e/quiet.spec.ts).

## Calendar and weekly evidence

“What’s on my calendar tomorrow?” and “What’s my next meeting?” use calendar times directly. “Pull together a brief on this company before my 2 pm meeting” looks for the matching local start time. Name a day when you mean a different date. If multiple events match, choose one in chat. The app then looks for related correspondence and files using terms from the invitation. The editable brief starts with calendar-derived time and room details. Check the model-written body and citations before using it.

The commitment recap looks for explicit first-person promises in active, non-project conversations. It skips quoted material, task-only messages, imports and examples. It can miss indirect commitments and may misinterpret a statement. It shows up to twelve matching statements with links to the original messages, followed by up to six tracked tasks. Task resolution dates survive renames. With shared history disabled, the recap and open-task review stay in the current conversation. Neither recap scans external mail.

## Runtime limits

The scheduler lives inside the Node process and checks for due work about every ten seconds. Keep the server running and the machine awake. Closing the Mac app window keeps the process alive. Quitting the app stops servers it started. Work due during sleep may run after wake or restart. Missed recurring slots collapse to one run. Scheduled scans take turns. [Settings → Models](models.md) can allow two independent local requests at once.

After a restart the worker can resume interrupted local inference. Running hosted requests and browser sessions stop. An interrupted approved action is recorded as uncertain and never resubmitted automatically. Check the destination first, especially before preparing another external action. See [sources and approvals](connectors.md) and [inbox triage](inbox.md).
