# Local coding sessions

Open **New session** and choose **Start fresh** for a private scratch project or **Use a project** for an existing folder. The local server supports macOS and Linux. A scratch project lives under `projects/<id>` in the workspace data directory. Deleting a session or resetting the workspace removes its database link and reviews while preserving the files on disk.

For an existing project, enter an absolute folder path. In the [Mac app](mac.md#choosing-a-local-folder), **Choose folder…** fills in the path without scanning the project. In a browser on Mac, select the folder in Finder, press **⌥⌘C** and paste the path. Review the path and select **Choose files** to let the local server scan for supported project files. The model receives only the files you select for a request.

From Everything, try “Start a coding session named Garden to build a single-page plant diary.” OpenDawn creates a scratch folder and opens a review card for the proposed edits. Use “Resume my coding session named Garden” to return to it. A reference to an existing repository opens the project picker so you can choose the folder yourself. The model selected under **Settings → Models** handles these sessions. They are local to this workspace and do not connect to your private Claude Code or Cowork session list.

1. Select the source files the model should see. The project starts with an empty selection. File contents are read again for each project request. An [online model](models.md) can receive those contents.
2. Ask for an explanation or request a change. For a blank project, try “Create a single index.html with an accessible meeting agenda editor.” The model can propose new files and complete replacements for selected files. Its proposal only creates a review.
3. Inspect the unified diffs. Accept the paths you want. Omitted paths are rejected, and rejecting the whole review leaves files untouched. A resolved review cannot be reused. Select newly created files when you want them included in the next request.
4. If a file changed in an editor, refresh its selection and request a fresh proposal. A stale proposal can still be rejected.

Coding-session messages stay out of the Everything timeline, routine prompts, briefs and ordinary chat retrieval. A session still uses your global instructions, rules and explicitly selected skill. Use Everything to change personal memory or schedules. Session names and links can appear in local search and the initiating chat.

The project module performs no shell execution, package installation, repository operations or outbound requests. The project itself can contain executable code. Review changes before using them, especially in folders watched by another development tool.

## Send a message from an ordinary chat

Use the full name of an existing coding session. For example, try “Tell the Garden coding session to add a watering reminder”, “Ask my coding session named Garden to explain the date picker” or “Send an update to Garden: use the new icon”. Put quotes around a title containing words like “to” or punctuation. If several active sessions have the same name, open the intended one from the sidebar.

1. Choose **Review message** on the card. Check the session, project, model and selected file names. Edit the message, or use **Cancel** to discard your edits. Opening the card doesn’t submit a model request.
2. Choose **Send to session**. Only the reviewed message transfers from the original chat. The session uses its own conversation, instructions and selected file contents. An online provider can receive that context. If the model, selected paths or file contents change before sending, choose **Review again** and check the updated context.
3. **Delivered** means the message reached the session. Choose **Open session** to follow its response and review any proposed edits. Changes to the project still need separate approval. The original card keeps the proposed wording. The edited message lives in the session.

The app checks the project and model again when queued work starts and on every retry. If they changed while waiting, review the current files and send a fresh message in the session. A renamed or removed session cannot redirect an existing draft to a different project.

## Scope and safeguards

- Select up to eight files totaling 48 KiB of UTF-8 text. The same bounds apply to proposed contents. Common source, markup, stylesheet, documentation and configuration formats are supported.
- The project file list scans up to 2,500 directory entries, 800 files, 8 MiB of candidate text and ten path components. It stops scanning after roughly 350 ms. Large or slow folders can return partial results. Connect a narrower subfolder when useful files are missing.
- The server checks local contents for invalid UTF-8, hidden controls, private key material and common credential patterns before offering a file. It excludes hidden files, common generated and dependency directories, symbolic links, hard links, special files, sensitive filenames and unrelated workspace data. Filters are heuristic. Keep credentials out of source files and inspect the selection before submitting a request.
- The server validates paths again when preparing and approving a proposal. It checks the connected directory's identity, hashes original file bytes and verifies identity, modification time and content before editing. Existing edits require a selected source. New files use exclusive creation. A reviewed path cannot be redirected through a symbolic link. Nested directories are created only for approved additions.
- Edits use file descriptors, preserve existing modes and sync bytes before recording success. New files and directories are private to the current account. The server checks every approved target before editing and attempts to roll back an ordinary write or database error. A crash or simultaneous external writer can still interrupt a batch. Preserve backups and check disk contents if an approval is interrupted.
- SQLite keeps the folder association, selected names, proposed contents during review and the review diff. Resolving a review clears the full pending write plan. Removing its associated assistant message removes the matching review. Earlier chat messages and files on disk have separate lifecycles.

## Verification

```sh
node --test tests/projects*.test.ts
```

The suite uses disposable directories and real SQLite databases. It exercises persistence across restart, selective approval and rejection, cross-session isolation, path traversal, symlinks, hard links, hidden credentials, oversize inputs, stale files, directory replacement, rollback after a forced database error and cleanup. The HTTP integration test runs the actual local server with a synthetic model response and verifies what reaches the model, the review and disk. No source project or external model is needed.

The Files tab saves the selection as you check files. Click the selected count to show only those paths. The Changes tab lists current and previous reviews. Expand each diff, uncheck any files you want to reject and use **Apply** to write the checked files. **Reject all** leaves the folder unchanged. The session name opens a menu for switching projects. Use **Back to chat** on narrow screens.

The Chromium panel test in `tests/projects-ui.test.ts` exercises search, selection, review, applying only a subset, rejection, session switching and narrow screens against disposable files. It requires a non-root account and the Playwright headless shell.

Run `npx playwright test e2e/projects-handoff.spec.ts` against the current client build to check editing, cancellation, stale-file protection, delivery across a reload and the narrow-screen review. The fixture uses a temporary project and a simulated model.
