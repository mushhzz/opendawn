import assert from 'node:assert/strict'
import { DEFAULT_MODEL, type ModelConfig, type ModelRequest } from '../shared/providers.ts'
import { streamModel } from '../server/providers/index.ts'
import type { Store } from '../server/store.ts'

// Used only by opt-in tests in disposable workspaces. Keep Ollama as the
// default, or use the same explicitly named loopback model as agent-live.
const name = process.env.OPENDAWN_TEST_AGENT_MODEL
const model: ModelConfig = name ? { provider: 'openai', model: name } : DEFAULT_MODEL

export function useLiveModel(store: Store) {
  store.meta('preferences', { ...store.settings, model, notifications: false, sounds: false })
}

export async function* liveStream(request: ModelRequest) {
  assert.equal(request.config.provider, model.provider)
  assert.equal(request.config.model, model.model)
  yield* streamModel(request)
}
