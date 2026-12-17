# Background mail coverage

Local [briefs, check-ins and Inbox watches](routines.md) read recent mail in batches. After a burst, the next eligible run continues through older results while also checking for new arrivals. A quiet check can still be incomplete. Look for a source warning in schedule history before relying on it.

## What a check can read

- The default window is the last 14 days. Mail can age out before a long backlog finishes. Checks require the workspace to be running and follow the existing schedule.
- Each check visits up to four mailboxes. Larger sets rotate across runs. Inbox-only watches and checks with sent mail enabled each have their own rotation.
- Each batch uses at most 20 of the 24 records available to local triage for mail. The reader shares 16 places among selected accounts and reserves up to four extra places for new arrivals during catch-up. An empty local inbox can give all its places to Gmail. When only some sources have a backlog, they can use capacity left by the others. Up to two of the original 16 can refresh the evidence for a pending suggestion.
- Gmail uses Inbox metadata and snippets. Only a local brief or check-in with the sent-mail preference enabled can also include Sent. An Inbox watch does not use that preference. Gmail drafts, spam and trash are excluded. Outlook requires background access and stays in the Inbox.
- A scheduled brief or check-in with automatic preparation enabled can recheck the original incoming message for a suggestion found on a previous page. It verifies the signed source, access and revision. Gmail labels and date are checked before requesting the snippet. A watch cannot initiate this preparation. Sending still requires separate approval.
- Daily briefs can link up to three earlier mail suggestions from this chat when the current page misses some or all of their sources. These appear separately, with the saved title and deadline. They remain subject to the 14-day window, connection permissions, Inbox Done, quiet topics and the sent-mail preference. These links do not trigger a mailbox read, a draft or another check-in alert. Type “Show my suggested tasks” to see the full list in this chat.
- Local folders order files by filesystem change time so newly imported mail can be found even if its Date header is older. The mail date still determines window eligibility. The connector parses selected email files locally and returns only summaries. [Folder scan limits](connectors.md#review-privacy-and-limits) still apply. Oversized files can keep the result incomplete.

## Catching up while idle

A scheduled local check can read up to three additional batches of 16 older messages in the same run. The extra batches follow only the unfinished pages from the original accounts. They cannot poll for new arrivals, add a source or request a full email. A four-batch run can cover up to 64 older records plus four new arrivals. There is still one chat update and the same limit on preparation for the entire run.

Extra work stops after one minute from the start of reading, during quiet hours, outside the schedule window, after recent chat activity or when another request is waiting. A new foreground job interrupts the extra read or inference. Only fully assessed pages are kept. A manual check uses one batch. A warning in schedule history indicates unfinished coverage and can show how many summaries reached assessment.

## How progress is recorded

The worker reads mail before merging other sources for triage. It commits a page synchronously in the same workspace transaction as successful assessment and reconciliation. A changed, eligible message must have reached assessment before its page can advance. Already observed rows, promotions and messages marked Done do not obstruct progress. A successful empty page can advance too. Cancellation, failed analysis and a rolled-back publication cannot advance a page.

The workspace keeps up to 128 positions and 64 rotation indices in local metadata. Positions are scoped to the channel, grant, lookback and Gmail Inbox or Inbox-plus-Sent selection. They hold digests, timestamps, flags and bounded paging values. Gmail supplies an opaque page token. Outlook supplies a numeric offset extracted from a validated Inbox link. Local positions use a change time and a path hash. For up to 4,096 conversations, the worker also remembers the latest assessed timestamp under a scope-specific thread digest. When an earlier request turns up on a later page, a newer reply already checked in that scope takes precedence. The checkpoint contains no subject, snippet, address, message body, raw file path, provider URL or account credential.

When a continuation fails, the affected mailbox restarts from the first page on a later check. Other mailboxes can keep advancing. A completed scan normally reads just a small amount of unchanged context. The reader checks the first page for changes and begins a new scan after a day to catch delayed imports, label changes and shifts in provider ordering. It finishes a pending scan before starting that periodic pass. Mailboxes can change between requests, so this is best-effort coverage of the recent window.

## Verification

Run `node --test tests/mail-coverage.test.ts tests/mail-coverage-providers.test.ts` from the repository root. The tests use disposable workspaces, local mail files and intercepted provider responses. They require no real accounts or model server.
