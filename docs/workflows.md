# Workflows

Save a sequence of steps from one chat and run it again with fresh inputs. A workflow can produce the same outputs as an ordinary goal, including analysis, documents, spreadsheets, slides and email drafts.

## Teach a workflow

1. Open **Workflows** in an ordinary chat and choose **Teach a workflow**, or type `/teach`.
2. Select your requests or a goal plan. A request with related tasks can give you several steps. Choose **Review steps** to change their order, instructions and output types. You can also start blank.
3. Name the workflow, for example **Weekly update**. Select a phrase such as “Acme” and choose **Make input**. Enter “Client” and choose **Replace text** to change every matching occurrence to `{{Client}}`. You can also type placeholders directly.
4. Review the final text and remove private details. Choose **Save workflow**.

The same input name in several steps asks for one value. Input names start with an English letter and can contain letters, numbers, spaces, underscores and hyphens. Names are case insensitive. Each workflow has up to seven steps, eight inputs and one email draft.

## Run, change or remove a workflow

Type `/workflow Weekly update` or `Run my Weekly update workflow` in the original chat. Choose the workflow, enter this run’s values and check the preview. **Review plan** creates a fresh goal in chat. It makes no model request. Choose any sources and model in the goal editor, then choose **Start goal**. Email remains an unsent draft for separate review.

Use `/workflows` to inspect, rename, edit or delete saved workflows. Changing or removing a workflow leaves previous goals, files and messages intact. Removing the channel or resetting the workspace also removes its workflows.

## Privacy

The picker works locally on visible requests and goal instructions in the chosen channel. It never records the screen, watches other apps, reads web pages or sends examples to a model. Attachments, assistant answers, source excerpts, search terms, hidden task messages, tool results, credentials and approval grants have no fields in a template. The editor blocks common credential formats, links, email addresses and hidden characters. Review the text yourself, since pattern checks cannot identify every private detail.

Saving stores the name and reviewed output instructions in the local workspace, alongside the channel, identifier and revision. Templates stay outside ordinary workspace snapshots, conversation recall and the companion API. Each run stores its expanded instructions and optional context with the new goal. Choose sources and online model access again for each run.

## Desktop API

All endpoints use the existing desktop request helper and workspace header. Mutations require same-origin JSON. A saved workflow has `id`, `channel`, `revision`, `name` and `steps`. Each step has just `kind` and `instruction`.

| Route                          | Input                                                   | Result                          |
| ------------------------------ | ------------------------------------------------------- | ------------------------------- |
| `GET /api/workflows?channel=…` | Active ordinary channel                                 | Saved workflows in this channel |
| `POST /api/workflows`          | `{channel, name, steps}`                                | Saved workflow                  |
| `PUT /api/workflows/:id`       | `{channel, revision, name, steps}`                      | Updated workflow                |
| `DELETE /api/workflows/:id`    | `{channel, revision}`                                   | HTTP 204                        |
| `POST /api/workflows/:id/run`  | `{channel, revision, values, context?, idempotencyKey}` | Ready goal message              |

Run values are plain strings in the order returned by `workflowInputs(steps)`. Reuse the same UUID for a retry of the same request. Stale revisions and altered retries are rejected. Starting, cancellation, individual draft approvals and subsequent work use the existing goal mechanisms.

Run the fixture tests with `node --test tests/workflows.test.ts tests/workflows-ui.test.ts`.
