# What OpenDawn learned from T3 Code

I reviewed [T3 Code at f6531e4](https://github.com/pingdotgg/t3code/tree/f6531e4484f9b1bb3ac8f1a44381204ba09a1913) as a reference for the layer that connects a local application to several model providers. OpenDawn has no dependency on T3, its settings, cache, threads or credentials.

## Model discovery

The useful separation in T3 is between a provider, the model that runs a turn and the options that particular model accepts.

| T3 source | What it demonstrates | OpenDawn implementation |
| --- | --- | --- |
| [CodexProvider](https://github.com/pingdotgg/t3code/blob/f6531e4484f9b1bb3ac8f1a44381204ba09a1913/apps/server/src/provider/CodexProvider.ts#L521-L537) | Consume every page of the app server’s model list. | [Codex catalog](../server/providers/codex-catalog.ts) performs the stdio handshake, requests visible OpenAI models, follows cursors and discards duplicates. Repeated cursors, excessive output or a mismatched request ID end discovery. |
| [Codex capability mapping](https://github.com/pingdotgg/t3code/blob/f6531e4484f9b1bb3ac8f1a44381204ba09a1913/apps/server/src/provider/CodexProvider.ts#L258-L280) and [turn settings](https://github.com/pingdotgg/t3code/blob/f6531e4484f9b1bb3ac8f1a44381204ba09a1913/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L924-L937) | A reasoning level belongs to a specific model. Defaults can vary. | The [shared picker](../src/ModelPicker.tsx) offers the reported levels. A different model resets the override. OpenDawn follows the CLI’s reported default without T3’s family-specific override. |
| [ClaudeModelCatalog](https://github.com/pingdotgg/t3code/blob/f6531e4484f9b1bb3ac8f1a44381204ba09a1913/apps/server/src/provider/ClaudeModelCatalog.ts#L196-L231) and [ClaudeAdapter](https://github.com/pingdotgg/t3code/blob/f6531e4484f9b1bb3ac8f1a44381204ba09a1913/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts#L2852-L2862) | The CLI’s alias, resolved version, extended context suffix and chosen effort have distinct roles. | The [Claude catalog](../server/providers/claude-catalog.ts) keeps the runnable value. Users can select the account default and see its current version. A 1M option keeps its literal suffix. |
| [ProviderRegistry](https://github.com/pingdotgg/t3code/blob/f6531e4484f9b1bb3ac8f1a44381204ba09a1913/apps/server/src/provider/ProviderRegistry.ts#L278-L318) | An incomplete probe differs from a complete account listing. | OpenDawn labels a bundled list separately and never writes an automatic replacement to preferences. Authentication, catalog discovery and the optional reply test have separate results. |

The [Codex app server](https://learn.chatgpt.com/docs/app-server) documents the `model/list` operation. Claude Code exposes [model information through its SDK](https://code.claude.com/docs/en/agent-sdk/typescript#modelinfo). OpenDawn asks the installed CLI for the SDK initialization response on standard input. This transport can change with the installed release. A version that cannot return supported choices still offers the CLI default. No turn is submitted during discovery.

The [subprocess wrapper](../server/providers/catalog-process.ts) applies time, size and environment limits to both CLIs. The projection is deliberately small. Raw manifests can carry instructions, tool definitions, account fields, rates and settings that do not belong in a model menu. Steady-state discovery uses no file watcher and never opens another application’s cache. The [local adapter](../server/providers/local.ts) uses the same public result shape for Ollama and OpenAI-compatible endpoints.

## Session and recovery decisions

T3 manages long-running native coding sessions. For example, its [Claude resume logic](https://github.com/pingdotgg/t3code/blob/f6531e4484f9b1bb3ac8f1a44381204ba09a1913/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts#L1473-L1483) locates a valid message before a cancelled tail. Its [Codex resume path](https://github.com/pingdotgg/t3code/blob/f6531e4484f9b1bb3ac8f1a44381204ba09a1913/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L8860-L8876) works with the provider’s thread, and [steering](https://github.com/pingdotgg/t3code/blob/f6531e4484f9b1bb3ac8f1a44381204ba09a1913/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L10009-L10025) identifies the intended active turn.

OpenDawn owns the durable conversation, staged files, approved source list and completed steps in local SQLite. [Goal decisions](../server/goals/state.ts) carry a revision and use the pending step to decide which model receives work. Restarting a paused goal preserves completed outputs. An interrupted model call starts again from its saved inputs. The application cannot resume a half-generated answer at the next token. A permission change can invalidate old source material before a reviewer runs.

Each subscription invocation remains disposable and tool-free. This keeps a previous thread’s attachments, browser context and private instructions out of unrelated work. Commands, external sends and project writes still go through OpenDawn’s own explicit reviews. The same model choice can be used for the worker and the final check, with separate effort controls and calls.

## Reproduce the checks

- [Codex fixtures](../tests/codex-catalog.test.ts) cover pagination, hidden models, repeated cursors, invalid data, the bundled list, auth and cancellation.
- [Claude fixtures](../tests/claude-catalog.test.ts) cover the control handshake, alias resolution, supported efforts, output projection and subprocess cleanup.
- [Generation tests](../tests/providers.test.ts) verify the arguments sent to both executables. [Picker tests](../e2e/model-catalog.spec.ts) cover selection, persistence, opt-in and removing a model while Settings is open.
- On a machine with both signed-in CLIs, run `OPENDAWN_TEST_MODEL_CATALOG=1 npx playwright test e2e/model-catalog.spec.ts` after building the client. The installed-provider case only reads the model lists. The other cases use synthetic accounts and stubbed replies.

See [Choosing a model](models.md) for operating instructions and [OpenMausBot](openmausbot.md) for the separate investigation into longer tasks and verification.
