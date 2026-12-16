# Memory and privacy

Open **Settings → Account → Privacy**. Use **OpenDawn’s memory → Open** to review suggestions or manage the memories you wrote yourself.

## Choose what OpenDawn can use

| Control | Default | Effect |
| --- | --- | --- |
| Search and reference chats | On | Allows relevant details from other ordinary chats to go to your selected model. The same setting appears as **Reference earlier conversations** under Memory. |
| Generate memory from chats | Off | Checks new, plain desktop messages for a small set of preferences on this computer. Every suggestion needs your approval. |
| Use saved memories | On | Allows relevant manually saved facts and writing preferences in chats and tasks. Turning it off also stops generation. |
| Reference imported chats | Off | Enables separate local recall from the past chats you imported. Available after importing chats, with history enabled. |

Disabling chat history stops automatic searches across channels. The recent messages in your current conversation still provide context. An explicit quote or a file you choose to share can go to the model. The history switch does not erase messages.

## Try a reviewed preference

1. Choose a named, installed offline Ollama model in **Settings → Models**. Leave history and **Use saved memories** on.
2. Turn on **Generate memory from chats**.
3. In Everything or an active ordinary channel, type “I prefer Australian English” and send it. OpenDawn handles a matching statement locally. It adds a **Review memory** shortcut without calling a model.
4. Open the shortcut. You can see the proposed preference, the original sentence, its channel and date. Choose the source link to jump back to the exact message.
5. Choose **Approve** or **Dismiss**. If the same channel already has an approved spelling preference, **Replace** shows which preference it will remove. Until you approve the change, the earlier value stays active.

Other supported examples include “I like concise answers”, “I prefer bullet points”, “I use metric units” and “I prefer the 24-hour clock”. Use one complete sentence per message. Only the fixed choices for length, layout, English spelling, units and clock format qualify. Units and time format are applied to relevant questions. The current request takes precedence.

No model reads through your past conversations to build a profile. The matcher runs only on a new, direct desktop text message. It cannot turn arbitrary text, names, addresses, private facts, health details or religious beliefs into generated preferences. The editor excludes drafts filled in by the app, voice calls, app dictation and paste or drop events reported by the browser. Clear an inserted draft before typing a new statement. Check the displayed source before approving. Ineligible messages follow normal chat processing and can go to your selected model.

## Where approved preferences go

Each preference belongs to its original channel. OpenDawn checks the setting, provider, source and approval again immediately before building an ordinary local answer. A request already waiting in the queue cannot pick up a newly approved preference.

- Suggestions and approvals are separate from global notes. A matched statement and its receipt stay visible in the desktop chat. Both are excluded from automated chat recall, phone feeds and the OpenDawn past-chat importer.
- OpenDawn never adds these generated preferences to hosted model calls, compatible API servers, phone questions, goals, tasks, private task threads, coding sessions, recorded voice messages, scheduled work, browser research, quotes, attachments, imported chat excerpts or connected-app requests.
- Selecting another provider pauses generation and use. Returning to an offline Ollama model resumes them while the switch is on. The local adapter checks the installed model list and rejects models reported as remote. Use a local endpoint you trust.
- Ordinary answers may reflect your approved writing style. Answers remain chat messages and follow your history, sharing and export choices.

## Pause, forget or delete

- Turning off **Generate memory from chats**, history or **Use saved memories** discards pending suggestions and pauses approved ones. Turning history or saved memories back on leaves generation off. Switching generation back on resumes approved preferences.
- In **Settings → Memory**, choose **Forget → Remove** on an approved channel preference, including while paused. Dismiss a pending suggestion to discard it. Neither action removes the original chat message.
- “Forget Australian English” removes one matching preference in the current channel or a single matching manual memory. If there is more than one match, choose the entry in Settings.
- Deleting or changing the original sentence removes its preference. Archiving the channel or its parent group, moving it between groups, or deleting the channel removes the affected preferences. Restoring the channel does not restore them. Saving a message or reacting to it leaves the preference intact.
- The local SQLite workspace stores the preset, decision and source reference separately from your notes. Workspace JSON exports include ordinary chat data, including the source message and receipt. They omit the separate review records. **Reset workspace** removes both. Copies you already exported remain wherever you saved them.

## Manual memory is separate

**Add a memory** in Settings and “Remember that…” explicitly save your own words. These notes can contain sensitive information and relevant notes can be sent to your selected model, including an online model. A saved note can also be selected when reviewing a goal. Edit, disable or delete a manual note in **Settings → Memory**. Deleting its original chat message leaves a manually saved note in place.

The local privacy panel does not request device location or offer sensitive-topic extraction.
