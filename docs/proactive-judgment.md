# How OpenDawn evaluates suggested work

A local check asks who owes the next concrete step before asking how important it is. The model returns one label per record and a separate set of actions. The server checks each proposed action against its source. The labels stay in memory for the current check. They do not change the stored task or approval format.

| What the message says                                      | Expected result                                                                                                               |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| “Monday or Wednesday for the survey?”                      | Suggest a decision. A question alone does not make it urgent.                                                                 |
| “We cannot launch until you approve the survey.”           | Surface the dependency even if the model assigns low priority.                                                                |
| “I’ll send the revised map by Friday.”                     | Track a commitment when the owner wrote it. A sender’s promise alone creates no owner task.                                   |
| “Could you send me the revised map?”                       | Suggest a request when received. When the owner sent it, track the reply as waiting and leave automatic drafting off.         |
| “I asked Lin to sign the survey. Keeping you in the loop.” | Leave the assignment with Lin. A separate request for the owner to contact Lin can still qualify.                             |
| “Payment received. For your records.”                      | Leave the receipt out of suggestions. A billing problem asking the owner to act can still qualify.                            |
| “Choose your upgrade today. Save 40% on annual plans.”     | Suppress the offer. A request to approve the newsletter artwork can still qualify.                                            |
| “The survey has been cancelled. No reply needed.”          | Verify the latest reply in the original conversation. Retire only an untouched suggestion. Hold an existing draft for review. |

## What counts as evidence

- Checks use numbered records, sender direction, a short correspondent field and excerpts. They omit full bodies, connector IDs and provider thread IDs from the model input. Common reply and forwarding headers mark the end of the current author’s text.
- The quote must occur in the first referenced record as shown to the model. Whitespace, case and typographic quotation marks can differ. A real quote still has to support the proposed work. A reported question, stale reply subject or previous message cannot prove a new request.
- A client request and a related supplier dependency can share a task. Bulk mail and independent outgoing commitments stay out of that group even when they share a project name.
- A stated blocker must involve the owner. Unsupported urgency is downgraded. A deadline must occur in an appropriate clause of the same record. The server resolves it relative to the source time in the workspace time zone and discards ambiguous ranges.
- An outgoing request and an outgoing promise have opposite meanings. If the proposed action reverses them, the server can recover the correct kind only when the actor label and the quoted evidence agree. A sender waiting on the owner's approval is an incoming dependency.
- A closure needs evidence from the latest message text. A subject, receipt, tentative statement or finished intermediate step with an outstanding request is insufficient. A new participant’s reply can pause preparation. It cannot settle the original sender’s request. A supporting conversation cannot retire the primary task.
- Starting, editing or dismissing a task keeps it under the owner’s control. Triage never sends a message or grants permission to draft one.

## Batching and recovery

One local inference can propose up to one action per record in a batch of at most 24. Grouped records can still represent one outcome. The observation cache keeps at most 4,096 hashed record revisions.

When the model gives an affirmative label but omits usable evidence, a single focused pass can reconsider the remaining unambiguous records. A clear personal dependency, outgoing promise or handoff marked as informational or ignored can also get a second look. Recovering an item that the model skipped requires a new affirmative label and a matching quote. This pass cannot close work.

A separate resolution check can verify up to four changed, tracked conversations if the model mixes threads, cites an older request or treats clear settlement as informational. Both checks require current access. A label alone never creates or retires work.

These checks favor precision. Short excerpts can omit an assignment or its resolution, and the local text checks target English. A model can still miss work by classifying it as informational. A saved citation also lacks some provider metadata, so the routine-mail filter uses a narrower set of signals than full assessment.

## Reproduce without a model or mailbox

The regression tests use disposable stores, synthetic records and scripted responses, including two replays of local Qwen output on fictional correspondence.

```sh
node --test tests/proactive-judgment.test.ts tests/proactive.test.ts tests/mail-coverage*.test.ts tests/evidence-review.test.ts
node --test --test-name-pattern='a scheduled check-in promotes' tests/work-memory-local.test.ts
npm run check
```
