# Edit a TextEdit selection on your Mac

Open **Settings → General → Computers → Open → Edit text** in the OpenDawn Mac app. The editor can proofread, rewrite for clarity or summarize a short passage using a local Ollama model. It works with the built-in Apple TextEdit app only. The browser and phone interfaces have no native editing controls.

For a first try, use an unsaved TextEdit document containing a harmless sentence. Keep a copy of important work and check the result before saving. TextEdit can autosave and sync files on its own. Replacing text may change formatting.

## Choose how to provide text

**Paste without Accessibility access.** Select **Paste instead** and type or paste a passage. After reviewing the suggestion, use **Copy suggestion** and paste it yourself. OpenDawn only writes to the clipboard when you choose Copy. It never reads the clipboard for you.

**Choose a TextEdit selection.** Select **Choose selection…**. If macOS has not granted Accessibility access, OpenDawn offers manual paste. To enable direct access, follow [Apple’s Accessibility instructions](https://support.apple.com/guide/mac-help/allow-accessibility-apps-to-access-your-mac-mh43185/mac) under **System Settings → Privacy & Security → Accessibility** for this copy of OpenDawn. Try again after granting access. A new app build may require renewed permission.

macOS grants an app broad Accessibility privileges. OpenDawn limits its own implementation to TextEdit. Grant this permission only to a build you trust. You can remove the system permission at any time. Enabling or revoking access to Calendar, Reminders, files or the microphone is independent.

1. With the floating OpenDawn panel open, switch to TextEdit yourself. Select one passage in an editable document. A maximum of 3,200 UTF-16 units is supported, so some emoji count as two. Avoid sensitive information.
2. Keep TextEdit in front and click **Read Selection** on the panel. Inspect the full passage there. **Cancel** discards it. **Use in OpenDawn** sends this passage to the OpenDawn editor and returns to the app. No model runs yet.
3. Choose **Rewrite for clarity**, **Proofread** or **Summarize**. Verify the model name and choose **Create suggestion**. Only the original passage and editing instructions go to the selected local model. You can stop an edit, change the operation or try again. If a local model is unavailable, check [Settings → Models](models.md).
4. Compare the original and suggestion. Check names, dates, meaning and punctuation. **Copy suggestion** is always available for a completed edit. If the field allows direct replacement, **Review in TextEdit…** opens another native panel displaying both passages.
5. Switch back to the original TextEdit document. Keep the same passage selected and avoid typing. Check the panel and click **Replace Selection** once to confirm. OpenDawn verifies the target again immediately before the change. Check TextEdit afterward. If TextEdit does not confirm the change, inspect the document before trying anything else.

**Clear**, closing the editor, hiding the workspace, navigating away, sleep and session changes revoke the native selection. A panel expires after 90 seconds. A shared selection expires after five minutes. An attempted replacement consumes the grant, including when its outcome is uncertain. Select again for another replacement. Cancelling the final review leaves the existing selection available until expiry.

## Scope and limits

- A trusted click from the foreground Mac workspace opens a [nonactivating panel](https://developer.apple.com/documentation/appkit/nswindow/stylemask-swift.struct/nonactivatingpanel). Only an explicit native button can request the selected text or commit a replacement. The page cannot request another app, process, field, path or keyboard action.
- At each read and replacement, the bridge checks that the built-in TextEdit executable is frontmost and the selected field belongs to the focused standard document window. It rejects protected, disabled, unfocused, multi-selection or unsupported fields. It retains the original process and launch time, exact window and field handles, UTF-16 range and original text for the review. Handles remain inside the native app.
- The bridge reads the selected substring through [Apple’s Accessibility API](https://developer.apple.com/documentation/applicationservices/axuielement_h). It checks [whether the selection itself is writable](https://developer.apple.com/documentation/applicationservices/1459972-axuielementisattributesettable) and compares the exact original text immediately before a single replacement. macOS exposes separate check and write operations, so avoid simultaneous changes in the editor. If the field cannot accept a selection-only edit, use the copy workflow.
- OpenDawn never requests the entire document value, captures the screen, watches other apps, sends keystrokes, changes focus in TextEdit, opens files or runs shell commands for this workflow. A document’s selected text can still contain secrets. Review it before sharing.
- The desktop endpoint accepts a bounded passage, an editing action and the chosen Ollama model. It has no connection to Accessibility and cannot commit an edit. It uses no chat history, tools, connectors or online model fallback. OpenDawn does not add either passage to conversations, memory, jobs or exports. Use a trusted local Ollama service. Review its independent configuration and logging if handling private information.

## Test with synthetic data

```sh
npm run mac:test
node --test tests/mac-tools.test.ts
npm run test:e2e -- e2e/mac-tools.spec.ts
npm run test:webkit -- e2e/mac-tools.spec.ts
```

The native checks type-check the launcher and exercise a Foundation-only selection fixture. The browser tests use a disposable profile, a mock native bridge, a fixture clipboard and a synthetic model. These checks do not grant Accessibility permission or drive real applications. Live TextEdit support depends on the macOS version and whether the selected field advertises a writable selected-text attribute.
