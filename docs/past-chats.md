# Past chats

This is an optional, local collection of conversation text. OpenDawn starts with an empty index, independent of the logins used for models.

## Import a conversation

1. Request an export from [Claude](https://support.claude.com/en/articles/9450526-export-your-claude-data) or [ChatGPT](https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data). Unzip the download outside OpenDawn and locate the [conversation JSON](https://help.openai.com/en/articles/9106926-transferring-conversations-from-1-chatgpt-account-to-another). A workspace JSON downloaded from OpenDawn also works.
2. Open **Settings → Memory → Import chats**. Once you have chats, the button reads **Manage**. Choose a JSON file and inspect its conversations. Select what you want to keep, then choose **Import**.
3. Press **⌘K** or **Ctrl+K** to search. The **Past chats** filter shows just this collection. A search matches all words by prefix and ranks matches by relevance, giving extra weight to titles.
4. Open an imported conversation and choose **Continue in chat**. The current composer gains a removable reference. Only pressing Send supplies its text to the selected model. This includes at most the last 80 messages and 15,000 characters. Online providers can receive that excerpt.

The browser reads the original in a local worker. It sends selected conversations in small batches to the loopback service. Each batch is a separate transaction. If an import stops, successful batches stay available. Reimporting the same text from the same origin skips duplicates even if a title changed.

## Scope

- Claude exports contribute visible human and assistant text blocks. ChatGPT exports contribute text from the branch ending at the current node. Private reasoning, tool messages, uploads and alternate branches are excluded.
- OpenDawn exports contribute completed, visible conversation text in Everything and ordinary channels. Onboarding, suggestions, app commands, memory controls, coding sessions and internal task discussions are excluded.
- The import picker accepts unzipped JSON up to 96 MiB in a browser. The Mac app’s general file picker caps each file at 15 MiB. Use **File → Open in Browser** for larger exports. Each chat must fit in 2 MiB, with at most 10,000 messages and 300,000 characters per message. The collection holds 5,000 conversations. Unsupported or oversized conversations are skipped.
- The export formats are subject to change. Inspect the preview. A workspace export excludes the separate imported collection, uploaded file bytes, and sign-in credentials. Keep a private copy of the original archive if you need to restore it.

## Automatic recall and removal

**Reference imported chats** starts off. It also requires **Reference earlier conversations**. With both enabled, an ordinary local-model reply can include short matching snippets from up to two past chats. The reply lists the chats used. Automatic retrieval skips coding sessions, scheduled or tracked tasks, approvals, attachments, quotes, file edits, connected source selections and online model requests. A later message can still include an earlier answer through ordinary conversation history.

Use the trash button inside a saved past chat to remove it from search and automatic recall. Emptying the collection disables automatic recall. Removing a chat leaves previous replies and external exports intact. Resetting the workspace clears the collection as well as the ordinary chat database.

The SQLite database and its search index are private files under the data directory. They are not independently encrypted. Protect the local user account and device backups.
