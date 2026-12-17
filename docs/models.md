# Choosing a model

Open **Settings → Models** and choose a provider. **Refresh providers** reads its current catalog. Pick a listed model, select an optional effort or thinking setting, and choose **Use model**. OpenDawn keeps the current choice until you save. If a refresh drops a model from the list, its saved ID stays visible. No background job silently switches to a different provider.

| Provider | How choices are found | Options |
| --- | --- | --- |
| Ollama | [Installed tags](https://docs.ollama.com/api/tags) and bounded local model metadata requests | Quantization, image support, requested context size and [thinking controls](https://docs.ollama.com/capabilities/thinking) when available |
| Local API | Model IDs returned by the configured loopback server’s `/v1/models` endpoint | Input and context details when provided |
| Codex | The installed app server’s paginated [model list](https://learn.chatgpt.com/docs/app-server) | Display name, image input, reported default and per-model reasoning levels |
| Claude Code | The installed client’s [supported model information](https://code.claude.com/docs/en/agent-sdk/typescript#modelinfo) | Runnable aliases, their resolved names, extended context and supported effort levels |

**Test model** sends a fixed connection test with the two words “Reply OK”. It never attaches the current conversation, files or personal instructions. An online test asks before contacting the provider and can consume subscription usage. The test reports whether the CLI completed a text reply, with elapsed time. It does not change the workspace model. Close Settings, select another option or choose **Stop test** to cancel.

**Run two local tasks at once** is off by default. Enable it if the local model server has enough memory for two contexts. OpenDawn can then work in two chats, or prepare separate replies for two recipients after checking their shared task. Each writer sees only its recipient’s message. Work in one chat stays in order, scheduled scans take turns, and a local model test or draft preview needs the local model to itself. Turning this off lets active requests finish. The local server may still process requests one at a time.

**Automatic** lets OpenDawn choose thinking for each local task. An explicit Ollama choice must still be offered when work runs. OpenDawn requests up to 32,768 context tokens from Ollama, even if the model reports a larger trained limit. An older Ollama build may expose just an on/off capability. CLI defaults let the installed provider choose. An explicit override uses [Codex configuration](https://developers.openai.com/codex/config-reference/) or [Claude Code’s effort flag](https://code.claude.com/docs/en/cli-reference). Switching models clears the previous override. These controls are separate from conversational preferences about short or thorough answers.

Signing in, reading a model list and generating a response are separate operations. If the app server is unavailable, the UI labels Codex’s bundled suggestions. If a CLI cannot list its models, its default remains available. A refresh sends no chat turn. The subscription CLIs may contact their own services for account and model information. See the [provider design notes](t3code.md) for the exact checks and fallbacks.

## Keep model inference on the machine

The default is [Qwen 3.5 4B](https://ollama.com/library/qwen3.5:4b) through Ollama. The installed quantized build used here takes about 3.3 GB on disk and supports images. Start Ollama and install the model once.

```sh
ollama pull qwen3.5:4b
ollama list
```

Select **Ollama** and refresh the model list after installing another chat model. Local inference requires the model server to be running. The adapter checks the installed catalog and model metadata before sending conversation content. It excludes cloud tags, known remote aliases and embedding-only entries. The server uses the [Ollama chat API](https://docs.ollama.com/api/chat) with a 32,768-token context request. It accepts optional [structured output schemas](https://docs.ollama.com/capabilities/structured-outputs) and can request [thinking](https://docs.ollama.com/capabilities/thinking) on models that support it. The interface receives answer text only.

For LM Studio or another compatible local service, start its server and load a chat model. Choose **Local API**. The server must expose a model list and [streaming chat completions](https://lmstudio.ai/docs/developer/openai-compat/chat-completions). Images and JSON mode depend on the selected model and runtime. A local service can forward requests elsewhere, so choose one you trust and check its own settings.

| Server environment variable | Default                    | Effect                                                                            |
| --------------------------- | -------------------------- | --------------------------------------------------------------------------------- |
| `OPENDAWN_OLLAMA_URL`           | `http://127.0.0.1:11434`   | Local Ollama server root                                                          |
| `OPENDAWN_OPENAI_BASE_URL`      | `http://127.0.0.1:1234/v1` | Compatible local API base, including its version path                             |
| `OPENDAWN_OPENAI_API_KEY`       | Unset                      | Optional bearer secret for that compatible service only                           |
| `OPENDAWN_LOCAL_ONLY`           | Unset                      | Set to `1` to disable both online model adapters, including authentication checks |

The application accepts only loopback addresses for both local services. It refuses redirects, embedded credentials and URL query strings. It never fails over from a local model to an online provider. `OPENDAWN_LOCAL_ONLY` controls model requests. Browser visits, connected services and installer downloads have separate network behavior.

## Optional online providers

Choosing **Claude Code** or **Codex** sends the request to the corresponding online service. Requests can include earlier messages, selected project files, attachments, memory, connected records and browser excerpts. The choice also applies to subsequent background jobs using that model. Check your provider's account, usage and billing settings before enabling either option.

Install the official CLI separately and sign in using its own interactive flow. The app checks for a Claude account session or a ChatGPT login and refuses API-key-only sessions. It never starts login, imports passwords, or copies account tokens. If a login expires, sign in again in your terminal and refresh the model list.

| CLI                                                          | Sign in             | Check status         | Generation                                                                                                |
| ------------------------------------------------------------ | ------------------- | -------------------- | --------------------------------------------------------------------------------------------------------- |
| [Claude Code](https://code.claude.com/docs/en/cli-reference) | `claude auth login` | `claude auth status` | Print mode, safe mode, empty tool list and a new non-persistent session                                   |
| [Codex](https://learn.chatgpt.com/docs/non-interactive-mode) | `codex login`       | `codex login status` | Ephemeral, read-only exec with user configuration, shell, web search, apps, hooks and delegation disabled |

The server launches a fresh local CLI process per turn in a private temporary directory. It passes user content through standard input, keeps temporary system instructions and Codex image files private, and removes the directory when the process ends. It suppresses raw stderr and account details. Claude Code can stream text increments. Codex exec provides its final message after generation. Installed CLIs, account policies and online services determine availability, limits and provider-side retention. A signed-in status alone cannot verify that a model will answer. Use these adapters only on your own personal installation. See [Anthropic's credential use guidance](https://code.claude.com/docs/en/legal-and-compliance).

## Verification

```sh
node --test tests/providers.test.ts tests/claude-catalog.test.ts tests/codex-catalog.test.ts
npx playwright test e2e/model-catalog.spec.ts
OPENDAWN_TEST_OLLAMA=1 node --test tests/providers-live.test.ts
```

The first command uses temporary loopback services and test executables. It exercises credential isolation, cancellation, malformed responses, schema delivery and stale model selections without requiring a login. The second command uses a real local Ollama instance, the default model and its OpenAI-compatible endpoint. It checks a synthetic PNG, JSON output, streaming and cancellation.

A development Mac running Ollama 0.30.10, Codex 0.177.1 and Claude Code 2.1.346 listed one local model, nine Codex models and five Claude choices, including the account default. The counts vary by installation and account. Qwen and Codex both returned text and identified a synthetic image. A separate Codex test used an enumerated ID and explicit low effort. The OpenAI-compatible test used Ollama’s compatibility endpoint. Claude Code reported a valid login and successfully listed models, but generation returned HTTP 503 during validation. The automated CLI fixtures cover successful and interrupted responses.

## Models for a longer job

[Goals](goals.md) use the workspace model to propose a plan. The plan editor lets you choose a worker and an optional reviewer for that job. The reviewer is another generation, even if you choose the same model. Picking an online worker or reviewer requires approval for the inputs it may receive. After an interruption, inspect the provider and the goal before resuming. The model selection for ordinary chat remains unchanged.

A local goal can use one optional revision attempt. If the reviewer identifies a specific eligible step, OpenDawn asks the worker for a candidate and checks the work again before saving it. Built-in warnings remain visible. Long source and output excerpts may be incomplete. Check the original evidence yourself.

## Check startup and local model readiness

`npm run doctor` checks the local Node runtime, SQLite support, direct packages, production client assets, Playwright headless shell, Whisper cache and default Ollama model layer sizes. It reads local files only. It never installs software, starts a service, opens the workspace database, loads a model or runs inference. It checks file presence and sizes without hashing the weights.

| Command                             | Additional checks                                                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `npm run doctor -- --dev`           | Require development dependencies and allow an unbuilt production client.                                                  |
| `npm run doctor -- --models`        | Fetch just the model lists from configured loopback endpoints.                                                            |
| `npm run doctor -- --require-local` | Also exit unsuccessfully if neither catalog lists a local chat model.                                                     |
| `npm run doctor -- --accounts`      | Run the installed CLI sign-in status commands in temporary working folders. Their own account and network settings apply. |
| `npm run doctor -- --all`           | Include both catalog and account checks.                                                                                  |
| `npm run --silent doctor -- --json` | Emit JSON suitable for scripts.                                                                                           |

Options can be combined. Set `OPENDAWN_LOCAL_ONLY=1` to suppress all account checks. Missing optional features produce warnings. Required checks return exit status 1 on failure. The tool reports no account identifiers or credentials. Catalog visibility and a CLI login do not guarantee that generation will succeed.

For live offline sheet and slide tests with disposable data, run `OPENDAWN_LOCAL_ONLY=1 OPENDAWN_TEST_STRUCTURED=1 node --test tests/structured-live.test.ts`. Generated files use flat JSON, validated row widths and slide counts, plus one format retry on Ollama. Review facts and numbers before relying on generated content.
