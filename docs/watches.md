# Conversational watches

Ask in a regular desktop chat with a local model selected. A watch follows one Gmail conversation or one GitHub pull request. OpenDawn records what is already there, then looks for the next matching change. The confirmation links the source and gives you a watch code. You don’t have to create a schedule.

| Ask in chat | What happens |
| --- | --- |
| “When the supplier replies, prepare a reply.” | With the supplier’s Gmail conversation attached, OpenDawn waits for an incoming message from that contact. A proposed reply appears in the original chat for review. |
| “If nobody responds by Friday let me know.” | A new incoming message by the deadline closes the watch quietly. If the conversation is still quiet at the deadline, OpenDawn posts a reminder after checking it again. |
| “When the supplier replies, prepare a reply. If not by Friday at 3 pm let me know.” | The first outcome ends the watch. You get a draft or a deadline update. |
| “When PR #24 in team/app changes, summarize it.” | OpenDawn follows that pull request in the connected repository and summarizes the next visible update. |
| “What are you watching?” | Shows watch codes and status in this conversation. |
| “Pause the supplier watch.” “Resume that watch.” “Cancel watch abcd1234.” | Manages one matching watch. Use the actual code shown in your confirmation if several watches match. |

Drafts appear as text in chat. A watch cannot send an email, merge a PR, run a tool, create an external draft or approve an action.

If the original Gmail account also has send access, choose **Review Gmail reply** under the draft. This checks the current thread and reads the original message to verify the sender and reply headers. OpenDawn puts the exact draft in an editable review in the same chat. Only **Send** authorizes submission, with a final Gmail check. If the thread changed, a review already exists or access was lost, the text stays in chat. Open the latest message to start a fresh reply. With read-only access, you can still copy the draft.

## Choosing the source

- Choose **Add to chat → Add from connected apps**, open the message or PR and choose **Use in chat**. You can type the request before or after attaching the source. **Summarize** and **Draft reply** insert their own prompts.
- You can also quote a same-channel reply that cites one source. With history enabled, the immediately preceding visible assistant reply can supply a single source for up to 30 minutes. A reviewed Gmail send can also identify the conversation. The connector verifies the original sent message.
- With one Gmail account, an exact email address in the instruction can identify a single conversation. This lookup checks at most eight matching messages from the last 30 days. It stops on ambiguity or incomplete coverage. A role such as “the supplier” needs one clear external participant in the selected thread.
- For GitHub, include a PR number and name the connected repository when needed. An exact GitHub PR link also works. The repository must allow background checks. The connector can see the title, status, draft flag, labels, description and update time. A timestamp alone cannot identify a new commit, review or comment.
- If the source or the request is unclear, no watch starts. Attach the exact message or PR and repeat the request. A local model proposes the intent, and the server checks its trigger, target, requested output and deadline against your words. The model cannot select arbitrary connector IDs or change the watch’s permissions.

A date without a clock time means **5 pm in your workspace time zone**. The confirmation includes the date, time and zone. Give a specific time if you need another cutoff.

## Managing and checking a watch

Open **Tasks → Scheduled → Watches** and expand a row. You can open the original request, inspect the source, see the last verified time, next eligible check and any connection problem, pause, resume or cancel. Closed watches link to their chat update when one was posted. A watch completes once. Ask again to follow another change.

- A matching result observed during a connected-source read brings the next check forward. OpenDawn verifies it against the pinned source before posting. When no change is observed through other work, it checks again after about 15 minutes, or sooner if the deadline arrives. This uses the existing worker while OpenDawn is running and the machine is awake.
- The worker checks one watch at a time, outside quiet hours, after five minutes without chat activity and when foreground work is idle. Turning off background work or selecting a hosted model defers checks. Pausing a watch preserves its starting point, so resuming can pick up changes that happened during the pause. Archiving a conversation or its group suspends its watches until you restore it.
- After sleep or a delay, Gmail receipt times decide whether a response was on time. A reply arriving while the local model interprets the request is eligible for verification. A reply arriving exactly at the deadline counts. A later reply is reported as late. Your own sent messages do not count as incoming replies. If you have since sent a message, OpenDawn skips a potentially stale draft.
- Gmail coverage excludes spam, drafts and trash. A new incoming message can be automated. A connector cannot guarantee that a person wrote it. An incomplete or failed read does not count as silence. If an on-time reply disappears before verification, OpenDawn retries instead of reporting no reply. The worker retries with increasing delays, up to an hour. Lost access pauses checking. Reconnect or restore the original permission, then resume. If the account identity changed, start a new watch.
- Up to 32 open watches, including paused ones, and 32 closed watches are retained. Cancelling stops further work. Deleting the original request removes the watch. Previously posted chat updates have their own message history.

## What stays local

Watch state contains the condition, output type, original message reference, signed source reference, timing, status and fingerprints used to recognize existing evidence. It does not copy mailbox contents, raw message bodies, PR descriptions, credentials or model prompts into the watch. The typed request and any posted draft or summary remain in the chat. Source links open live details through the existing connector permissions.

Checks read metadata from one Gmail thread of up to 200 messages, or details for one PR. A draft or summary uses just the verified item’s bounded title and short excerpt plus any verified PR field changes. A local model has no tools during those calls. If its response cannot be validated, OpenDawn shows a simple acknowledgement or the verified update with a source link. Existing approval and send flows remain separate.

See the [watch engine tests](../tests/watches.test.ts), [Tasks panel test](../tests/watches-ui.test.ts) and [Gmail connector tests](../tests/gmail-watch.test.ts).
