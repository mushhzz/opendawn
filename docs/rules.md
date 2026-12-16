# Rules that can block actions

In **Settings → Rules**, add a short instruction. If OpenDawn recognizes the whole sentence, it shows a checkbox and describes the exact action, day or time it can block. Check the preview, save it and look for **Checked before approval**. Uncheck it to keep the wording as **Model guidance**. Disable the rule to turn it off.

| Try this wording | What the built-in check blocks |
| --- | --- |
| Never schedule a meeting before 9 AM | Creating a timed calendar event or moving one to a start before 09:00 |
| Don't email anyone on weekends | Sending through Gmail on Saturday or Sunday |
| Do not send emails after 17:30 | Sending through Gmail from 17:31 onwards |
| Never book meetings | Creating or moving timed and all-day events |

The check uses the workspace time zone shown beside the rule. Day rules apply to the local start date. All-day events use the calendar date as written and skip clock comparisons. Times are compared to the minute. An event at 09:00 is allowed by a rule that says before 9 AM. An event starting at 16:30 and ending at 18:00 is allowed by a rule that blocks starts after 17:30.

## What happens at review

A blocked card identifies the rule. You can still edit or decline the proposal. To make the action available again, change the proposed event time or the rule. The server checks current restrictions when you try to approve, even on a card prepared before the rule existed. Ordinary action reviews and separate Mac confirmations still apply. A rule cannot grant new access.

Rules created during earlier releases keep their prior behavior until you enable the check. A direct chat command such as “Add a rule: Never schedule a meeting before 9 AM” can turn on the check when recognized. Verify the saved entry in Settings. For a [goal](goals.md), you can also include the words of a rule in the model context. The server still applies the action check if you leave it out.

## Limits

- A condition such as “unless Sam asks” or an ambiguous time such as “after five” remains guidance. Use one explicit restriction per rule. A model can misunderstand or miss guidance.
- Built-in restrictions cover Gmail sends and calendar creation through OpenDawn, plus supported [Mac event moves](connectors.md). They do not control drafts, archive and restore, event deletion, reminder creation, external tools, direct actions on websites or other clients.
- This feature helps you catch mistakes. It is editable by the workspace owner and does not implement administrator policies or enforce a quiet period across the operating system.

See [parsing and time comparisons](../shared/rules.ts), [server checks](../tests/rules.test.ts) and the [browser test](../e2e/rules.spec.ts).
