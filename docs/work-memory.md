# Work memory

Use **Settings → Memory → Work memory** to keep people, clients, projects, decisions, goals and quieter topics together. Each entry belongs to one ordinary desktop channel. A project named Atlas in Everything and another Atlas in a different channel have separate records.

## Try a client and a quieter inbox

1. Choose a named, installed offline Ollama model or follow the local server steps below. Leave **Use saved memories** and **Reference earlier conversations** on.
2. In Everything, type “Remember client Northstar.” Then type “Keep an eye on this client.” If another message has intervened, name the client directly with “Keep an eye on client Northstar.”
3. Type “Stop flagging those receipts.” Choose **Review memory** in the response. Both choices are visible. The client entry links to the original statement and the follow-up instruction.
4. Turn on **Work priorities**. A matching decision can move ahead of ordinary work. The receipt preference quiets routine receipts. A receipt grouped with a separate approval cannot hide that approval.
5. Select **Add work memory**, choose **Project**, enter “Atlas” and link it to Northstar. Add alternative names or a complete email address if a contact appears under different names. A priority on Northstar can also raise matching work on Atlas. Quiet applies only to direct matches.
6. Choose **Edit** on either end of a link to correct or remove it. To undo a priority, set attention to **Normal**, or type “Resume flagging receipts.”

A priority changes how OpenDawn ranks work it can already see. It never connects an app, grants background access, creates a scheduled watch, enables notifications, prepares a draft or sends anything. Your scheduled brief or check-in needs to run in the same channel. Changes to a draft awaiting your review should stay visible independently of these preferences.

## Remember who owns a project

Turn on **Use work memory in chat** for an eligible local model. In one desktop channel, type each statement or question in its own message.

1. “Remember that Mira Reed owns project Atlas.” You can save this before making a separate project entry.
2. “Remember that Nia Chen leads Atlas.” Try “Who owns Atlas?” and “Who leads Atlas?” OpenDawn keeps those roles separate. A link by itself establishes neither role.
3. “Correction: Rowan Hill now owns Atlas, not Mira Reed.” OpenDawn checks the previous assignment before changing it. Try “What does Rowan Hill own?” The previous owner keeps any separate aliases, priorities and unrelated links.
4. “What do we know about Atlas?” A summary can use the selected local model. Follow it with “Who owns it?”, “And who leads it?” and “What does she lead?” OpenDawn checks each question against the current saved records. It never takes a name from the model’s response as evidence.

You can ask up to four consecutive follow-ups within ten minutes of the original answer or save. After that, name the person or project again. An intervening conversation, restart, deletion, edit, model switch or change in access can also end a follow-up.

You can also type “Remember that Rowan Hill no longer owns Atlas” to remove just the assignment. To correct a project name, try “Correction: Rowan Hill owns Beacon, not Atlas.” A direct reply like “Actually, Jo Bell owns Atlas now” can correct a single verified answer to “Who owns Atlas?”

For an exact role question, OpenDawn can answer directly from the saved statement without calling a model. **Review memory** shows the source. A short name such as “Sam” must be saved as a name or alias. If two entries share it, use a full name. If both a client and a project are named Atlas, say “project Atlas” or “client Atlas.” Conflicting assignments need review in Settings. A later edit or priority change alone cannot establish a new owner.

Each assignment has its own source. When a person already has a record, another assignment appears as a linked topic such as **Beacon owner**. Removing or editing the source of a correction removes that assignment. The previous assignment stays retired. Separate statements in other entries keep their own sources. For a longer description with several roles, use **Edit** to review the details and links yourself.

## Choose each use separately

All three options start off, including for people who already use chat history or writing preferences.

| Option                  | What it allows                                                                                                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Use work memory in chat | A matching question can use up to six active entries in the same channel, including directly stated relationships and links. Try “Who leads Atlas?” or “Show my work memories.”           |
| Suggest work memories   | With **Generate memory from chats** also on, the selected offline Ollama model may classify a short, new work statement typed in an ordinary desktop chat. Every suggestion needs review. |
| Work priorities         | Local matching against authorized titles, senders, recipients and list names. Match names and aliases as whole phrases. Body text cannot change your preferences.                         |

You can save an entry directly even while these options are off. The entry is available in Settings. OpenDawn waits for you to enable the relevant use. Disabling an individual entry pauses it. Hosted providers cannot use work memory or priorities.

## Use a local OpenAI-compatible server

1. In **Settings → Models**, choose the OpenAI-compatible provider and select a named local model such as Qwen. An unnamed server default cannot be trusted for work memory.
2. Open **Settings → Memory → Work memory**. Check the model name, loopback address and short ID. Choose **Trust this local model** and **Confirm local trust** only if you have verified the server runs inference on this computer and never forwards requests. OpenDawn checks the loopback address, blocks redirects and rejects models advertised as remote. It cannot verify how a proxy processes requests.
3. Choose **Use work memory in chat**, **Work priorities**, or both. Both start off, even when you already use these options with Ollama. Only entries you add in Settings or save by direct instruction qualify. Automatic work suggestions, reviewed suggestions and writing preferences stay restricted to Ollama.
4. Choose **Remove trust** to turn off both uses and revoke this server’s access. Your entries remain available in Settings.

Trust is bound to the selected model and the full local endpoint, including its path. The short ID represents both. OpenDawn stores a fingerprint and hides the private path and credentials. Changing the model, provider or endpoint, or disabling history or saved memories, removes this grant. Returning to the earlier selection requires a new confirmation. An unrelated preference change or restart with the same configuration preserves it.

## Review a suggestion

With work suggestions on, type “Mira Reed leads our project Atlas.” The classifier sees that sentence alone. Its proposed name must be a literal part of the original, and its evidence must match the sentence. OpenDawn can suggest a link to a saved, named project when local work recall is on. It rejects proposed priorities, new instructions, fabricated names and unsupported evidence.

Choose **Review memory**. Check the source and links, then **Approve**, **Review and edit**, or **Dismiss**. A proposed link is inactive until approval. A short or ambiguous statement may yield no suggestion. You can always use **Add work memory** to enter the exact information you want.

Work extraction never searches old conversations. Voice messages, app-filled drafts, paste events reported by the editor, quotes, attachments, imported chats, connected content, web pages, task threads, phone turns, tool results and scheduled work cannot generate work suggestions. Ineligible turns can still follow the normal chat path and its model choice. Avoid typing secrets into chat.

## Correct, pause or forget

- Choose **Edit** to correct a name, details, aliases, scope-specific links or attention. You can change a suggestion before accepting it. The original source remains available for comparison.
- Choose **Forget → Remove**, or type “Forget client Northstar.” If a name matches more than one entry, choose the exact entry in Settings. Removing a record also clears its links. Other records keep the words you saved in them.
- Turning off **Suggest work memories** or **Generate memory from chats** discards pending work suggestions and pauses approved suggestions. Turning generation back on leaves work suggestions off until you opt in again.
- Turning off saved memories or chat history disables all three work options. Turning history or saved memories back on does not restore those grants.
- Editing or deleting a source removes its work memory. If a later instruction changed the priority of an existing record, removing that instruction resets the attention choice. Moving or archiving a channel, or archiving its group, removes affected work records. Restoring a channel cannot recover them.
- Work records and their permissions are separate from global notes and workspace JSON exports. Desktop messages and receipts remain part of chat and workspace exports. A work memory turn stays out of automatic conversation recall, companion feeds and the past-chat importer. Forgetting an entry leaves its original messages and any prior exports in place. Resetting the workspace removes the memory tables’ contents.

General manually saved notes can be shared with your selected model, including an online provider. See [Memory and privacy](memory.md) for manual notes, reviewed writing preferences and past chats.
