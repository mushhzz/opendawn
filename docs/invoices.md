# Unpaid invoices and agreement follow-ups

Open **Plugins → Small business**. Choose **Unpaid invoices** for a local CSV, sample or one-time Stripe check. Choose **QuickBooks Online** or **Docusign** for a saved report. The review has no payment or invoice editing controls.

## Prepare reminders

1. Check the source name, time of import and workspace time zone above the list. Choose **Overdue** for balances with a due date before the day of the check. Due today, future and undated invoices remain available under **All unpaid**.
2. Search by invoice ID, customer name or email. Select one or up to 20 eligible invoices. Each currency has a separate subtotal. Once you select invoices the subtotals reflect your selection. Changing the filter or search clears the selection.
3. Choose **Review reminder** to read the exact recipient, subject and body for each invoice. Check the latest balance and recipient before continuing. Returning to the list keeps your selection.
4. Choose **Save draft in chat**. Each invoice gets a separate local email draft. You can edit it, download it as an email file or choose a connected Gmail account with send permission. Sending requires another explicit review for each email. There is no bulk send.

The wording is generated locally from the invoice reference, remaining balance and optional due date. No model call is needed. The plugin omits payment links, bank details, customer-provided notes and the other recipients. A missing or invalid email address or automatic collection prevents selection. OpenDawn also checks for a pending draft to the same recipient with the same subject. If saving stops partway through, check chat before starting again.

Closing the plugin or choosing another source clears the list. OpenDawn keeps no invoice database, upload history, automatic sync or background reminder job. Emails you explicitly save are ordinary local chat records. They contain the recipient, reference, amount and due date you reviewed. They remain in the workspace after you close the plugin.

## Local CSV

Choose **Download sample CSV** for a template with fictional customers and reserved example email addresses. **Try sample data** opens the same example directly and gives drafts a sample label. The browser parses a selected file in memory. It never uploads the file to OpenDawn or Stripe.

Use a UTF-8, comma-separated file with a header, up to 500 invoice rows, 40 columns and 1 MiB. Quote values containing commas. Column order is flexible.

| Column              | Meaning                                                                                                                                                                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `invoice_id`        | A unique reference, such as `INV-1402`. An `invoice_number` column can stand in for the ID. If both are present, the number is used in reminders.                                                     |
| `customer_name`     | Optional display name.                                                                                                                                                                                |
| `customer_email`    | One plain email address. Leave a cell blank to view the balance without drafting a reminder.                                                                                                          |
| `currency`          | Three-letter currency code such as AUD, EUR, JPY or USD.                                                                                                                                              |
| `amount_remaining`  | Major units still unpaid, such as `145.50` for USD or `3000` for JPY. Use a decimal point without currency symbols or grouping separators. For a partially paid invoice enter the net unpaid balance. |
| `due_date`          | A real calendar date in `YYYY-MM-DD` format, or a blank cell. The date determines the overdue filter.                                                                                                 |
| `status`            | Use `open`, `unpaid`, `partially_paid`, `past_due` or `overdue`. Closed, paid, void, draft, uncollectible and zero-balance invoices are skipped.                                                      |
| `collection_method` | Optional. Use `send_invoice` for manual collection or `charge_automatically` for automatic charges. Omit this column only when every invoice is manually collected.                                   |

Duplicate IDs, unsupported currencies, invalid dates and unknown statuses are reported with row numbers. Correct the original file and import it again. This template uses major units. The dedicated QuickBooks and Docusign readers below accept the original English report headings.

## QuickBooks Online

1. In QuickBooks Online, run **Reports → Open Invoices** for one company and one currency. Export a current report as CSV where available. For a spreadsheet export, save just the report sheet as a UTF-8 CSV. See [Intuit’s report export instructions](https://quickbooks.intuit.com/learn-support/en-us/help-article/customize-reports/report-invoices-due-specific-day/L71nyBcry_US_en_US) and the [Open Invoices example on page 83](https://quickbooks.intuit.com/oidam/intuit/sbseg/en_us/quickbooks-online/pdfs/QuickBooks-Priority-Circle-Online-Manual.pdf/#page=83).
2. Keep **Transaction Type**, **Num**, **Due Date** and **Open Balance**. Use customer headings or a **Customer** column. Include billing email, currency, invoice status and AutoPay if available. Check the report currency yourself if the file omits it. A report with mixed currency codes needs separate exports.
3. In OpenDawn, choose **QuickBooks Online**. Enter the three-letter currency and select the date format. ISO dates always work. For slash dates, explicitly choose month first or day first. Amounts use a decimal point. Quote amounts with grouping commas.
4. Choose **Check details** beside one invoice. Check the latest balance, credits, collection method and address in QuickBooks. Supply one billing address if missing. Correct invalid addresses at the source. Confirm manual collection, then select the invoice and review the reminder before saving. Each invoice needs its own confirmation.

OpenDawn reads the remaining balance. It skips credit memos, totals, zero balances and closed invoices. A credit on a separate row does not reduce another invoice automatically. Duplicate invoice numbers, unknown statuses and invalid amounts require review. Automatic collection, missing customer details and invalid billing addresses prevent selection. **Try example report** uses fictional USD balances and labels any saved drafts as samples.

## Docusign

1. Run the [Envelope Recipient Report](https://support.docusign.com/s/document-item?bundleId=cnu1642812012214&language=en_US&topicId=kdr1581533675526.html) for one sender account. Choose a sent-date range covering the requests you want to review. Include every routing step and recipient. [Download the CSV](https://support.docusign.com/s/document-item?_LANG=enus&bundleId=cnu1642812012214&language=en_US&topicId=xon1578456436425.html) and unzip it first if needed.
2. Keep **Envelope ID**, **Subject**, **Status**, **Sender Name**, **Recipient Name**, **Routing Order**, **Action** and **Sent On**. The standard report supports review. Add **Recipient Type** to distinguish signers. For drafts, also include **Sender Email**, **Sender Account ID**, **Recipient Email** and **Delivery Method**.
3. Choose **Docusign**. Enter your own sender email to enable matching drafts, or leave it blank for review only. This is a check against the file. It does not authenticate your identity or connect an email account. Reports with several sender accounts are rejected.
4. Search by subject, sender, envelope ID, recipient name or eligible email. Choose **Awaiting signature** to see signers at the current routing step. Copy an envelope ID to look it up in Docusign and verify the latest status. **Review follow-up** previews one email. Save it to chat only after checking the recipient.

OpenDawn groups parallel recipients on the same envelope and step. **Sent** means a request was sent and **Viewed** corresponds to Docusign’s Delivered action. Completed, declined, voided and future requests are excluded. Inconsistent status or routing data can exclude an entire envelope. A draft requires an identified active step, a matching sender, a distinct signer email and email-only delivery. A missing role keeps the record in review only. The message refers to the last eight characters of the envelope ID and excludes the subject, signing link, other recipients and document content.

## How private reports work

Both readers work offline on a single English, comma-separated UTF-8 CSV of up to 1 MiB, 40 columns and 500 rows, including customer groups and totals. Up to ten title rows can precede the header. Import a fresh export whenever you want updated results. Closing the plugin or choosing another source clears the in-memory report. Your original file and any drafts you explicitly saved remain. OpenDawn never sends the report to a server or model, registers a connection, checks it in the background, changes provider records, signs an agreement or collects a payment.

The [QuickBooks accounting scope](https://static.developer.intuit.com/output_html/qbo/docs/learn/scopes.html) grants broader accounting access than this review needs. Docusign uses the [signature scope](https://developers.docusign.com/platform/auth/reference/scopes/) for most eSignature operations and requires a [production integration key](https://developers.docusign.com/platform/go-live/). Its [envelope status change API](https://developers.docusign.com/docs/esign-rest-api/reference/envelopes/envelopes/liststatuschanges/) returns changes within a selected window. A limited window can miss an older pending request. These local readers need no OAuth grant or API token.

## Optional Stripe check

In the Stripe Dashboard, [create a restricted key](https://docs.stripe.com/keys) for the intended account and environment. Grant **Invoices → Read** and leave the other permissions off. Use the server environment variable `OPENDAWN_STRIPE_READ_KEY` and restart the local server. Keep the key out of chat, client configuration and the repository. The plugin accepts only restricted `rk_test_` or `rk_live_` keys. These prefixes identify the environment and key type. They do not prove which permissions you granted. `OPENDAWN_LOCAL_ONLY=1` disables Stripe even when a key is present.

The setup screen checks local configuration only. **Check Stripe** makes a read-only [list invoices](https://docs.stripe.com/api/invoices/list) request filtered to `open`. OpenDawn uses a fixed HTTPS endpoint with [server-side authorization](https://docs.stripe.com/api/authentication), refuses redirects and performs no automatic retries. It reads up to four pages of 50 invoices in creation order, newest first. The response budget is 12 MiB across all pages and the overall timeout is 18 seconds. A partial list is marked. An error discards all pages.

The server returns a limited set of [invoice fields](https://docs.stripe.com/api/invoices/object), including `amount_remaining`, invoice ID and number, customer name, recipient, collection method and due date. It omits links, full invoice documents, metadata and keys. The table converts due timestamps into calendar dates in the workspace time zone. Balances follow [Stripe’s currency units and exceptions](https://docs.stripe.com/currencies), including zero-decimal currencies and the special representations of ISK and UGX. Test mode is labeled in both the list and the email subjects.

## Verification

Run `node --test tests/invoices*.test.ts`. The fixtures use synthetic rows, a mocked Stripe transport, an isolated local workspace and a headless browser. They test grouped QuickBooks exports, ambiguous Docusign routing and ownership, private field exclusion, duplicate drafts, filtering, currency formatting, restricted Stripe credentials, pagination, failed saves and individual email review. No live account or mail delivery is required.
