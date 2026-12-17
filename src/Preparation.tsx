import { useState } from 'react'
import { X } from '@phosphor-icons/react'
import type { Message, Preferences } from '../shared/app.ts'
import { isRemote } from '../shared/goals.ts'
import { useApp, useLocal } from './workspace.tsx'
import { IconButton, Switch } from './ui.tsx'

export const preparationLabel = 'Prepare drafts ahead of time'
export const preparationInfo =
  'Each scheduled brief or check-in can use your selected model and connected apps to prepare up to two tasks. Each can include an agenda or up to three email drafts. Nothing is sent automatically.'

function Option({ dismiss }: { dismiss?: () => void }) {
  const { data, mutate, notice } = useApp()
  const [saving, setSaving] = useState(false)
  const change = async (prepare: boolean) => {
    setSaving(true)
    const saved = await mutate<Preferences>('/settings', { prepare }, 'PATCH')
    setSaving(false)
    if (dismiss && saved?.prepare) {
      dismiss()
      notice('Drafts are on for future checks. You can turn them off in Tasks → Suggested.')
    }
  }
  return (
    <div className="preparation-option" role="group" aria-label="Scheduled drafts">
      <div>
        <strong>{preparationLabel}</strong>
        <Switch label={preparationLabel} disabled={saving} value={data.settings.prepare} onChange={change} />
        {dismiss && <IconButton label="Dismiss draft suggestion" icon={X} size={15} onClick={dismiss} />}
      </div>
      <p>{preparationInfo}</p>
    </div>
  )
}

function Hint() {
  const { data } = useApp()
  const [dismissed, setDismissed] = useLocal('preparation.dismissed', false)
  return dismissed || data.settings.prepare ? null : <Option dismiss={() => setDismissed(true)} />
}

/** A preference for future checks. Showing the hint never starts a job,
 * changes an existing suggestion or requests notification permission. */
export function Preparation({ message }: { message?: Message }) {
  const { data } = useApp()
  const { settings, routines, connectors } = data
  if (!message && settings.prepare) return <Option />
  if (!settings.background || isRemote(settings.model)) return null
  if (
    !routines.some(
      (r) =>
        r.enabled &&
        !r.deletedAt &&
        (r.kind === 'checkin' || r.kind === 'brief') &&
        (!message || r.channel === message.channel),
    )
  )
    return null
  const eligible = connectors.filter(
    (c) =>
      c.kind !== 'microsoft' &&
      (!c.work || c.work.briefs) &&
      (!c.apple || c.appleStatus === 'connected') &&
      (c.sources.includes('mail') || c.sources.includes('event')),
  )
  if (!eligible.length) return null
  if (!message) return <Option />
  if (
    message.internal ||
    !message.routine ||
    data.messages.findLast((m) => m.channel === message.channel && !m.internal && m.routine && m.brief)?.id !==
      message.id
  )
    return null
  const relevant = message.brief?.items.some(({ task }) => {
    const t = task && data.tasks.find((v) => v.id === task)
    if (!t || t.channel !== message.channel || t.status !== 'suggested') return false
    const f = t.finding
    if (
      !f?.managed ||
      f.needsCheck ||
      f.kind === 'waiting' ||
      f.kind === 'commitment' ||
      f.evidence?.[0]?.outgoing
    )
      return false
    const first = f.sources[0]
    return first?.kind === 'mail' && eligible.some((c) => c.id === first.connectorId && c.sources.includes('mail'))
  })
  return relevant ? <Hint /> : null
}
