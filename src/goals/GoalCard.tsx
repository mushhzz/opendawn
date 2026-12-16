import { Check, CircleNotch, Pause, Play, WarningCircle, ArrowUpRight, Target } from '@phosphor-icons/react'
import { useState } from 'react'
import {
  goalPhase,
  isActiveGoal,
  isRemote,
  modelLabel,
  stepTitle,
  type GoalCard,
  type GoalStep,
} from '../../shared/goals.ts'
import type { Message } from '../../shared/app.ts'
import type { ModelConfig } from '../../shared/providers.ts'
import { useApp } from '../workspace.tsx'
import { FileMark, Submit, cx } from '../ui.tsx'
import RichText from '../Markdown.tsx'
import { GoalModels } from './Models.tsx'
import './goals.css'

type Props = { message: Message; card: GoalCard }

function ContinueGoal({ message, card }: { message: Message; card: GoalCard }) {
  const { mutate } = useApp()
  const pending = card.steps.find((step) => step.status !== 'done')
  const [model, choose] = useState(card.model)
  const [reviewer, review] = useState<ModelConfig | undefined>(card.reviewer)
  const [confirmed, confirm] = useState(false)
  const [guidance, guide] = useState('')
  const [dropNotes, drop] = useState(false)
  const [query, search] = useState(pending?.kind === 'sources' ? pending.instruction : '')
  const check = pending?.kind === 'check'
  const online = (!check && isRemote(model)) || (reviewer && isRemote(reviewer))
  return (
    <div className="goal-recovery">
      <label className="field">
        Instructions for the remaining work
        <textarea
          value={guidance}
          onChange={(e) => guide(e.target.value)}
          maxLength={1500}
          rows={2}
          placeholder="Add a correction or a little more detail (optional)"
        />
      </label>
      {pending?.kind === 'sources' && (
        <label className="field">
          App search terms
          <input
            maxLength={160}
            placeholder="Leave blank for recent items"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
      )}
      {!!card.notes?.length && (
        <label className="goal-consent">
          <input
            type="checkbox"
            checked={dropNotes}
            onChange={(e) => {
              drop(e.target.checked)
              confirm(false)
            }}
          />
          <span>Stop including saved guidance. Finished work may already reflect it.</span>
        </label>
      )}
      <GoalModels
        model={model}
        reviewer={reviewer}
        onChange={(m, r) => {
          choose(m)
          review(r)
        }}
        confirmed={confirmed}
        confirm={confirm}
        planning={!pending}
        reviewOnly={check}
      />
      <Submit
        className="btn small primary"
        disabled={!!online && !confirmed}
        onClick={() =>
          mutate('/goals/' + message.id, {
            action: 'resume',
            revision: card.revision,
            dropNotes: dropNotes || undefined,
            guidance: guidance.trim(),
            model: check ? undefined : model,
            reviewer: reviewer || null,
            query: pending?.kind === 'sources' ? query : undefined,
            confirmOnline: online && confirmed ? true : undefined,
          })
        }
      >
        <Play size={13} weight="fill" />
        Resume goal
      </Submit>
    </div>
  )
}

function StepResult({ message, step }: { message: Message; step: GoalStep }) {
  const { data, go, open } = useApp()
  const file = step.artifact && data.artifacts.find((f) => f.id === step.artifact)
  const web = step.kind === 'web' && message.webSources
  const apps = step.kind === 'sources' && message.sources
  const result = step.result && (
    <div className="goal-result selectable">
      <RichText text={step.result} sources={message.sources} webSources={message.webSources} />
    </div>
  )
  return (
    <>
      {step.revised && <p className="goal-muted">Revised and checked again</p>}
      {file ? (
        <button className="goal-file" onClick={() => go({ view: 'file', id: file.id, channel: file.channel })}>
          <FileMark kind={file.kind} size={16} />
          <span className="truncate">{file.title}</span>
          {file.version !== step.version && <small>Updated</small>}
          <ArrowUpRight size={14} />
        </button>
      ) : step.artifact ? (
        <p className="goal-muted">File removed</p>
      ) : step.note && step.note !== 'Analysis ready' ? (
        <p className="goal-muted">{step.note}</p>
      ) : null}
      {result &&
        (step.kind === 'analysis' && step.result!.length < 760 ? (
          result
        ) : (
          <details>
            <summary>{step.kind === 'email' ? 'Preview draft' : 'Read analysis'}</summary>
            {result}
          </details>
        ))}
      {(web || apps) && (
        <details>
          <summary>View sources</summary>
          <div className="goal-references">
            {web &&
              web.map((item, i) => (
                <a key={item.url} href={item.url} target="_blank" rel="noopener noreferrer" title={item.url}>
                  <span>{i + 1}.</span>
                  <span className="truncate">{item.title}</span>
                  <ArrowUpRight size={13} />
                </a>
              ))}
            {apps &&
              apps.map((item, i) => (
                <button type="button" key={item.id} onClick={() => open({ name: 'source', id: item.id })}>
                  <span>{(message.webSources?.length || 0) + i + 1}.</span>
                  <span className="truncate">{item.title}</span>
                </button>
              ))}
          </div>
        </details>
      )}
    </>
  )
}

export function GoalCardView({ message, card }: Props) {
  const { go, route, open, mutate, confirm } = useApp()
  const [steering, steer] = useState(false)
  const { phase, steps } = card
  const working = phase === 'running' || phase === 'planning'
  const waiting = phase === 'paused' || phase === 'blocked'
  const active = isActiveGoal(phase)
  const completed = steps.filter((step) => step.status === 'done').length
  const concerns = [...new Set(steps.flatMap((step) => step.warnings || []))]
  const action = (action: 'pause' | 'cancel' | 'resume') =>
    mutate('/goals/' + message.id, { action, revision: card.revision })
  const pause = async () => {
    steer(false)
    await action('pause')
  }
  const cancel = () =>
    confirm(
      'Cancel this goal?',
      'Finished files will stay in Make. Any unfinished work and working copies of source excerpts will be discarded.',
      'Cancel goal',
      () => action('cancel'),
    )
  const online = isRemote(card.model) || (!!card.reviewer && isRemote(card.reviewer))
  const guided = steering || online || phase === 'blocked'
  return (
    <section className={cx('goal-card', working && 'goal-busy')} aria-label={'Goal · ' + card.title}>
      <header>
        <span className="goal-status" role="status">
          {working ? <CircleNotch size={17} className="spinning" /> : <Target size={17} />}
          {goalPhase[phase]}
        </span>
        {steps.length > 0 && (
          <span>{phase === 'ready' ? steps.length + ' steps' : completed + ' of ' + steps.length + ' steps'}</span>
        )}
      </header>
      {!!steps.length && (
        <ol className="goal-steps">
          {steps.map((step, i) => (
            <li key={i} data-step={step.status}>
              <span className="goal-number" role="img" aria-label={'Step ' + (i + 1) + ', ' + step.status}>
                {step.status === 'done' ? (
                  <Check size={12} weight="bold" />
                ) : step.status === 'working' ? (
                  <CircleNotch className="spinning" size={14} />
                ) : step.status === 'failed' ? (
                  <WarningCircle size={16} />
                ) : (
                  i + 1
                )}
              </span>
              <div className="goal-step">
                <strong>{stepTitle[step.kind]}</strong>
                {step.status === 'done' ? (
                  <StepResult message={message} step={step} />
                ) : step.status === 'working' && message.activity && message.activity !== stepTitle[step.kind] ? (
                  <p className="goal-muted">{message.activity}</p>
                ) : (
                  step.kind !== 'check' && step.instruction && <p className="goal-muted">{step.instruction}</p>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
      {!!concerns.length && (
        <div className="goal-alert">
          <strong>Double-check these details</strong>
          <ul>
            {concerns.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </div>
      )}
      {card.detail && (phase !== 'complete' || !completed) && (
        <p className={phase === 'blocked' || phase === 'ready' ? 'goal-alert' : 'goal-summary'}>{card.detail}</p>
      )}
      {waiting && guided && <ContinueGoal key={card.revision} card={card} message={message} />}
      {active && (
        <div className="goal-actions">
          {phase === 'ready' && (
            <button className="btn small primary" onClick={() => open({ name: 'goal', id: message.id })}>
              Review plan
            </button>
          )}
          {working && (
            <Submit className="btn small" onClick={pause}>
              <Pause size={13} weight="fill" />
              Pause goal
            </Submit>
          )}
          {waiting && !guided && (
            <>
              <Submit className="btn small primary" onClick={() => action('resume')}>
                <Play size={13} weight="fill" />
                Resume goal
              </Submit>
              <button className="text-btn" onClick={() => steer(true)}>
                Add instructions
              </button>
            </>
          )}
          <button className="text-btn" onClick={cancel}>
            Cancel goal
          </button>
        </div>
      )}
      {phase === 'complete' && message.task && !(route.view === 'task' && route.id === message.task) && (
        <div className="goal-actions">
          <button
            className="btn small"
            onClick={() => go({ view: 'task', id: message.task, channel: message.channel })}
          >
            Ask about this work
            <ArrowUpRight size={13} />
          </button>
        </div>
      )}
      {phase !== 'planning' && (
        <details className="goal-meta">
          <summary>
            {card.modelCalls} model {card.modelCalls === 1 ? 'request' : 'requests'}
          </summary>
          <div>Plan · {modelLabel(card.planner)}</div>
          <div>Work · {modelLabel(card.model)}</div>
          <div>Check · {card.reviewer ? modelLabel(card.reviewer) : 'Built-in checks'}</div>
          {card.revisionAttempt && (
            <div>
              Revision · Step {card.revisionAttempt.step} ·{' '}
              {card.revisionAttempt.result === 'revised'
                ? 'Saved after a second check'
                : card.revisionAttempt.result === 'checking'
                  ? 'Checking a proposed revision'
                  : 'Original kept'}
              <ul>
                {card.revisionAttempt.concerns.map((text, i) => (
                  <li key={i}>{text}</li>
                ))}
              </ul>
            </div>
          )}
          {!!card.notes?.length && <div>Saved guidance · {card.notes.length} selected</div>}
          {!!card.connections?.length && <div>Apps · {card.connections.map((c) => c.name).join(', ')}</div>}
          {!!card.expiresAt && <div>Run window ends {new Date(card.expiresAt).toLocaleString()}</div>}
          {card.instructions?.map((text, i) => (
            <p key={i}>{text}</p>
          ))}
        </details>
      )}
    </section>
  )
}
