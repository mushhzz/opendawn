import { useState } from 'react'
import { ArrowDown, ArrowUp, BracketsCurly, Plus, X } from '@phosphor-icons/react'
import { deliverables, goalStepLimit, stepDrafts, type Deliverable } from '../../shared/goals.ts'
import {
  workflowInputs,
  workflowLimits,
  workflowProblem,
  type Workflow,
  type WorkflowStep,
} from '../../shared/workflows.ts'
import { IconButton, Modal, Submit } from '../ui.tsx'
import { useApp } from '../workspace.tsx'
import { makeWorkflowInput, workflowLabels } from './examples.ts'

interface Props {
  channel: string
  initial: WorkflowStep[]
  saved?: Workflow
  onSave: (workflow: Workflow) => void
  back: () => void
  close: () => void
}

function InputBuilder({
  steps,
  selected,
  apply,
  cancel,
}: {
  steps: WorkflowStep[]
  selected: string
  apply: (steps: WorkflowStep[]) => void
  cancel: () => void
}) {
  const [phrase, replace] = useState(selected)
  const [name, setName] = useState('')
  const result = makeWorkflowInput(steps, phrase, name)
  return (
    <form
      className="workflow-builder"
      onSubmit={(e) => {
        e.preventDefault()
        if (result) apply(result.steps)
      }}
    >
      <div className="workflow-fields">
        <label className="field">
          Replace in all steps
          <input
            autoFocus={!selected}
            autoComplete="off"
            placeholder="Acme"
            value={phrase}
            onChange={(e) => replace(e.target.value)}
            maxLength={workflowLimits.instruction}
          />
        </label>
        <label className="field">
          Input name
          <input
            autoFocus={!!selected}
            autoComplete="off"
            placeholder="Client"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={workflowLimits.inputName}
          />
        </label>
      </div>
      <p role="status" className="form-note">
        {result
          ? 'Replace ' +
            result.count +
            (result.count === 1 ? ' match' : ' matches') +
            ' with {{' +
            name.trim() +
            '}}.'
          : 'Match the exact text in a step and give the input a short name starting with a letter.'}
      </p>
      <div className="row">
        <span className="spacer" />
        <button type="button" className="text-btn" onClick={cancel}>
          Cancel
        </button>
        <button type="submit" className="btn small" disabled={!result}>
          Replace text
        </button>
      </div>
    </form>
  )
}

export function WorkflowEditor({ channel, initial, saved, onSave, back, close }: Props) {
  const { mutate } = useApp()
  const [name, rename] = useState(saved?.name || '')
  const [steps, change] = useState(initial)
  const [selection, select] = useState('')
  const [adding, add] = useState(false)
  const names = workflowInputs(steps)
  const issue = workflowProblem({ name, steps })
  const update = (index: number, patch: Partial<WorkflowStep>) =>
    change(steps.map((s, i) => (i === index ? { ...s, ...patch } : s)))
  const move = (index: number, by: number) => {
    const next = [...steps]
    next.splice(index + by, 0, ...next.splice(index, 1))
    change(next)
  }
  async function save() {
    const workflow = await mutate<Workflow>(
      saved ? '/workflows/' + saved.id : '/workflows',
      { channel, name, steps, revision: saved?.revision },
      saved ? 'PUT' : 'POST',
    )
    if (workflow) onSave(workflow)
  }
  return (
    <Modal
      title={saved ? 'Edit workflow' : 'New workflow'}
      close={close}
      className="workflow-dialog"
      footer={
        <>
          <button className="btn" onClick={back}>
            Back
          </button>
          <Submit onClick={save} disabled={!!issue || adding}>
            Save workflow
          </Submit>
        </>
      }
    >
      <div className="modal-body stack">
        <label className="field">
          Workflow name
          <input
            data-autofocus
            autoComplete="off"
            maxLength={workflowLimits.name}
            value={name}
            onChange={(e) => rename(e.target.value)}
            placeholder="Weekly update"
          />
        </label>
        <section className="workflow-inputs">
          <div className="row">
            <h3>Inputs</h3>
            <span className="spacer" />
            {!adding && (
              <button className="text-btn" onClick={() => add(true)}>
                <BracketsCurly size={16} />
                Make input
              </button>
            )}
          </div>
          {adding ? (
            <InputBuilder
              steps={steps}
              selected={selection}
              apply={(next) => {
                change(next)
                select('')
                add(false)
              }}
              cancel={() => add(false)}
            />
          ) : (
            <>
              <p className="form-note">
                Select a phrase in a step and choose Make input, or type <code>{'{{client}}'}</code>.
              </p>
              {!!names.length && (
                <div className="workflow-tags" aria-label="Workflow inputs">
                  {names.map((n) => (
                    <span key={n}>{n}</span>
                  ))}
                </div>
              )}
            </>
          )}
        </section>
        <section>
          <div className="row">
            <h3>Steps</h3>
            <span className="spacer" />
            <button
              className="text-btn"
              disabled={steps.length >= goalStepLimit}
              onClick={() => change([...steps, { kind: 'analysis', instruction: '' }])}
            >
              <Plus size={15} />
              Add step
            </button>
          </div>
          <ol className="workflow-steps">
            {steps.map((s, i) => (
              <li key={i}>
                <div className="workflow-controls">
                  <span className="workflow-number">{i + 1}</span>
                  <select
                    aria-label={'Output for step ' + (i + 1)}
                    value={s.kind}
                    onChange={(e) => {
                      const kind = e.target.value as Deliverable
                      update(i, {
                        kind,
                        instruction:
                          s.instruction === stepDrafts[s.kind] || !s.instruction
                            ? stepDrafts[kind]
                            : s.instruction,
                      })
                    }}
                  >
                    {deliverables.map((kind) => (
                      <option
                        key={kind}
                        value={kind}
                        disabled={kind === 'email' && steps.some((step, j) => j !== i && step.kind === 'email')}
                      >
                        {workflowLabels[kind]}
                      </option>
                    ))}
                  </select>
                  <IconButton
                    label={'Move step ' + (i + 1) + ' up'}
                    icon={ArrowUp}
                    size={15}
                    disabled={!i}
                    onClick={() => move(i, -1)}
                  />
                  <IconButton
                    label={'Move step ' + (i + 1) + ' down'}
                    icon={ArrowDown}
                    size={15}
                    disabled={i === steps.length - 1}
                    onClick={() => move(i, 1)}
                  />
                  <IconButton
                    label={'Remove step ' + (i + 1)}
                    icon={X}
                    size={15}
                    disabled={steps.length === 1}
                    onClick={() => change(steps.filter((_, j) => i !== j))}
                  />
                </div>
                <textarea
                  className="input"
                  rows={2}
                  aria-label={'Instructions for step ' + (i + 1)}
                  value={s.instruction}
                  placeholder="Summarise the key decisions for {{client}}."
                  onSelect={(e) => {
                    const field = e.currentTarget
                    select(field.value.slice(field.selectionStart, field.selectionEnd))
                  }}
                  onChange={(e) => update(i, { instruction: e.target.value })}
                  maxLength={workflowLimits.instruction}
                />
              </li>
            ))}
          </ol>
        </section>
        {issue && name.trim() && (
          <p className="workflow-alert" role="alert">
            {issue}
          </p>
        )}
        <p>
          Only this name and these steps are saved here. Remove private details before saving. Choose sources again
          when you run it.
        </p>
      </div>
    </Modal>
  )
}
