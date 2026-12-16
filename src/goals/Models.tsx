import { useEffect, useState } from 'react'
import type { ModelConfig, ModelInfo, ProviderStatus } from '../../shared/providers.ts'
import { EffortSelect, modelChoices, modelMissing } from '../ModelPicker.tsx'
import { isRemote, modelLabel, sameModel } from '../../shared/goals.ts'
import { request } from '../workspace.tsx'

export function goalProviders(model: ModelConfig, reviewer?: ModelConfig) {
  return reviewer && !sameModel(model, reviewer) ? [model, reviewer] : [model]
}

/** A model choice belongs to a single goal. Never change the workspace setting. */
export function GoalModels({
  model,
  reviewer,
  onChange,
  confirmed,
  confirm,
  planning = false,
  reviewOnly = false,
}: {
  model: ModelConfig
  reviewer?: ModelConfig
  onChange: (model: ModelConfig, reviewer?: ModelConfig) => void
  confirmed: boolean
  confirm: (v: boolean) => void
  planning?: boolean
  reviewOnly?: boolean
}) {
  const [catalog, set] = useState<ProviderStatus[]>([])
  const [error, fail] = useState('')
  useEffect(() => {
    const ac = new AbortController()
    request<ProviderStatus[]>('/models', undefined, 'GET', ac.signal)
      .then(set)
      .catch((e) => {
        if (!ac.signal.aborted) fail(e.message)
      })
    return () => ac.abort()
  }, [])
  const key = (m: ModelConfig) => m.provider + '/' + m.model
  const choices = goalProviders(model, reviewer)
  const metadata = new Map<string, ModelInfo>()
  for (const status of catalog) {
    if (!status.available) continue
    const current = choices.find((c) => c.provider === status.id && !c.model)
    for (const info of modelChoices(status, current?.model)) {
      const entry = { model: info.id, provider: status.id }
      metadata.set(key(entry), info)
      if (!choices.some((m) => sameModel(m, entry))) choices.push(entry)
    }
  }
  const options = choices.map((m) => {
    const info = metadata.get(key(m))
    const status = catalog.find((s) => s.id === m.provider)
    const unavailable = status && (!status.available || modelMissing(status, m.model))
    return (
      <option key={key(m)} value={key(m)} disabled={unavailable}>
        {modelLabel({ ...m, model: info?.name ?? m.model })}
        {unavailable ? ' (unavailable)' : ''}
      </option>
    )
  })
  const pick = (id: string) => {
    const choice = choices.find((m) => key(m) === id)
    if (choice) return { provider: choice.provider, model: choice.model }
  }
  const online = (reviewOnly ? (reviewer ? [reviewer] : []) : goalProviders(model, reviewer)).filter(isRemote)
  const missing = choices.filter(
    (m) =>
      [model, reviewer].includes(m) &&
      catalog.some((p) => p.id === m.provider && (!p.available || modelMissing(p, m.model))),
  )
  return (
    <div className="goal-models">
      <div className="goal-model-row">
        {!reviewOnly && (
          <div className="goal-picker">
            <label className="field">
              {planning ? 'Plan with' : 'Work with'}
              <select
                aria-label={planning ? 'Plan with' : 'Work with'}
                value={key(model)}
                onChange={(e) => {
                  const chosen = pick(e.target.value)
                  if (chosen) onChange(chosen, reviewer)
                  confirm(false)
                }}
              >
                {options}
              </select>
            </label>
            <EffortSelect
              label={planning ? 'Planning effort' : 'Work effort'}
              info={metadata.get(key(model))}
              value={model}
              onChange={(chosen) => onChange(chosen, reviewer)}
            />
          </div>
        )}
        {!planning && (
          <div className="goal-picker">
            <label className="field">
              Final check
              <select
                aria-label="Final check"
                value={reviewer ? key(reviewer) : ''}
                onChange={(e) => {
                  onChange(model, pick(e.target.value))
                  confirm(false)
                }}
              >
                <option value="">Built-in checks</option>
                <optgroup label="Also ask a model">{options}</optgroup>
              </select>
            </label>
            {reviewer && (
              <EffortSelect
                label="Review effort"
                info={metadata.get(key(reviewer))}
                value={reviewer}
                onChange={(chosen) => onChange(model, chosen)}
              />
            )}
          </div>
        )}
      </div>
      {reviewer && (
        <p className="form-note">
          A separate request checks the results against your goal and evidence. Longer files and earlier outputs
          may be excerpted.
        </p>
      )}
      {!!online.length && (
        <label className="goal-consent">
          <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.target.checked)} />
          <span>
            Allow {online.map(modelLabel).join(' and ')} to receive{' '}
            {planning ? 'my goal' : 'my goal, attachments, selected sources, saved guidance and work so far'}{' '}
            online. Subscription usage may apply.
          </span>
        </label>
      )}
      {!!missing.length && (
        <p className="goal-alert" role="status">
          {missing.map(modelLabel).join(' and ')} may be unavailable. Check Models in Settings or choose another
          model.
        </p>
      )}
      {error && (
        <p className="goal-alert" role="status">
          {error}
        </p>
      )}
    </div>
  )
}
