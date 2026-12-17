import { useEffect, useMemo, useState } from 'react'
import { CaretRight, FlowArrow, PencilSimple, Plus, Trash } from '@phosphor-icons/react'
import type { Message } from '../../shared/app.ts'
import { goalStepLimit } from '../../shared/goals.ts'
import {
  fillWorkflow,
  workflowInputs,
  workflowLimits,
  workflowRunProblem,
  type Workflow,
  type WorkflowStep,
} from '../../shared/workflows.ts'
import { Empty, FilterBox, IconButton, Modal, Submit } from '../ui.tsx'
import { request, useApp } from '../workspace.tsx'
import { WorkflowEditor } from './WorkflowEditor.tsx'
import { workflowExamples, workflowLabels } from './examples.ts'
import './workflows.css'

type View =
  | { page: 'list' }
  | { page: 'teach'; message?: string }
  | { page: 'edit'; steps: WorkflowStep[]; workflow?: Workflow }
  | { page: 'run'; id: string; saved?: boolean }
  | { page: 'remove'; workflow: Workflow }

type Navigation = {
  show: (view: View) => void
  close: () => void
}

function countSteps(steps: WorkflowStep[]) {
  return steps.length + (steps.length === 1 ? ' step' : ' steps')
}

function Teach({ channel, message, show, close }: Navigation & { channel: string; message?: string }) {
  const { data } = useApp()
  const examples = useMemo(() => workflowExamples(channel, data), [data.messages, data.tasks, channel])
  const [picked, pick] = useState(message ? [message] : [])
  const [filter, search] = useState('')
  const selected = examples.filter((e) => picked.includes(e.id)).flatMap((e) => e.steps)
  const [limit, setLimit] = useState(20)
  const available = examples
    .filter((e) => e.steps.some((s) => s.instruction.toLowerCase().includes(filter.trim().toLowerCase())))
    .reverse()
  const shown = available.filter((e, i) => i < limit || picked.includes(e.id))
  return (
    <Modal
      title="Teach a workflow"
      className="workflow-dialog"
      close={close}
      footer={
        <>
          <button
            className="text-btn"
            onClick={() => show({ page: 'edit', steps: [{ kind: 'analysis', instruction: '' }] })}
          >
            Start blank
          </button>
          <span className="spacer" />
          <Submit
            disabled={!selected.length || selected.length > goalStepLimit}
            onClick={() => show({ page: 'edit', steps: selected })}
          >
            {selected.length ? 'Review ' + countSteps(selected) : 'Review steps'}
          </Submit>
        </>
      }
    >
      <div className="modal-body stack">
        <p>
          Choose up to {goalStepLimit} steps from this chat, then review their instructions. Files, replies,
          sources and approvals are excluded.
        </p>
        {examples.length > 6 && (
          <FilterBox value={filter} onChange={search} placeholder="Find a request or step" />
        )}
        {message && !examples.some((e) => e.id === message) && (
          <p className="workflow-alert" role="status">
            This message can’t be used as an example. Choose another request or start blank.
          </p>
        )}
        {shown.length ? (
          <div className="workflow-list">
            {shown.map(({ id, source, steps }) => {
              const checked = picked.includes(id)
              const disabled = !checked && selected.length + steps.length > goalStepLimit
              return (
                <label className="workflow-example" key={id} aria-disabled={disabled}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => pick(checked ? picked.filter((x) => x !== id) : [...picked, id])}
                  />
                  <span>
                    <small>
                      {source} · {countSteps(steps)}
                    </small>
                    {steps.map(({ kind, instruction }, i) => (
                      <span key={i}>
                        <b>{workflowLabels[kind]}</b> · {instruction}
                      </span>
                    ))}
                  </span>
                </label>
              )
            })}
          </div>
        ) : (
          <Empty icon={FlowArrow} title={examples.length ? 'No matching examples' : 'No examples here yet'}>
            <p>
              Use a short request or a goal plan from this chat. Messages with private details or attachments are
              left out.
            </p>
          </Empty>
        )}
        {shown.length < available.length && (
          <button className="text-btn" onClick={() => setLimit(limit + 20)}>
            Show earlier examples
          </button>
        )}
      </div>
    </Modal>
  )
}

function Run({ workflow, show, close, saved }: Navigation & { workflow: Workflow; saved?: boolean }) {
  const { mutate, go, open, route } = useApp()
  const names = workflowInputs(workflow.steps)
  const [values, fill] = useState(() => names.map(() => ''))
  const [context, setContext] = useState('')
  const [key, nextKey] = useState(() => crypto.randomUUID())
  const issue = workflowRunProblem(workflow, values, context)
  const { channel, id, revision, name } = workflow
  const preview = fillWorkflow(workflow.steps, values)
  async function review() {
    const result = await mutate<Message>('/workflows/' + id + '/run', {
      channel,
      revision,
      values,
      context,
      idempotencyKey: key,
    })
    if (!result) return
    if (route.channel !== channel || route.view !== 'chat') go({ view: 'chat', channel, anchor: result.id })
    if (result.goal?.phase === 'ready') open({ name: 'goal', id: result.id })
    else close()
  }
  return (
    <Modal
      title="Run workflow"
      className="workflow-dialog"
      close={close}
      footer={
        <>
          <button className="text-btn" onClick={() => show({ page: 'list' })}>
            Workflows
          </button>
          <span className="spacer" />
          <Submit disabled={!!issue} onClick={review}>
            Review plan
          </Submit>
        </>
      }
    >
      <div className="modal-body stack">
        <div>
          <div className="row">
            <h3>{name}</h3>
            <span className="spacer" />
            <button className="text-btn" onClick={() => show({ page: 'edit', workflow, steps: workflow.steps })}>
              <PencilSimple size={15} />
              Edit
            </button>
          </div>
          <p className="form-note">
            {saved && 'Saved. '}Run from this chat with <code className="selectable">/workflow {name}</code>
          </p>
        </div>
        {!!names.length && (
          <div className="workflow-fields">
            {names.map((label, i) => (
              <label className="field" key={label}>
                {label}
                <input
                  autoComplete="off"
                  value={values[i]}
                  data-autofocus={i === 0 ? 'yes' : undefined}
                  maxLength={workflowLimits.value}
                  onChange={(e) => {
                    fill(values.map((value, j) => (i === j ? e.target.value : value)))
                    nextKey(crypto.randomUUID())
                  }}
                />
              </label>
            ))}
          </div>
        )}
        <label className="field">
          Context for this run (optional)
          <textarea
            rows={2}
            maxLength={workflowLimits.instruction}
            placeholder="Add a topic, date range or other detail."
            value={context}
            onChange={(e) => {
              setContext(e.target.value)
              nextKey(crypto.randomUUID())
            }}
          />
        </label>
        <ol className="workflow-preview">
          {preview.map(({ kind, instruction }, i) => (
            <li key={i}>
              <span className="workflow-number">{i + 1}</span>
              <div>
                <b>{workflowLabels[kind]}</b>
                <p className="form-note selectable">{instruction}</p>
              </div>
            </li>
          ))}
        </ol>
        {issue && values.every((v) => v.trim()) && (
          <p className="workflow-alert" role="alert">
            {issue}
          </p>
        )}
        <p>
          Inputs are saved with this goal. Choose the model and sources next. Work begins when you select Start
          goal.
        </p>
      </div>
    </Modal>
  )
}

export function WorkflowDialog({
  channel,
  id,
  teach,
  message,
}: {
  channel: string
  id?: string
  teach?: boolean
  message?: string
}) {
  const { data, open, mutate } = useApp()
  const [view, show] = useState<View>(
    teach || message ? { page: 'teach', message } : id ? { page: 'run', id } : { page: 'list' },
  )
  const [saved, setSaved] = useState<Workflow[]>()
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  const [filter, search] = useState('')
  const home = data.channels.find(
    (c) => c.id === channel && !c.archived && (c.kind === 'main' || c.kind === 'channel'),
  )
  const active =
    !!home &&
    (!home.parent ||
      data.channels.some((c) => c.id === home.parent && c.kind === 'group' && !c.archived && !c.parent))
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    setError('')
    request<Workflow[]>('/workflows?channel=' + encodeURIComponent(channel), undefined, 'GET', controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setSaved(items)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Couldn’t load workflows.')
      })
    return () => controller.abort()
  }, [channel, attempt, active])
  const close = () => open(null)
  const list = () => show({ page: 'list' })
  const nav = { show, close }
  if (!active || error || !saved)
    return (
      <Modal title="Workflows" close={close}>
        <div className="modal-body stack">
          <p role="status">{!active ? 'Open an active chat to use workflows.' : error || 'Loading workflows…'}</p>
          {active && error && (
            <button className="btn" onClick={() => retry(attempt + 1)}>
              Try again
            </button>
          )}
        </div>
      </Modal>
    )
  if (view.page === 'teach') return <Teach {...nav} channel={channel} message={view.message} />
  if (view.page === 'edit')
    return (
      <WorkflowEditor
        channel={channel}
        saved={view.workflow}
        initial={view.steps}
        close={close}
        back={() => show(view.workflow ? { page: 'run', id: view.workflow.id } : { page: 'teach', message })}
        onSave={(workflow) => {
          setSaved(
            [...saved.filter((w) => w.id !== workflow.id), workflow].sort((a, b) => a.name.localeCompare(b.name)),
          )
          search('')
          show({ page: 'run', id: workflow.id, saved: true })
        }}
      />
    )
  if (view.page === 'remove') {
    const { workflow } = view
    return (
      <Modal
        title="Delete workflow?"
        close={close}
        footer={
          <>
            <button className="btn" onClick={list}>
              Cancel
            </button>
            <Submit
              className="btn destructive"
              onClick={async () => {
                const ok = await mutate(
                  '/workflows/' + workflow.id,
                  { channel, revision: workflow.revision },
                  'DELETE',
                )
                if (ok) {
                  setSaved(saved.filter((w) => w.id !== workflow.id))
                  search('')
                  list()
                }
              }}
            >
              Delete workflow
            </Submit>
          </>
        }
      >
        <div className="modal-body">
          <p>Remove “{workflow.name}” from this chat? Previous goals, messages and files will stay.</p>
        </div>
      </Modal>
    )
  }
  if (view.page === 'run') {
    const found = saved.find((w) => w.id === view.id)
    if (found) return <Run {...nav} workflow={found} saved={view.saved} />
  }
  const visible = saved.filter((w) => w.name.toLowerCase().includes(filter.trim().toLowerCase()))
  return (
    <Modal
      title="Workflows"
      className="workflow-dialog"
      close={close}
      footer={
        <Submit onClick={() => show({ page: 'teach' })}>
          <Plus />
          Teach a workflow
        </Submit>
      }
    >
      <div className="modal-body stack">
        <p>
          Saved in {home.title}. Run a workflow here or type <code>/workflow</code> and its name in this chat.
        </p>
        {view.page === 'run' && (
          <p role="alert" className="workflow-alert">
            That workflow is no longer available here.
          </p>
        )}
        {saved.length > 6 && <FilterBox value={filter} onChange={search} placeholder="Find a workflow" />}
        {visible.length ? (
          <div className="workflow-list">
            {visible.map((w) => {
              const inputs = workflowInputs(w.steps)
              return (
                <div className="workflow-row" key={w.id}>
                  <button onClick={() => show({ page: 'run', id: w.id })}>
                    <FlowArrow size={20} />
                    <span>
                      <b>{w.name}</b>
                      <small>
                        {countSteps(w.steps)} · {inputs.length ? inputs.join(', ') : 'No inputs'}
                      </small>
                    </span>
                    <CaretRight size={14} />
                  </button>
                  <IconButton
                    icon={PencilSimple}
                    label={'Edit ' + w.name}
                    size={16}
                    onClick={() => show({ page: 'edit', workflow: w, steps: w.steps })}
                  />
                  <IconButton
                    icon={Trash}
                    label={'Delete ' + w.name}
                    size={16}
                    onClick={() => show({ page: 'remove', workflow: w })}
                  />
                </div>
              )
            })}
          </div>
        ) : (
          <Empty icon={FlowArrow} title={saved.length ? 'No matching workflows' : 'Teach a repeatable task'}>
            <p>
              {saved.length
                ? 'Try a different name.'
                : 'Pick a few requests or a goal, then turn details like a client or month into inputs.'}
            </p>
          </Empty>
        )}
      </div>
    </Modal>
  )
}
