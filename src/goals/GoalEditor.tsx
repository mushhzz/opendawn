import { ArrowDown, ArrowUp, CheckCircle, Globe, PlugsConnected, Plus, X } from '@phosphor-icons/react'
import { useState } from 'react'
import { comparisonUrl, researchSourceLimit } from '../../shared/browser.ts'
import {
  deliverables,
  goalCreditLimit,
  goalNoteLimit,
  goalNoteChars,
  type GoalNote,
  goalStepLimit,
  isRemote,
  stepDrafts,
  stepTitle,
  type GoalCard,
  type StepDraft,
  type Deliverable,
} from '../../shared/goals.ts'
import type { Message } from '../../shared/app.ts'
import type { ModelConfig } from '../../shared/providers.ts'
import { WebSearch } from '../browser/WebSearch.tsx'
import { useApp } from '../workspace.tsx'
import { IconButton, Item, Menu, Modal, Submit, Switch } from '../ui.tsx'
import { GoalModels, goalProviders } from './Models.tsx'
import { modelLabel } from '../../shared/goals.ts'
import './goals.css'

const kindNames: Record<Deliverable, string> = {
  analysis: 'Analysis',
  document: 'Document',
  slides: 'Slides',
  sheet: 'Spreadsheet',
  email: 'Email draft',
  whiteboard: 'Whiteboard',
  page: 'Web page',
  data: 'Chart and data',
  design: 'Design',
  motion: 'Motion',
}
type Editable = StepDraft & { key: string }

export function GoalEditor({ card, message }: { card: GoalCard; message: Message }) {
  const { data, open, mutate } = useApp()
  const task = data.tasks.find((t) => t.id === message.task)
  const request = task?.prompt || ''
  const selected = card.steps.find((step) => step.kind === 'sources')
  const [apps, enableApps] = useState(!!selected)
  const [connections, choose] = useState<string[]>([])
  const [web, enableWeb] = useState(card.steps.some((step) => step.kind === 'web'))
  const [query, setQuery] = useState(selected?.instruction || '')
  const [search, setSearch] = useState(false)
  const [notes, selectNotes] = useState<GoalNote[]>([])
  const saved = data.notes.filter((n) => n.enabled && (n.kind !== 'memory' || data.settings.memory))
  const stale = notes.some((pin) => !saved.some((n) => n.id === pin.id && n.updatedAt === pin.updatedAt))
  const length = saved.reduce((size, n) => size + (notes.some((p) => p.id === n.id) ? n.body.length : 0), 0)
  const [model, pick] = useState(card.model)
  const [reviewer, checkWith] = useState<ModelConfig | undefined>(card.reviewer)
  const [confirmed, confirm] = useState(false)
  const [revise, setRevise] = useState(false)
  const [steps, edit] = useState<Editable[]>(() =>
    card.steps
      .filter((step) => deliverables.some((k) => k === step.kind))
      .map(({ kind, instruction }, i) => ({ kind, instruction, key: String(i) })),
  )
  const available = data.connectors.filter(
    (c) => (!c.apple || c.appleStatus === 'connected') && c.sources.some((s) => s !== 'tool'),
  )
  const toggle = (id: string) => {
    choose((ids) => (ids.includes(id) ? ids.filter((c) => c !== id) : [...ids, id]))
    confirm(false)
  }
  const providers = goalProviders(model, reviewer)
  const online = providers.some(isRemote)
  const empty = steps.some((s) => !s.instruction.trim())
  const duplicate = steps.some((s, i) =>
    steps
      .slice(0, i)
      .some(
        (prev) =>
          prev.kind === s.kind &&
          (s.kind === 'email' || s.instruction.trim().toLowerCase() === prev.instruction.trim().toLowerCase()),
      ),
  )
  const changed = apps && connections.some((id) => !available.some((c) => c.id === id))
  const disabled =
    !steps.length ||
    empty ||
    duplicate ||
    changed ||
    stale ||
    length > goalNoteChars ||
    (online && !confirmed) ||
    (apps && !connections.length)
  const promptUrls = request.match(/https:\/\/[^\s<>"'\[\]]+/gi) || []
  const seeds = [
    ...new Set(promptUrls.map((url) => comparisonUrl(url.replace(/[).,;]+$/, ''))).filter(Boolean)),
  ].slice(0, researchSourceLimit)
  function move(i: number, offset: number) {
    const next = [...steps]
    next.splice(i + offset, 0, ...next.splice(i, 1))
    edit(next)
  }
  function update(step: Editable, patch: Partial<StepDraft>) {
    edit(steps.map((s) => (s.key === step.key ? { ...s, ...patch } : s)))
  }
  async function start(token?: string) {
    if (disabled) return false
    const plan: StepDraft[] = []
    if (web) plan.push({ kind: 'web', instruction: stepDrafts.web })
    if (apps) plan.push({ kind: 'sources', instruction: query })
    plan.push(...steps.map(({ kind, instruction }) => ({ kind, instruction: instruction.trim() })))
    const started = await mutate('/goals/' + message.id, {
      action: 'start',
      revision: card.revision,
      steps: plan,
      connections: apps ? connections : [],
      notes: notes.length ? notes : undefined,
      model,
      reviewer,
      revise: revise && reviewer && !online ? true : undefined,
      confirmOnline: online && confirmed ? true : undefined,
      research: token,
    })
    if (started) open(null)
    return Boolean(started)
  }
  if (search)
    return (
      <WebSearch
        goalMode
        initialUrls={seeds}
        online={online}
        recipients={providers}
        initialRequest={request}
        providerLabel={providers.map(modelLabel).join(' and ')}
        onResearch={(token) => start(token)}
        onClose={() => setSearch(false)}
      />
    )
  const total = steps.length + Number(!!reviewer)
  return (
    <Modal
      title="Review plan"
      close={() => open(null)}
      className="goal-editor"
      footer={
        <>
          <span className="goal-count">
            {total} planned {total === 1 ? 'request' : 'requests'}
          </span>
          <span className="spacer" />
          <button className="btn" onClick={() => open(null)}>
            Back
          </button>
          <Submit onClick={() => (web ? setSearch(true) : start())} disabled={disabled}>
            {web ? 'Choose web sources' : 'Start goal'}
          </Submit>
        </>
      }
    >
      <div className="modal-body">
        <section className="goal-objective">
          <h3>{card.title}</h3>
          <p className="selectable">{request}</p>
        </section>
        <section className="goal-inputs">
          <div className="goal-switch">
            <Globe size={17} />
            <span>Public web pages</span>
            <Switch
              label="Use public web pages"
              value={web}
              onChange={(v) => {
                enableWeb(v)
                confirm(false)
              }}
            />
          </div>
          {web && (
            <p className="form-note">
              Choose up to {researchSourceLimit} excerpts before work starts. You’ll review each page first.
            </p>
          )}
          <div className="goal-switch">
            <PlugsConnected size={17} />
            <span>Connected apps</span>
            <Switch
              label="Search connected apps"
              value={apps}
              onChange={(v) => {
                enableApps(v)
                confirm(false)
              }}
            />
          </div>
          {apps && (
            <div className="goal-connections">
              <p className="form-note">
                Search selected apps for up to 12 records. Apps may receive your search terms. Calendar requests
                use the dates in your goal.
              </p>
              <div className="goal-app-list">
                {available.map((c) => (
                  <label key={c.id}>
                    <input
                      type="checkbox"
                      checked={connections.includes(c.id)}
                      disabled={connections.length >= 6 && !connections.includes(c.id)}
                      onChange={() => toggle(c.id)}
                    />
                    <span>{c.name}</span>
                  </label>
                ))}
              </div>
              {changed && (
                <button className="text-btn" onClick={() => choose([])}>
                  A source changed. Clear selection
                </button>
              )}
              {!available.length && (
                <button className="text-btn" onClick={() => open({ name: 'plugins' })}>
                  Connect an app
                </button>
              )}
              <label className="field">
                <span className="sr-only">App search terms</span>
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  maxLength={160}
                  placeholder="Search terms, or leave blank for recent items"
                />
              </label>
            </div>
          )}
          {!!saved.length && (
            <details className="goal-notes">
              <summary>Rules, memories and skills{notes.length ? ' · ' + notes.length + ' selected' : ''}</summary>
              <p className="form-note">
                Choose what the working model and reviewer can read. Checks on actions always apply.
              </p>
              <div className="goal-app-list">
                {saved.map((n) => {
                  const checked = notes.some((p) => p.id === n.id)
                  return (
                    <label key={n.id}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!checked && notes.length >= goalNoteLimit}
                        onChange={() => {
                          selectNotes(
                            checked
                              ? notes.filter((p) => p.id !== n.id)
                              : [...notes, { id: n.id, updatedAt: n.updatedAt }],
                          )
                          confirm(false)
                        }}
                      />
                      <span>
                        <small>
                          {n.kind === 'rule' ? 'Rule' : n.kind === 'skill' ? 'Skill · ' + n.title : 'Memory'}
                        </small>
                        {n.body}
                      </span>
                    </label>
                  )
                })}
              </div>
            </details>
          )}
          {length > goalNoteChars && (
            <p className="goal-alert" role="alert">
              Choose up to {goalNoteChars.toLocaleString('en-US')} characters of guidance.
            </p>
          )}
          {stale && (
            <button
              className="text-btn"
              onClick={() => {
                selectNotes([])
                confirm(false)
              }}
            >
              A selected item changed. Clear saved guidance
            </button>
          )}
        </section>
        <section className="goal-work">
          <h4>Steps</h4>
          <ol>
            {steps.map((s, i) => (
              <li key={s.key}>
                <div className="goal-edit-heading">
                  <span className="goal-number">{i + 1}</span>
                  <select
                    aria-label={'Output ' + (i + 1)}
                    value={s.kind}
                    onChange={(e) => {
                      const kind = e.target.value as Deliverable
                      update(s, {
                        kind,
                        instruction:
                          !s.instruction || stepDrafts[s.kind] === s.instruction
                            ? stepDrafts[kind]
                            : s.instruction,
                      })
                    }}
                  >
                    {deliverables.map((kind) => (
                      <option
                        key={kind}
                        value={kind}
                        disabled={kind === 'email' && steps.some((v) => v.kind === 'email' && v.key !== s.key)}
                      >
                        {kindNames[kind]}
                      </option>
                    ))}
                  </select>
                  <span className="spacer" />
                  <IconButton
                    label={'Move step ' + (i + 1) + ' up'}
                    size={15}
                    icon={ArrowUp}
                    disabled={!i}
                    onClick={() => move(i, -1)}
                  />
                  <IconButton
                    label={'Move step ' + (i + 1) + ' down'}
                    size={15}
                    icon={ArrowDown}
                    disabled={i === steps.length - 1}
                    onClick={() => move(i, 1)}
                  />
                  <IconButton
                    label={'Remove step ' + (i + 1)}
                    size={15}
                    icon={X}
                    disabled={steps.length === 1}
                    onClick={() => edit(steps.filter((v) => v.key !== s.key))}
                  />
                </div>
                <textarea
                  aria-label={'Instructions for step ' + (i + 1)}
                  value={s.instruction}
                  onChange={(e) => update(s, { instruction: e.target.value })}
                  rows={2}
                  maxLength={520}
                  className="input"
                  placeholder={stepTitle[s.kind]}
                />
              </li>
            ))}
          </ol>
          {duplicate && (
            <p role="alert" className="goal-alert">
              Give each step different instructions.
            </p>
          )}
          <Menu
            trigger={
              <button className="text-btn" disabled={steps.length >= goalStepLimit}>
                <Plus size={15} /> Add step
              </button>
            }
          >
            {deliverables.map((kind) => (
              <Item
                key={kind}
                disabled={kind === 'email' && steps.some((s) => s.kind === 'email')}
                onClick={() => edit([...steps, { key: crypto.randomUUID(), kind, instruction: stepDrafts[kind] }])}
              >
                {kindNames[kind]}
              </Item>
            ))}
          </Menu>
        </section>
        <section className="goal-final">
          <div className="row">
            <CheckCircle size={17} />
            <h4>Check the work</h4>
          </div>
          <p className="form-note">
            I’ll check that every result is available and flag details to review. Email stays in drafts until you
            approve a separate action.
          </p>
          <GoalModels
            model={model}
            reviewer={reviewer}
            onChange={(m, r) => {
              pick(m)
              checkWith(r)
              setRevise(false)
            }}
            confirmed={confirmed}
            confirm={confirm}
          />
          {reviewer && !online && (
            <label className="goal-consent">
              <input type="checkbox" checked={revise} onChange={(e) => setRevise(e.target.checked)} />
              <span>
                Try one local revision if the reviewer finds a problem. I’ll check it again before saving. This can
                add two or more local requests.
              </span>
            </label>
          )}
          <p className="form-note">
            Only for this goal. Calculations can skip a request. Format corrections and retries count toward the
            limit of {goalCreditLimit} model requests in 24 hours, including planning.
          </p>
        </section>
      </div>
    </Modal>
  )
}
