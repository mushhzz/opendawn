# Review recent mail

Choose **Add to chat → Review inbox** or type “Triage my inbox” in Everything. Open the review card. A fresh installation reads its local inbox. **Try examples** adds a separate folder with synthetic mail, an invitation and project notes. Disconnect Examples from Plugins when finished.

## Review without changing mail

The view asks connected mail sources for up to 40 recent records, typically from the last 14 days. Search here filters the loaded subjects, senders, snippets and source names. Use **Connected sources** for a wider search. The list can be incomplete. If a connection fails, other available results can still appear.

| Control | Effect |
| --- | --- |
| All | Recent messages still open in OpenDawn |
| Attention | Wording that suggests urgency, a question or a request |
| Updates | Possible newsletters, promotions and automated messages |
| Done | Local dismissals and available receipts for reviewed Gmail archives |
| Open email | Fetch the full source record |
| Draft reply | Ask the selected model to prepare a separate draft for review |

Groups use simple local rules. Messages can be misclassified. No group automatically changes mail or sends the content to a model.

**Done** suppresses the displayed version in automatic briefs, check-ins and explicit morning briefs. It also removes it from the open list. It leaves the original mailbox, read status, files, search results, previous messages and outstanding reviews alone. **Reopen** reverses that choice. These controls work on one or several selected rows without a fresh provider request. Changed sender, subject, date or snippet can return an item to the list. The local record retains a bounded set of up to 2,000 ordinary dismissals.

## Optional Gmail changes

Gmail is read-only by default. Archive and restore require their own explicit Google permission and one review per message. The confirmation identifies the mailbox, sender, subject and direction. It affects a single message. Sending requires a separate opt-in and review. See the [Google permission and receipt details](connectors.md#optional-gmail-archive-and-restore).

The server holds review handles for up to ten minutes. Refresh if the view expires. A canceled, stale or previously used confirmation cannot be replayed. The app rechecks the Gmail revision immediately before changing a label. Gmail can change between that check and the update. If confirmation fails, verify the message in Gmail before asking for another change.

Confirmed archive receipts allow a fresh restore review in Done while the same connection and message revision are valid. The Done list also has a display limit, so an older archived message may need to be restored directly in Gmail. Disconnecting the account invalidates these receipts.

## Revise an email draft

Choose **Shorten** to preview a shorter message. **Personalize** accepts writing instructions or a saved skill. OpenDawn sends just the draft text and chosen style to the selected model. An online edit asks first. The subject, recipient fields and sending account stay in the draft editor. The app checks for unsupported headers, missing or changed amounts and dates, dropped links and changed addresses. Review the wording yourself, including any changes to obligations or tone.

**Use this draft** saves the revision to the pending review. It never sends the message. Editing or approving the draft in another window invalidates a stale suggestion. A reply prepared for a read-only or unavailable mailbox stays a local draft until you deliberately choose a sender for review.

## After a reviewed send

On a confirmed Gmail send receipt, choose **Follow up if quiet** and then **Check in two days**. In an eligible brief or check-in after 48 hours, OpenDawn reads only the identifiers, labels and timestamps needed to compare the [sent message](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get) with its [thread](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.threads/get). Later non-draft activity suppresses the reminder. Activity could be your own outgoing message, so the app does not infer who replied.

The check runs once. A permission or network failure is shown as unavailable. You can choose **In a day** for another check, or **Done** to close it. No reminder contacts a recipient.

## Test coverage

The local tests use disposable folders, generated email and simulated provider responses. They cover duplicate decisions, a failed confirmation, permission changes, disconnects, stale labels, single-use receipts, restart, reopening and the one-provider-read behavior. They send no mail and make no changes to a real mailbox.

```sh
node --test tests/inbox.test.ts tests/connectors-google.test.ts
npx playwright test inbox.spec.ts
```
