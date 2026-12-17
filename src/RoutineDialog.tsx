import { useState, type FormEvent } from 'react'
import { Temporal } from '@js-temporal/polyfill'
import { CaretRight, ClockCounterClockwise, Play, Plus, Trash, X } from '@phosphor-icons/react'
import { type Routine, type Schedule, weekdays, scheduleText } from '../shared/app.ts'
import { useApp } from './workspace.tsx'
import { Empty, Modal, IconButton, Segments, Switch, timeLabel } from './ui.tsx'
import { useRoutineActions } from './Tasks.tsx'

type Frequency = 'once' | 'daily' | 'weekdays' | 'weekly' | 'interval' | 'checkin' | 'monthly' | 'fortnightly'
function frequency(schedule?: Schedule): Frequency {
  if (!schedule) return 'daily'
  if (schedule.type !== 'weekly') return schedule.type
  return schedule.days.length === 7
    ? 'daily'
    : schedule.days.slice().sort().join() === '1,2,3,4,5'
      ? 'weekdays'
      : 'weekly'
}
function localStamp(zone: string, at?: number) {
  const zdt = at
    ? Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone)
    : Temporal.Now.zonedDateTimeISO(zone).add({ hours: 1 })
  return zdt.toPlainDateTime().toString({ smallestUnit: 'minute' })
}
export function ChannelChooser({
  value,
  onChange,
  allowSessions = false,
}: {
  value: string
  onChange: (v: string) => void
  allowSessions?: boolean
}) {
  const { data } = useApp()
  return (
    <label className="field">
      Channel
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {data.channels
          .filter(
            (c) => !c.archived && c.kind !== 'group' && (c.kind !== 'session' || allowSessions || c.id === value),
          )
          .map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
      </select>
    </label>
  )
}
function ScheduleActions({ item }: { item: Routine }) {
  const { run, remove } = useRoutineActions(item)
  return (
    <>
      <IconButton label="Delete schedule" icon={Trash} className="muted" onClick={remove} />
      <button className="text-btn" onClick={run}>
        <Play size={15} />
        Run now
      </button>
    </>
  )
}
function RoutineHistory({ item }: { item: Routine }) {
  const { data, go } = useApp()
  const runs = data.messages
    .filter(
      (m) =>
        m.routine === item.id &&
        m.role === 'assistant' &&
        ((m.task && data.tasks.some((t) => t.id === m.task && t.routine === item.id)) ||
          m.text.startsWith('**Reminder**') ||
          m.status === 'error'),
    )
    .reverse()
  return (
    <div className="routine-history">
      {runs.map((m) => (
        <button
          className="history-item"
          key={m.id}
          onClick={() =>
            m.task
              ? go({ view: 'task', channel: m.channel, id: m.task })
              : go({ view: 'chat', channel: m.channel, anchor: m.id })
          }
        >
          <div>
            <strong>{timeLabel(m.createdAt, data.settings.timezone)}</strong>
            <p className="truncate">{m.error || m.activity || m.text.replace(/[*#]/g, '')}</p>
            {m.sourceWarning && <p>{m.sourceWarning}</p>}
          </div>
          <CaretRight size={15} />
        </button>
      ))}
      {!runs.length && (
        <Empty title="No runs yet" icon={ClockCounterClockwise}>
          <p>Completed reminders and task updates will appear here.</p>
        </Empty>
      )}
    </div>
  )
}
export function RoutineDialog({ id, history = false }: { id?: string; history?: boolean }) {
  const { data, open, mutate, notice, channel, setTasksTab, route } = useApp()
  const item = data.routines.find((r) => r.id === id)
  const schedule = item?.schedule
  const zone = data.settings.timezone
  const [kind, setKind] = useState<'reminder' | 'routine'>(item?.kind === 'reminder' ? 'reminder' : 'routine')
  const [title, setTitle] = useState(item?.title || '')
  const [prompt, setPrompt] = useState(item?.prompt || '')
  const [target, setTarget] = useState(item?.channel || channel.id)
  const [freq, setFreq] = useState<Frequency>(frequency(schedule))
  const [time, setTime] = useState(schedule && 'time' in schedule ? schedule.time : '09:00')
  const [monthDay, setMonthDay] = useState(String(schedule?.type === 'monthly' ? schedule.day : 1))
  const [firstDate, setFirstDate] = useState(
    schedule?.type === 'fortnightly' ? schedule.date : Temporal.Now.plainDateISO(zone).toString(),
  )
  const [once, setOnce] = useState(localStamp(zone, schedule?.type === 'once' ? schedule.at : undefined))
  const [days, setDays] = useState(schedule?.type === 'weekly' ? schedule.days : [1])
  const [times, setTimes] = useState(schedule?.type === 'checkin' ? schedule.times : ['08:00', '12:00', '17:00'])
  const interval = schedule?.type === 'interval' ? schedule : undefined
  const [minutes, setMinutes] = useState(String(interval?.minutes ?? 60))
  const [intervalDays, setIntervalDays] = useState(interval?.days ?? [0, 1, 2, 3, 4, 5, 6])
  const [limited, setLimited] = useState(Boolean(interval?.window))
  const [start, setStart] = useState(interval?.window?.start ?? '08:00')
  const [end, setEnd] = useState(interval?.window?.end ?? '22:00')
  const selected = freq === 'interval' ? intervalDays : days
  const setSelected = freq === 'interval' ? setIntervalDays : setDays
  const [enabled, setEnabled] = useState(item?.deletedAt ? true : (item?.enabled ?? true))
  const [tab, setTab] = useState<'Schedule' | 'History'>(history ? 'History' : 'Schedule')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const close = () => open(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setError('')
    let value: Schedule
    if (freq === 'once') {
      try {
        const at = Temporal.PlainDateTime.from(once).toZonedDateTime(zone, {
          disambiguation: 'reject',
        }).epochMilliseconds
        if (enabled && at <= Date.now()) return setError('Choose a time in the future.')
        value = { type: 'once', at }
      } catch {
        return setError('Check this time in ' + zone + '. Clocks may be changing at that hour.')
      }
    } else if (freq === 'monthly') {
      value = { type: 'monthly', day: monthDay === 'last' ? 'last' : Number(monthDay), time }
    } else if (freq === 'fortnightly') {
      if (!firstDate) return setError('Choose the first date.')
      value = { type: 'fortnightly', date: firstDate, time }
    } else if (freq === 'interval') {
      const n = Number(minutes)
      if (!Number.isInteger(n) || n < 1 || n > 10080)
        return setError('Choose an interval from 1 to 10,080 minutes.')
      if (!intervalDays.length) return setError('Choose at least one day.')
      if (limited && (!start || !end || start === end)) return setError('Choose different start and end times.')
      if (n > 1440 && (limited || intervalDays.length < 7))
        return setError('Use an interval of at most 24 hours when limiting days or times.')
      value = {
        type: 'interval',
        minutes: n,
        ...(intervalDays.length < 7 && { days: intervalDays.slice().sort() }),
        ...(limited && { window: { start, end } }),
      }
    } else if (freq === 'checkin') {
      if (times.some((t) => !t) || !times.length) return setError('Add at least one check-in time.')
      value = { type: 'checkin', times: [...new Set(times)].sort() }
    } else {
      const weekdays = freq === 'daily' ? [0, 1, 2, 3, 4, 5, 6] : freq === 'weekdays' ? [1, 2, 3, 4, 5] : days
      if (!weekdays.length) return setError('Choose at least one day.')
      value = { type: 'weekly', days: weekdays.slice().sort(), time }
    }
    if (!prompt.trim()) return setError(kind === 'reminder' ? 'Enter a reminder.' : 'Describe what to do.')
    setBusy(true)
    const action = {
      channel: target,
      title: title.trim() || prompt.trim().slice(0, 76),
      prompt: prompt.trim(),
      schedule: value,
      kind,
      ...(item && { enabled, restore: Boolean(item.deletedAt) }),
    }
    const result = await mutate<Routine>(
      '/routines' + (item ? '/' + item.id : ''),
      action,
      item ? 'PATCH' : 'POST',
    )
    setBusy(false)
    if (result) {
      close()
      if (route.view === 'tasks') setTasksTab('Scheduled')
      notice(
        result.enabled ? 'Scheduled · ' + scheduleText(result.schedule, zone) : 'Schedule paused',
        'View',
        () => open({ name: 'routine', id: result.id }),
      )
    }
  }
  if (id && !item)
    return (
      <Modal title="Schedule" close={close}>
        <Empty title="This schedule has been removed." />
      </Modal>
    )
  return (
    <Modal
      title={!item ? 'Schedule a task' : item.deletedAt ? 'Restore schedule' : item.title}
      close={close}
      className="routine-modal"
      footer={
        <>
          {item && !item.deletedAt && <ScheduleActions item={item} />}
          <span className="spacer" />
          <button className="btn" onClick={close}>
            {tab === 'History' ? 'Done' : 'Cancel'}
          </button>
          {tab === 'Schedule' && (
            <button className="btn primary" disabled={busy || !prompt.trim()} type="submit" form="routine-form">
              {item?.deletedAt ? 'Restore' : item ? 'Save' : 'Schedule'}
            </button>
          )}
        </>
      }
    >
      {item && (
        <div className="routine-tabs">
          <Segments value={tab} choices={['Schedule', 'History']} onChange={setTab} />
        </div>
      )}
      <div className="modal-body">
        {item && tab === 'History' ? (
          <RoutineHistory item={item} />
        ) : (
          <form id="routine-form" className="stack" onSubmit={submit}>
            {!item && (
              <Segments<'routine' | 'reminder'>
                value={kind}
                label="Type"
                choices={[
                  { value: 'routine', label: 'Run a task' },
                  { value: 'reminder', label: 'Remind me' },
                ]}
                onChange={setKind}
              />
            )}
            {item && !item.deletedAt && (
              <div className="setting-row">
                <div>
                  <strong>{enabled ? 'Active' : 'Paused'}</strong>
                  {item.next && <p>Next · {timeLabel(item.next, zone)}</p>}
                </div>
                <Switch label="Schedule active" value={enabled} onChange={setEnabled} />
              </div>
            )}
            <label className="field">
              Name
              <input
                value={title}
                placeholder={kind === 'reminder' ? 'Reminder' : 'Weekly update'}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={160}
              />
            </label>
            <label className="field">
              {kind === 'reminder' ? 'Remind me to' : 'What should OpenDawn do?'}
              <textarea
                rows={3}
                maxLength={20000}
                value={prompt}
                placeholder={kind === 'reminder' ? 'Call Sam' : 'Summarize open tasks and help me plan the week'}
                onChange={(e) => setPrompt(e.target.value)}
                required
                data-autofocus
              />
            </label>
            <div className="frequency-row">
              <label className="field">
                Repeat
                <select aria-label="Repeat" value={freq} onChange={(e) => setFreq(e.target.value as Frequency)}>
                  <option value="once">Just once</option>
                  <option value="daily">Every day</option>
                  <option value="weekdays">Weekdays</option>
                  <option value="weekly">Specific days</option>
                  <option value="fortnightly">Every two weeks</option>
                  <option value="monthly">Monthly</option>
                  <option value="checkin">Several times a day</option>
                  <option value="interval">At an interval</option>
                </select>
              </label>
              {['weekly', 'daily', 'weekdays', 'monthly', 'fortnightly'].includes(freq) && (
                <label className="field">
                  Time
                  <input type="time" required value={time} onChange={(e) => setTime(e.target.value)} />
                </label>
              )}
              {freq === 'interval' && (
                <label className="field">
                  Minutes
                  <input
                    type="number"
                    min="1"
                    max="10080"
                    step="1"
                    required
                    value={minutes}
                    onChange={(e) => setMinutes(e.target.value)}
                  />
                </label>
              )}
            </div>
            {freq === 'once' && (
              <label className="field">
                Date and time
                <input type="datetime-local" value={once} required onChange={(e) => setOnce(e.target.value)} />
              </label>
            )}
            {freq === 'monthly' && (
              <>
                <label className="field">
                  Day of month
                  <select value={monthDay} onChange={(e) => setMonthDay(e.target.value)}>
                    {Array.from({ length: 31 }, (_, i) => (
                      <option key={i + 1} value={i + 1}>
                        {i + 1}
                      </option>
                    ))}
                    <option value="last">Last day of the month</option>
                  </select>
                </label>
                {Number(monthDay) > 28 && (
                  <small className="form-note">In shorter months, this runs on the last day.</small>
                )}
              </>
            )}
            {freq === 'fortnightly' && (
              <label className="field">
                First occurrence
                <input type="date" required value={firstDate} onChange={(e) => setFirstDate(e.target.value)} />
              </label>
            )}
            {(freq === 'weekly' || freq === 'interval') && (
              <div className="weekdays" role="group" aria-label="Days">
                {[1, 2, 3, 4, 5, 6, 0].map((i) => (
                  <button
                    type="button"
                    aria-pressed={selected.includes(i)}
                    aria-label={weekdays[i]}
                    key={i}
                    onClick={() =>
                      setSelected(selected.includes(i) ? selected.filter((d) => d !== i) : [...selected, i])
                    }
                  >
                    {weekdays[i].slice(0, 2)}
                  </button>
                ))}
              </div>
            )}
            {freq === 'interval' && (
              <>
                <div className="setting-row">
                  <strong>Limit hours</strong>
                  <Switch label="Limit hours" value={limited} onChange={setLimited} />
                </div>
                {limited && (
                  <>
                    <div className="frequency-row">
                      <label className="field">
                        Start
                        <input type="time" required value={start} onChange={(e) => setStart(e.target.value)} />
                      </label>
                      <label className="field">
                        Stop before
                        <input type="time" required value={end} onChange={(e) => setEnd(e.target.value)} />
                      </label>
                    </div>
                    <small className="form-note">
                      {start > end
                        ? 'Each selected day starts a window that ends the next day.'
                        : 'Runs at the start time and repeats until the cutoff.'}
                    </small>
                  </>
                )}
              </>
            )}
            {freq === 'checkin' && (
              <div className="check-times">
                {times.map((t, i) => (
                  <div key={i}>
                    <input
                      type="time"
                      required
                      aria-label={'Time ' + (i + 1)}
                      className="input"
                      value={t}
                      onChange={(e) => setTimes(times.map((time, n) => (n === i ? e.target.value : time)))}
                    />
                    <IconButton
                      icon={X}
                      size={14}
                      label={'Remove time ' + (i + 1)}
                      disabled={times.length === 1}
                      onClick={() => setTimes(times.filter((_, n) => n !== i))}
                    />
                  </div>
                ))}
                {times.length < 12 && (
                  <button type="button" className="text-btn" onClick={() => setTimes([...times, ''])}>
                    <Plus size={14} />
                    Add time
                  </button>
                )}
              </div>
            )}
            <ChannelChooser value={target} onChange={setTarget} />
            <small className="form-note">
              Scheduled in {zone}.{' '}
              {data.settings.background
                ? 'Keep OpenDawn running for schedules to run.'
                : 'Background work is paused in Settings.'}
            </small>
            {error && (
              <p className="danger" role="alert">
                {error}
              </p>
            )}
          </form>
        )}
      </div>
    </Modal>
  )
}
