import { acceptsEffort, type ModelConfig, type ModelInfo, type ProviderStatus } from '../shared/providers.ts'
import { useEffect, useRef, useState } from 'react'
import { request } from './workspace.tsx'

const effortNames: Record<string, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
  persistent: 'Persistent',
}

function contextLabel(size: number) {
  return (
    (size % 1_000_000 === 0 ? size / 1_000_000 + 'M' : size % 1000 === 0 ? size / 1000 + 'K' : String(size)) +
    ' context'
  )
}

export function modelChoices(status: ProviderStatus, current?: string): ModelInfo[] {
  const lookup = new Map(status.modelInfo?.map((m) => [m.id, m]))
  const choices: ModelInfo[] = []
  const implicit = current === '' || (!status.defaultModel && !status.models.includes('default')) ? '' : 'default'
  if (!status.local) {
    const account = lookup.get('default')
    const resolved = status.modelInfo?.find((m) => m.isDefault)
    const name = account?.name || (resolved ? 'Default · ' + resolved.name : 'CLI default')
    choices.push({ ...resolved, ...account, id: implicit, name })
  } else if (current === '') {
    choices.push({ id: '', name: 'Provider default' })
  }
  for (const id of status.models) {
    if (!id || (!status.local && id === 'default')) continue
    const info = lookup.get(id)
    const name = info?.name ?? id
    choices.push({ ...info, id, name: id.endsWith('[1m]') && !/1m/i.test(name) ? name + ' · 1M context' : name })
  }
  return choices
}

/** A refresh may remove an installed model or a subscription entitlement.
 * Keep the saved choice visible until its owner explicitly picks a replacement. */
export function modelMissing(status: ProviderStatus | undefined, id: string) {
  return (
    !!status?.available &&
    !!id &&
    (status.local || id !== 'default') &&
    !status.models.includes(id) &&
    status.catalogSource !== 'fallback' &&
    status.catalogSource !== 'bundled'
  )
}
export function describeModel(status: ProviderStatus | undefined, model: ModelInfo | undefined, loading: boolean) {
  if (loading) return 'Checking available models…'
  if (!status?.available) return status?.detail || 'Refresh to check for models.'
  if (status.catalogSource === 'fallback')
    return 'Couldn’t read the model list. You can use the CLI default or refresh to try again.'
  if (status.catalogSource === 'bundled')
    return 'These models come with the installed CLI. Refresh to check which ones your account can use.'
  if (!model) return 'This model is no longer listed. Select another model or refresh.'
  const context = model.requestedContext
    ? model.requestedContext.toLocaleString() +
      ' tokens requested' +
      (model.contextWindow && model.requestedContext < model.contextWindow
        ? ' (' + model.contextWindow.toLocaleString() + ' max)'
        : '')
    : model.contextWindow && !model.name.includes('context')
      ? contextLabel(model.contextWindow)
      : ''
  const details = [
    model.resolvedModel,
    model.description?.replace(/\.$/, ''),
    context,
    model.supportsImages ? 'Image input' : '',
  ]
  if (model.supportsAdaptiveThinking) details.push('Adaptive thinking')
  const summary = details.filter(Boolean).join(' · ')
  if (summary) return summary
  if (!status.local) return 'Uses the CLI on this computer. Account limits apply.'
  return status.id === 'ollama'
    ? 'Installed in Ollama on this computer.'
    : 'Listed by your local OpenAI-compatible server.'
}

export function EffortSelect({
  value,
  info,
  onChange,
  label = 'Reasoning effort',
}: {
  value: ModelConfig
  info?: ModelInfo
  onChange: (m: ModelConfig) => void
  label?: string
}) {
  if (value.provider === 'ollama') {
    const options = info?.thinkingOptions ?? []
    const selected = value.ollamaThinking
    if (!options.length && selected === undefined) return null
    const name = label === 'Reasoning effort' ? 'Thinking' : label.replace('effort', 'thinking')
    const display = (v: string | boolean) => (typeof v === 'boolean' ? (v ? 'On' : 'Off') : (effortNames[v] ?? v))
    return (
      <label className="field">
        {name}
        <select
          aria-label={name}
          value={selected === undefined ? '' : JSON.stringify(selected)}
          onChange={(e) => {
            const option = options.find((v) => JSON.stringify(v) === e.target.value)
            const config: ModelConfig = { provider: value.provider, model: value.model }
            if (option !== undefined) config.ollamaThinking = option
            onChange(config)
          }}
        >
          <option value="">Automatic</option>
          {selected !== undefined && !options.includes(selected) && (
            <option value={JSON.stringify(selected)} disabled>
              {display(selected)} (unavailable)
            </option>
          )}
          {options.map((level) => (
            <option key={JSON.stringify(level)} value={JSON.stringify(level)}>
              {display(level)}
            </option>
          ))}
        </select>
      </label>
    )
  }
  const choices: string[] = info?.efforts?.filter((e) => acceptsEffort(value.provider, e)) ?? []
  if (!choices.length && !value.reasoningEffort) return null
  const missing = !!value.reasoningEffort && !choices.includes(value.reasoningEffort)
  const initial = info?.defaultEffort
  return (
    <label className="field">
      {label}
      <select
        aria-label={label}
        value={value.reasoningEffort ?? ''}
        onChange={(e) => {
          const level = e.target.value
          const next: ModelConfig = { provider: value.provider, model: value.model }
          if (acceptsEffort(value.provider, level)) next.reasoningEffort = level
          onChange(next)
        }}
      >
        <option value="">
          {initial && choices.includes(initial) ? 'Default · ' + effortNames[initial] : 'CLI default'}
        </option>
        {missing && (
          <option value={value.reasoningEffort} disabled>
            {effortNames[value.reasoningEffort!] || value.reasoningEffort} (unavailable)
          </option>
        )}
        {choices.map((level) => (
          <option key={level} value={level}>
            {effortNames[level] ?? level}
          </option>
        ))}
      </select>
    </label>
  )
}

/** Mount for one selection only. Switching providers or leaving Settings
 * cancels the probe and discards the previous result. */
export function ModelTest({
  value,
  provider,
  detail,
}: {
  value: ModelConfig
  provider: ProviderStatus
  detail: string
}) {
  const [mode, setMode] = useState<'idle' | 'ask' | 'pending' | 'success' | 'error'>('idle')
  const [feedback, setFeedback] = useState('')
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  async function run() {
    if (active.current) return
    const ac = new AbortController()
    active.current = ac
    setMode('pending')
    try {
      const result = await request<{ elapsed: number }>(
        '/models/test',
        { model: value, ...(!provider.local && { confirmOnline: true }) },
        'POST',
        ac.signal,
      )
      if (ac.signal.aborted) return
      setMode('success')
      setFeedback(
        'Model replied in ' +
          (result.elapsed < 1000 ? result.elapsed + ' ms' : (result.elapsed / 1000).toFixed(1) + ' s') +
          '.',
      )
    } catch (error) {
      if (!ac.signal.aborted) {
        setMode('error')
        setFeedback(error instanceof Error ? error.message : 'The model test failed.')
      }
    } finally {
      if (active.current === ac) active.current = null
    }
  }
  const reset = () => {
    active.current?.abort()
    active.current = null
    setMode('idle')
  }
  return (
    <div className="model-test">
      <small
        id="model-detail"
        role="status"
        className={mode === 'success' ? 'test-ok' : mode === 'error' ? 'test-error' : ''}
      >
        {mode === 'idle'
          ? detail
          : mode === 'ask'
            ? 'Send “Reply OK” to ' +
              provider.name +
              ' online? Account usage applies. No workspace data is included.'
            : mode === 'pending'
              ? 'Waiting for a test reply…'
              : feedback}
      </small>
      <span>
        {mode === 'ask' || mode === 'pending' ? (
          <button className="btn" onClick={reset}>
            {mode === 'pending' ? 'Stop test' : 'Cancel test'}
          </button>
        ) : null}
        {mode !== 'pending' && (
          <button className="btn" onClick={() => (provider.local || mode === 'ask' ? run() : setMode('ask'))}>
            {mode === 'ask' ? 'Run test' : mode === 'idle' ? 'Test model' : 'Test again'}
          </button>
        )}
      </span>
    </div>
  )
}
