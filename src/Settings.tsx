import { workspaceKey } from './connection.ts'
import { ruleWindow, explainWindow } from '../shared/rules.ts'
import { useEffect, useState, useRef, type ReactNode } from 'react'
import {
  ArrowClockwise,
  ArrowRight,
  Bell,
  Brain,
  CaretDown,
  CaretLeft,
  CaretRight,
  Check,
  Cloud,
  Cpu,
  Desktop,
  DotsThree,
  DownloadSimple,
  Gauge,
  GearSix,
  Microphone,
  Moon,
  PencilSimple,
  Plus,
  Scroll,
  Sparkle,
  SpeakerHigh,
  SquaresFour,
  Sun,
  Trash,
  User,
  type Icon,
} from '@phosphor-icons/react'
import { type Note, type Preferences, type Effort, type Theme } from '../shared/app.ts'
import { hostedMcp } from '../shared/mcp-catalog.ts'
import { describeModel, EffortSelect, modelChoices, modelMissing, ModelTest } from './ModelPicker.tsx'
import type { ProviderStatus, ProviderId, ModelConfig } from '../shared/providers.ts'
import { request, type Section, useApp } from './workspace.tsx'
import { cx, FilterBox, IconButton, Item, Menu, Modal, Segments, Submit, Switch } from './ui.tsx'
import { nativeNotice } from './notifications.ts'
import { speak, useVoices } from './voice/speech.ts'
import { PluginMark } from './plugins/Marks.tsx'
import { iconFor, accessLabel, availablePlugins, connected } from './plugins/registry.ts'
import { MacTools } from './mac-tools/MacTools.tsx'
import { MacPreferences } from './mac-tools/MacPreferences.tsx'
import { HostSettings } from './host/HostSettings.tsx'
import { CompanionSettings } from './companion/Settings.tsx'
import { BrowserPrivacy } from './browser/BrowserPrivacy.tsx'
import { GenerationSetting, HistorySetting, MemoryReview } from './memory/Privacy.tsx'
import { WorkMemoryPanel } from './memory/WorkMemory.tsx'
import { nativeApple } from './plugins/apple.ts'
import './settings.css'

const sections: Record<Section, { icon: Icon; terms: string }> = {
  General: {
    icon: GearSix,
    terms:
      'computers linux host ssh scheduler overnight companion pairing phone goal progress make preview mobile devices tailscale menu bar status awake sleep login startup appearance theme light dark transcript width motion reduced usage model voice dictation instructions',
  },
  Plugins: {
    icon: SquaresFour,
    terms:
      'apps connections oauth sign in inbox google calendar local gmail drive mcp folders github slack notion microsoft 365 hubspot calendly quickbooks docusign invoice signature ' +
      hostedMcp.map((p) => p.name).join(' '),
  },
  Rules: {
    icon: Scroll,
    terms: 'instructions ask behavior boundaries review block sending event meeting email time',
  },
  Notifications: {
    icon: Bell,
    terms:
      'brief reminders schedules check-ins background follow up commitments promises quiet hours sound timezone time zone',
  },
  Usage: { icon: Gauge, terms: 'requests limits models activity consumption' },
  Account: {
    icon: User,
    terms: 'profile data export delete reset privacy name search and reference chats sign out websites browser',
  },
  Models: {
    icon: Cpu,
    terms: 'ollama openai claude codex providers ai local model effort parallel concurrent tasks',
  },
  Memory: {
    icon: Brain,
    terms:
      'history context recall remember facts import archive past conversations generate memory from chats suggestions preferences review people clients projects decisions goals work priorities quiet',
  },
  Skills: { icon: Sparkle, terms: 'prompt templates slash commands' },
}
const providers: Record<ProviderId, string> = {
  ollama: 'Ollama',
  openai: 'Local API',
  codex: 'Codex',
  claude: 'Claude Code',
}
function usePrefs() {
  const { data, mutate } = useApp()
  const patch = (fields: Partial<Preferences> & { confirmOnline?: boolean }) =>
    mutate<Preferences>('/settings', fields, 'PATCH')
  return { prefs: data.settings, patch }
}
function Row({
  children,
  title,
  info,
  stack = false,
  className,
}: {
  children: ReactNode
  title: ReactNode
  info?: ReactNode
  stack?: boolean
  className?: string
}) {
  return (
    <div className={cx('pref-row', stack && 'stacked-pref', className)}>
      <div className="pref-copy">
        <div className="pref-label">{title}</div>
        {info && <div className="pref-note">{info}</div>}
      </div>
      <div className="pref-control">{children}</div>
    </div>
  )
}
function SectionTitle({ children }: { children: ReactNode }) {
  return <h3>{children}</h3>
}

function Voices() {
  const { data, open, notice } = useApp()
  const { prefs, patch } = usePrefs()
  const { voices, voice } = useVoices(prefs.voice)
  const [preview, setPreview] = useState(false)
  const control = useRef<AbortController | null>(null)
  useEffect(() => () => control.current?.abort(), [])
  const test = async () => {
    if (!voice) return
    if (preview) {
      control.current?.abort()
      return
    }
    const controller = new AbortController()
    control.current = controller
    setPreview(true)
    try {
      await speak('Hi, this is how I’ll sound in voice chat.', voice, controller.signal)
    } catch {
      if (!controller.signal.aborted) notice('Couldn’t play this voice.')
    } finally {
      setPreview(false)
    }
  }
  return (
    <>
      <SectionTitle>Voice</SectionTitle>
      <Row
        title="Dictation"
        info={
          data.voiceReady
            ? 'Whisper transcribes English speech on this computer.'
            : 'Run the local voice setup to install the offline speech model.'
        }
      >
        <button className="btn" onClick={() => open({ name: 'voice' })}>
          <Microphone size={17} />
          Voice chat
        </button>
      </Row>
      <Row
        title="Speaking voice"
        info={
          voices.length
            ? 'Only voices installed on this device are listed.'
            : 'No local voices available. You can still use text and dictation.'
        }
      >
        {voices.length ? (
          <div className="row">
            <select
              aria-label="Speaking voice"
              value={prefs.voice}
              onChange={(e) => patch({ voice: e.target.value })}
            >
              <option value="">System default</option>
              {voices.map((v, i) => (
                <option value={v.voiceURI} key={v.voiceURI + i}>
                  {v.name} · {v.lang}
                </option>
              ))}
            </select>
            <IconButton label={preview ? 'Stop preview' : 'Preview voice'} icon={SpeakerHigh} onClick={test} />
          </div>
        ) : null}
      </Row>
    </>
  )
}
function General({ select }: { select: (s: Section) => void }) {
  const { data, open, notice } = useApp()
  const { prefs: p, patch } = usePrefs()
  const [computer, showComputer] = useState(false)
  const [instructions, setInstructions] = useState(p.instructions)
  return (
    <>
      <h2>General</h2>
      <Row title="Computers">
        <button className="btn" onClick={() => showComputer(!computer)}>
          {computer ? 'Close' : 'Open'}
        </button>
      </Row>
      {computer && (
        <div className="local-device">
          <Desktop size={20} />
          <div>
            <strong>This computer</strong>
            <small className="selectable">{location.origin}</small>
          </div>
          <span className="spacer" />
          <button
            className="btn"
            onClick={() => open({ name: 'sources', id: data.connectors.find((c) => c.builtin === 'inbox')?.id })}
          >
            Local files
          </button>
        </div>
      )}
      {computer && <MacTools />}
      {computer && <CompanionSettings />}
      {computer && <HostSettings select={select} />}
      <MacPreferences />
      <SectionTitle>Appearance</SectionTitle>
      <Row title="Theme">
        <Segments<Theme>
          value={p.theme}
          label="Theme"
          choices={[
            { value: 'system', label: <Desktop size={17} />, name: 'System theme' },
            { value: 'light', label: <Sun size={18} />, name: 'Light theme' },
            { value: 'dark', label: <Moon size={18} />, name: 'Dark theme' },
          ]}
          onChange={(theme) => void patch({ theme })}
        />
      </Row>
      <Row title="Transcript width" info="How wide the conversation and message box can get.">
        <Segments<Preferences['width']>
          value={p.width}
          label="Transcript width"
          choices={[
            { value: 'narrow', label: 'Narrow' },
            { value: 'medium', label: 'Medium' },
            { value: 'wide', label: 'Wide' },
          ]}
          onChange={(width) => void patch({ width })}
        />
      </Row>
      <Row title="Motion" info="Reduce motion in the app, or follow your system setting.">
        <Segments<Preferences['motion']>
          value={p.motion}
          label="Motion"
          choices={[
            { value: 'system', label: 'System' },
            { value: 'reduced', label: 'Reduced' },
          ]}
          onChange={(motion) => void patch({ motion })}
        />
      </Row>
      <SectionTitle>Usage</SectionTitle>
      <Row title="Usage">
        <button className="btn" onClick={() => select('Usage')}>
          Open
        </button>
      </Row>
      <Row
        title="Model"
        info="Chat, tasks, briefs and check-ins use the selected model. You can switch providers at any time."
      >
        <button className="model-select" onClick={() => select('Models')}>
          <span className="truncate">{p.model.model || providers[p.model.provider]}</span>
          <CaretDown size={12} />
        </button>
      </Row>
      <Row title="Effort" info="How much detail to ask the model for.">
        <Segments<Effort>
          value={p.effort}
          label="Effort"
          choices={[
            { value: 'auto', label: 'Auto' },
            { value: 'quick', label: 'Quick' },
            { value: 'thorough', label: 'Thorough' },
          ]}
          onChange={(effort) => void patch({ effort })}
        />
      </Row>
      <Voices />
      <SectionTitle>Personal preferences</SectionTitle>
      <Row title="Instructions" info="How should OpenDawn respond across your chats and tasks?" stack>
        <textarea
          className="input"
          rows={4}
          placeholder="Use Australian spelling. Keep answers short."
          aria-label="Personal instructions"
          value={instructions}
          maxLength={5000}
          onChange={(e) => setInstructions(e.target.value)}
        />
        {instructions !== p.instructions && (
          <div className="dialog-actions">
            <button className="btn" onClick={() => setInstructions(p.instructions)}>
              Cancel
            </button>
            <Submit
              onClick={async () => {
                if (await patch({ instructions })) notice('Instructions saved')
              }}
            >
              Save
            </Submit>
          </div>
        )}
      </Row>
    </>
  )
}

function Models() {
  const { prefs, patch } = usePrefs()
  const { notice } = useApp()
  const [catalog, setCatalog] = useState<ProviderStatus[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [chosen, setChosen] = useState<ModelConfig>(prefs.model)
  const [confirmed, setConfirmed] = useState(false)
  useEffect(() => {
    const ac = new AbortController()
    setLoading(true)
    setError('')
    request<ProviderStatus[]>('/models', undefined, 'GET', ac.signal)
      .then(setCatalog)
      .catch((e) => {
        if (!ac.signal.aborted) setError(e.message)
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false)
      })
    return () => ac.abort()
  }, [attempt])
  const provider = catalog.find((p) => p.id === chosen.provider)
  const choices = provider ? modelChoices(provider, chosen.model) : []
  const info = choices.find((c) => c.id === chosen.model)
  const missing = modelMissing(provider, chosen.model)
  const unsupported =
    (!!chosen.reasoningEffort && !info?.efforts?.includes(chosen.reasoningEffort)) ||
    (chosen.ollamaThinking !== undefined && !info?.thinkingOptions?.includes(chosen.ollamaThinking))
  const dirty =
    prefs.model.provider !== chosen.provider ||
    prefs.model.model !== chosen.model ||
    prefs.model.reasoningEffort !== chosen.reasoningEffort ||
    prefs.model.ollamaThinking !== chosen.ollamaThinking
  const remote = chosen.provider === 'claude' || chosen.provider === 'codex'
  const requireConfirmation = remote && prefs.model.provider !== chosen.provider
  const save = async () => {
    if (await patch({ model: chosen, confirmOnline: confirmed })) {
      setConfirmed(false)
      notice(
        'Using ' + (info?.name || chosen.model || providers[chosen.provider]) + ' for new messages and tasks.',
      )
    }
  }
  return (
    <>
      <div className="row">
        <h2>Models</h2>
        <span className="spacer" />
        <IconButton
          icon={ArrowClockwise}
          label="Refresh providers"
          disabled={loading}
          className={loading ? 'spinning' : ''}
          onClick={() => setAttempt((n) => n + 1)}
        />
      </div>
      <p className="pref-note">
        Choose where OpenDawn sends your requests. The selected model handles chat, files and scheduled work.
        There’s no automatic fallback to another provider.
      </p>
      <div className="model-list">
        {(Object.keys(providers) as ProviderId[]).map((id) => {
          const status = catalog.find((p) => p.id === id),
            selected = chosen.provider === id,
            local = id === 'ollama' || id === 'openai'
          const currentMissing = prefs.model.provider === id && modelMissing(status, prefs.model.model)
          const count = status?.catalogSource !== 'fallback' ? status?.models.length : 0
          const Mark = local ? Desktop : Cloud
          return (
            <button
              className={cx('model-choice', selected && 'active')}
              key={id}
              aria-pressed={selected}
              onClick={() => {
                setChosen(
                  id === prefs.model.provider
                    ? prefs.model
                    : { provider: id, model: status?.defaultModel || status?.models[0] || '' },
                )
                setConfirmed(false)
              }}
            >
              <Mark size={19} />
              <span>
                <strong>
                  {providers[id]}
                  {prefs.model.provider === id && <span className="model-current">Current</span>}
                </strong>
                <small>
                  {currentMissing
                    ? prefs.model.model + ' is unavailable. Choose a listed model.'
                    : status?.detail
                      ? status.detail.replace(/^Signed in · /, '') +
                        (count ? ' · ' + count + (count === 1 ? ' model' : ' models') : '')
                      : loading
                        ? 'Checking setup…'
                        : local
                          ? 'Local provider'
                          : 'Online account'}
                </small>
              </span>
              {status && (
                <small className={status.available && !currentMissing ? 'model-ready' : 'model-unavailable'}>
                  {currentMissing
                    ? 'Model missing'
                    : status.available
                      ? local
                        ? 'Ready'
                        : 'Signed in'
                      : 'Unavailable'}
                </small>
              )}
              <span className="choice-dot">{selected && <Check size={12} weight="bold" />}</span>
            </button>
          )
        })}
      </div>
      {error && (
        <p role="alert" className="danger">
          {error}
        </p>
      )}
      <div className="stack">
        <div className="model-settings">
          <div className="model-config">
            <label className="field">
              Model
              <select
                aria-label="Model"
                aria-describedby="model-detail"
                disabled={loading || !provider?.available || !choices.length}
                value={chosen.model}
                onChange={(e) => setChosen({ provider: chosen.provider, model: e.target.value })}
              >
                {!info && (
                  <option value={chosen.model} disabled>
                    {chosen.model
                      ? chosen.model + (loading ? '' : missing ? ' (unavailable)' : ' (saved)')
                      : loading
                        ? 'Checking models…'
                        : 'No models available'}
                  </option>
                )}
                {choices.map((choice) => (
                  <option key={choice.id} value={choice.id}>
                    {choice.name}
                  </option>
                ))}
              </select>
            </label>
            <EffortSelect value={chosen} info={info} onChange={setChosen} />
          </div>
          {provider?.available && !loading && info && !unsupported && !missing ? (
            <ModelTest
              key={JSON.stringify(chosen)}
              value={chosen}
              provider={provider}
              detail={describeModel(provider, info, loading)}
            />
          ) : (
            <small id="model-detail" aria-live="polite">
              {unsupported && !loading
                ? 'The provider no longer lists this option. Choose a supported setting.'
                : describeModel(provider, info, loading)}
            </small>
          )}
        </div>
        {missing && provider?.defaultModel && (
          <div className="model-recovery">
            <p role="status">
              Choose a model from the list, then select <strong>Use model</strong> to switch.
            </p>
            <button
              type="button"
              className="btn"
              onClick={() => setChosen({ provider: chosen.provider, model: provider.defaultModel })}
            >
              Choose {provider.defaultModel}
            </button>
          </div>
        )}
        {requireConfirmation && (
          <label className="online-consent">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            <span>
              I understand that new requests, including scheduled tasks, send relevant conversation history,
              attachments, memories and connected data to {providers[chosen.provider]} online.
            </span>
          </label>
        )}
        {dirty && (
          <div className="dialog-actions">
            <button
              className="btn"
              onClick={() => {
                setChosen(prefs.model)
                setConfirmed(false)
              }}
            >
              Cancel
            </button>
            <Submit
              onClick={save}
              disabled={
                !provider?.available ||
                (requireConfirmation && !confirmed) ||
                loading ||
                missing ||
                unsupported ||
                !info
              }
            >
              Use model
            </Submit>
          </div>
        )}
      </div>
      {!dirty && (
        <Row
          title="Current model"
          info={
            providers[prefs.model.provider] +
            ((info?.supportsImages ?? provider?.supportsImages) ? ' · Supports images' : '')
          }
        >
          <span className="selectable">
            {info?.name || prefs.model.model || 'Provider default'}
            {prefs.model.reasoningEffort ? ' · ' + prefs.model.reasoningEffort : ''}
          </span>
        </Row>
      )}
      <Row
        title="Run two local tasks at once"
        info="Allow work in different chats or drafts for different recipients to run together. This can use more memory. Some local servers still queue requests."
      >
        <Switch
          label="Run two local tasks at once"
          value={!!prefs.parallelLocal}
          onChange={(parallelLocal) => patch({ parallelLocal })}
        />
      </Row>
    </>
  )
}

const timezoneNames = Array.from(
  new Set([
    'UTC',
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(Intl.supportedValuesOf?.('timeZone') || []),
  ]),
)
const times = Array.from(
  { length: 48 },
  (_, i) => String(Math.floor(i / 2)).padStart(2, '0') + ':' + (i % 2 ? '30' : '00'),
)
function displayTime(t: string) {
  const [h, m] = t.split(':').map(Number)
  return (h % 12 || 12) + (m ? ':' + String(m).padStart(2, '0') : '') + (h < 12 ? ' AM' : ' PM')
}
function TimeSelect({ value, onChange, label }: { value: string; onChange: (s: string) => void; label: string }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {[...new Set([...times, value])].sort().map((t) => (
        <option key={t} value={t}>
          {displayTime(t)}
        </option>
      ))}
    </select>
  )
}
function Notifications() {
  const { data, mutate, notice, open } = useApp()
  const { prefs: p, patch } = usePrefs()
  const native = nativeNotice()
  const [nativeEnabled, setNativeEnabled] = useState(false)
  const [permission, setPermission] = useState<string>(() =>
    native ? 'default' : 'Notification' in window ? Notification.permission : 'unsupported',
  )
  useEffect(() => {
    if (native)
      void native
        .postMessage({ action: 'status' })
        .then((state) => {
          setPermission(state.permission)
          setNativeEnabled(state.enabled)
        })
        .catch(() => setPermission('unavailable'))
  }, [])
  const toggle = async (value: boolean) => {
    if (native) {
      try {
        const result = await native.postMessage({ action: value ? 'request' : 'disable' })
        setNativeEnabled(result.enabled)
        setPermission(result.permission)
        if (value && !result.enabled) {
          if (result.permission === 'denied') notice('Allow notifications for OpenDawn in System Settings.')
          return
        }
      } catch {
        notice('Couldn’t change notification permission.')
        return
      }
    } else if (value) {
      if (!('Notification' in window)) return
      try {
        const result =
          Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission
        setPermission(result)
        if (result !== 'granted') {
          if (result === 'denied') notice('Allow notifications for OpenDawn in your browser settings.')
          return
        }
      } catch {
        notice('This window couldn’t request permission. Try your browser.')
        return
      }
    }
    await patch({ notifications: value })
  }
  const routine = (kind: 'brief' | 'checkin', title: string, info: string) => {
    const r = data.routines.find((r) => r.kind === kind)
    const label = r ? (
      <button className="link-title" onClick={() => open({ name: 'routine', id: r.id })}>
        {title}
      </button>
    ) : (
      title
    )
    return (
      <Row title={label} info={info}>
        {r ? (
          <Switch
            value={r.enabled && !r.deletedAt}
            label={title}
            onChange={(enabled) =>
              mutate('/routines/' + r.id, { enabled, ...(r.deletedAt ? { restore: true } : {}) }, 'PATCH')
            }
          />
        ) : (
          <span className="muted">Removed</span>
        )}
      </Row>
    )
  }
  return (
    <>
      <h2>Notifications</h2>
      <Row
        title="Get notified"
        info={
          <>
            OpenDawn can notify you when it replies while you’re away.{' '}
            {native
              ? 'Keep OpenDawn running to receive alerts.'
              : 'Keep this window open to receive browser alerts.'}
            {permission === 'denied' && (
              <p className="blocked">Allow notifications for OpenDawn in your browser or system settings.</p>
            )}
            {(permission === 'unsupported' || permission === 'unavailable') && (
              <p className="blocked">
                This window doesn’t support browser notifications. Use Open in Browser to enable them.
              </p>
            )}
          </>
        }
      >
        <Switch
          value={p.notifications && (native ? nativeEnabled : permission === 'granted')}
          label="Get notified"
          disabled={permission === 'unsupported' || permission === 'unavailable'}
          onChange={toggle}
        />
      </Row>
      {routine(
        'brief',
        'Morning brief',
        'Start the day with meetings, messages and tasks that need your attention. Open the schedule to edit the time.',
      )}
      {routine(
        'checkin',
        'Check-ins',
        'OpenDawn checks your connected apps during the day and lets you know when something needs attention.',
      )}
      <Row
        title="Quiet hours"
        info={
          p.quietStart === p.quietEnd
            ? 'Quiet hours are off. Set different times to turn them on.'
            : 'Briefs and check-ins wait until quiet hours end. Changing the end time also sets your morning brief.'
        }
      >
        <div className="row">
          <TimeSelect
            label="Quiet hours start"
            value={p.quietStart}
            onChange={(quietStart) => patch({ quietStart })}
          />
          <span className="muted">to</span>
          <TimeSelect label="Quiet hours end" value={p.quietEnd} onChange={(quietEnd) => patch({ quietEnd })} />
        </div>
      </Row>
      <Row title="Time zone" info="Your schedules, morning brief and check-ins follow this time zone.">
        <select value={p.timezone} aria-label="Time zone" onChange={(e) => patch({ timezone: e.target.value })}>
          {[...new Set([p.timezone, ...timezoneNames])].map((zone) => (
            <option key={zone} value={zone}>
              {zone.replaceAll('_', ' ')}
            </option>
          ))}
        </select>
      </Row>
      <Row title="Sounds" info="Play a sound when a reply arrives.">
        <Switch value={p.sounds} label="Sounds" onChange={(sounds) => patch({ sounds })} />
      </Row>
      <SectionTitle>Scheduled work</SectionTitle>
      <Row
        title="Work in the background"
        info="Run reminders, briefs and scheduled tasks while this computer is awake and OpenDawn is running."
      >
        <Switch
          label="Work in the background"
          value={p.background}
          onChange={(background) => patch({ background })}
        />
      </Row>
      <Row
        title="Prepare drafts ahead of time"
        info="During a scheduled brief or check-in, prepare up to two email replies or meeting agendas from your connected apps. Drafts stay in your workspace for review."
      >
        <Switch
          label="Prepare drafts ahead of time"
          value={p.prepare}
          onChange={(prepare) => patch({ prepare })}
        />
      </Row>
      <Row
        title="Include sent Gmail in local briefs"
        info="Use recent sent snippets to notice your promises and replies during local briefs and check-ins. This uses existing Gmail read access. It never sends mail."
      >
        <Switch
          label="Include sent Gmail in local briefs"
          value={Boolean(p.sentMailBriefs)}
          onChange={(sentMailBriefs) => patch({ sentMailBriefs })}
        />
      </Row>
      <Row
        title="Follow up on commitments"
        info="Ask once about promises you made in ordinary chats two to seven days ago. A direct reply skips the follow-up. Good for messages like “I’ll confirm the room.”"
      >
        <Switch
          label="Follow up on commitments"
          value={Boolean(p.quietFollowUp)}
          onChange={(quietFollowUp) => patch({ quietFollowUp })}
        />
      </Row>
    </>
  )
}

const noteKinds: Record<Note['kind'], { heading: Section; word: string; summary: string; examples: string[] }> = {
  rule: {
    heading: 'Rules',
    word: 'rule',
    summary: 'Guide OpenDawn and set limits on when it can send mail or schedule events.',
    examples: [
      'Don’t email anyone on weekends',
      'Ask me before declining an invite',
      'Never schedule a meeting before 9 AM',
    ],
  },
  memory: {
    heading: 'Memory',
    word: 'memory',
    summary: 'Save facts and preferences for future chats. You can also start a message with “Remember that…”',
    examples: ['I prefer Australian English.', 'I usually work Monday through Friday.'],
  },
  skill: {
    heading: 'Skills',
    word: 'skill',
    summary: 'Save reusable instructions. Type / in a conversation to choose a skill.',
    examples: [
      'Summarize the attached notes into decisions, open questions, next steps and owners. Mark anything uncertain.',
      'Review this plan for assumptions, risks and the smallest practical next step.',
    ],
  },
}
function Notes({ kind }: { kind: Note['kind'] }) {
  const { data, mutate, go, compose, channel, notice, open } = useApp()
  const { prefs, patch } = usePrefs()
  const config = noteKinds[kind]
  const notes = data.notes.filter((n) => n.kind === kind)
  const [editing, setEdit] = useState<{ id?: string; title: string; body: string; enforce: boolean }>()
  const check = editing && kind === 'rule' ? ruleWindow(editing.body) : undefined
  const [remove, setRemove] = useState('')
  const start = (body = '', id?: string, title = '') => {
    setEdit({ id, title, body, enforce: id ? !!notes.find((n) => n.id === id)?.enforce : true })
    setRemove('')
  }
  const save = async () => {
    if (!editing?.body.trim()) return
    const { id, title, body } = editing
    const item = await mutate<Note>(
      '/notes' + (id ? '/' + id : ''),
      {
        kind,
        title: title.trim() || body.trim().slice(0, 80),
        body,
        ...(kind === 'rule' && { enforce: Boolean(check && editing.enforce) }),
      },
      id ? 'PATCH' : 'POST',
    )
    if (item) {
      setEdit(undefined)
      notice(config.heading + ' updated')
    }
  }
  return (
    <>
      <h2>{config.heading}</h2>
      {kind === 'memory' && (
        <>
          <Row
            title="Use saved memories"
            info="Manual notes below can go to your selected model, including an online model. Turning this off also turns off all work memory options."
          >
            <Switch label="Use saved memories" value={prefs.memory} onChange={(memory) => patch({ memory })} />
          </Row>
          <HistorySetting />
          <GenerationSetting />
          <MemoryReview />
          <WorkMemoryPanel />
          <SectionTitle>Past chats</SectionTitle>
          <Row
            title={
              data.pastCount
                ? data.pastCount + (data.pastCount === 1 ? ' imported chat' : ' imported chats')
                : 'Import conversations'
            }
            info="Preview a Claude, ChatGPT or OpenDawn export. Imported text stays in a separate, searchable collection."
          >
            <button className="btn" onClick={() => open({ name: 'past' })}>
              {data.pastCount ? 'Manage' : 'Import chats'}
            </button>
          </Row>
          {!!data.pastCount && (
            <Row
              title="Reference imported chats"
              info={
                prefs.history
                  ? 'Use relevant excerpts in regular chats with local models. OpenDawn shows which chats it used.'
                  : 'Turn on Reference earlier conversations to use local recall.'
              }
            >
              <Switch
                disabled={!prefs.history}
                label="Reference imported chats"
                value={Boolean(prefs.referencePast && prefs.history)}
                onChange={(referencePast) => patch({ referencePast })}
              />
            </Row>
          )}
          <SectionTitle>Saved memories</SectionTitle>
        </>
      )}
      <p className="pref-note notes-description">{config.summary}</p>
      {notes.map((note) => (
        <div className="saved-note" key={note.id}>
          <div className="row">
            <button className="note-summary" onClick={() => start(note.body, note.id, note.title)}>
              {kind === 'skill' && <strong>{note.title}</strong>}
              <span className={cx(!note.enabled && 'muted')}>{note.body}</span>
              {kind === 'rule' && (
                <small className="rule-scope">
                  {!note.enabled
                    ? 'Off'
                    : note.enforce && ruleWindow(note.body)
                      ? 'Checked before approval'
                      : 'Model guidance'}
                </small>
              )}
            </button>
            {kind === 'skill' && note.enabled && (
              <IconButton
                label={'Use ' + note.title}
                icon={ArrowRight}
                onClick={() => {
                  go({ view: 'chat' })
                  compose({ channel: channel.id, skill: note.id })
                }}
              />
            )}
            <Switch
              label={'Enable ' + note.title}
              value={note.enabled}
              onChange={(enabled) => mutate('/notes/' + note.id, { enabled }, 'PATCH')}
            />
            <Menu
              align="end"
              trigger={
                <button className="icon-btn" aria-label={'Options for ' + note.title}>
                  <DotsThree size={18} weight="bold" />
                </button>
              }
            >
              <Item icon={PencilSimple} onClick={() => start(note.body, note.id, note.title)}>
                Edit
              </Item>
              <Item icon={Trash} danger onClick={() => setRemove(note.id)}>
                Delete
              </Item>
            </Menu>
          </div>
          {remove === note.id && (
            <div className="dialog-actions">
              <button className="btn" onClick={() => setRemove('')}>
                Cancel
              </button>
              <Submit
                className="btn destructive"
                onClick={async () => {
                  if (await mutate('/notes/' + note.id, {}, 'DELETE')) {
                    setRemove('')
                    if (editing?.id === note.id) setEdit(undefined)
                  }
                }}
              >
                Delete {config.word}
              </Submit>
            </div>
          )}
        </div>
      ))}
      {editing ? (
        <form
          className="note-form stack"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          {kind === 'skill' && (
            <label className="field">
              Name
              <input
                autoFocus
                required
                maxLength={70}
                value={editing.title}
                placeholder="Meeting notes"
                onChange={(e) => setEdit({ ...editing, title: e.target.value })}
              />
            </label>
          )}
          <label className="field">
            {kind === 'skill' ? 'Instructions' : editing.id ? 'Edit ' + config.word : 'Add a ' + config.word}
            <textarea
              autoFocus={kind !== 'skill'}
              rows={3}
              required
              maxLength={6000}
              value={editing.body}
              onChange={(e) => setEdit({ ...editing, body: e.target.value })}
            />
          </label>
          {kind === 'rule' &&
            (check ? (
              <label className="rule-limit">
                <input
                  type="checkbox"
                  checked={editing.enforce}
                  onChange={(e) => setEdit({ ...editing, enforce: e.target.checked })}
                />
                <span>
                  {explainWindow(check, prefs.timezone)}
                  <small>
                    {check.action === 'send_email'
                      ? 'You can still prepare a draft. The check runs when you choose Send.'
                      : 'Checked against the start date. Hour limits apply only to timed events.'}{' '}
                    Other apps and MCP tools are outside this check.
                  </small>
                </span>
              </label>
            ) : (
              <p className="pref-note">
                This wording guides the model. Use a simple time or day restriction to block an email or calendar
                action.
              </p>
            ))}
          <div className="dialog-actions">
            <button className="btn" type="button" onClick={() => setEdit(undefined)}>
              Cancel
            </button>
            <button
              className="btn primary"
              disabled={!editing.body.trim() || (kind === 'skill' && !editing.title.trim())}
            >
              Save
            </button>
          </div>
        </form>
      ) : (
        <button className="note-add" onClick={() => start()}>
          <Plus size={18} />
          Add a {config.word}
        </button>
      )}
      {!editing && config.examples.some((t) => !notes.some((n) => n.body === t)) && (
        <>
          <SectionTitle>Examples</SectionTitle>
          {config.examples
            .filter((t) => !notes.some((n) => n.body === t))
            .map((example) => (
              <button key={example} className="note-add" onClick={() => start(example)}>
                <Plus size={18} />
                {example}
              </button>
            ))}
        </>
      )}
      {kind === 'rule' && (
        <p className="pref-note guard-note">
          You still review important actions. For mail and calendars, you can also block specific days or times.
        </p>
      )}
    </>
  )
}

function UsagePanel() {
  const { data } = useApp()
  const rows = Object.entries(data.usage)
  const total = rows.reduce((sum, [, v]) => sum + v.requests, 0)
  return (
    <>
      <h2>Usage</h2>
      <Row title="Model requests" info="Successful generations recorded in this workspace.">
        <strong>{total.toLocaleString()}</strong>
      </Row>
      <Row title="Files" info="Documents, spreadsheets, pages and other items in Make.">
        <strong>{data.artifacts.length}</strong>
      </Row>
      <Row title="Tasks resolved">
        <strong>{data.tasks.filter((t) => t.status === 'done').length}</strong>
      </Row>
      <SectionTitle>By model</SectionTitle>
      {rows.map(([name, v]) => (
        <Row
          key={name}
          title={name}
          info={
            v.inputCharacters.toLocaleString() +
            ' input characters · ' +
            v.outputCharacters.toLocaleString() +
            ' output characters · ' +
            (v.duration / 1000).toFixed(1) +
            ' seconds'
          }
        >
          <span>
            {v.requests.toLocaleString()} {v.requests === 1 ? 'request' : 'requests'}
          </span>
        </Row>
      ))}
      {!rows.length && <p className="pref-note">Send your first message to see model usage here.</p>}
      <p className="pref-note guard-note">
        Totals are measured locally. Provider quotas and billing are managed by the respective accounts.
      </p>
    </>
  )
}

function Account({ select }: { select: (section: Section) => void }) {
  const { mutate, notice } = useApp()
  const { prefs, patch } = usePrefs()
  const [name, setName] = useState(prefs.name)
  const [savingName, setSavingName] = useState(false)
  const saveName = async () => {
    if (savingName || !name.trim() || name.trim() === prefs.name) return
    setSavingName(true)
    try {
      const updated = await patch({ name })
      if (updated) {
        setName(updated.name)
        notice('Display name saved')
      }
    } finally {
      setSavingName(false)
    }
  }
  const [reset, showReset] = useState(false)
  const [confirm, setConfirm] = useState('')
  const erase = async () => {
    if (await mutate('/reset', { confirm })) {
      for (const storage of [sessionStorage, localStorage])
        for (const key of Object.keys(storage)) if (key.startsWith(workspaceKey(''))) storage.removeItem(key)
      history.replaceState(null, '', '/')
      location.reload()
    }
  }
  return (
    <>
      <h2>Account</h2>
      <h3 className="privacy-profile">Profile</h3>
      <Row title="Workspace" className="privacy-workspace">
        <span>On this computer</span>
      </Row>
      <Row title="Display name" className="profile-display-name">
        <form
          className="row"
          onSubmit={(event) => {
            event.preventDefault()
            void saveName()
          }}
        >
          <label className="privacy-name-field">
            <input
              className="input"
              value={name}
              readOnly={savingName}
              maxLength={60}
              aria-label="Display name"
              onChange={(e) => setName(e.target.value)}
            />
            <PencilSimple size={14} aria-hidden="true" />
          </label>
          {name.trim() !== prefs.name && (
            <button className="btn primary" type="submit" disabled={savingName || !name.trim()}>
              Save
            </button>
          )}
        </form>
      </Row>
      <SectionTitle>Privacy</SectionTitle>
      <HistorySetting account />
      <GenerationSetting />
      <Row title="OpenDawn’s memory" info="Review suggestions and view, add, edit or delete saved memories.">
        <button className="btn" onClick={() => select('Memory')}>
          Open
        </button>
      </Row>
      <BrowserPrivacy />
      <SectionTitle>Workspace data</SectionTitle>
      <Row
        title="Export workspace"
        info="Download chats, tasks, preferences, connected app names, files made in OpenDawn and version history as JSON. Uploaded binaries and sign-in credentials are excluded."
      >
        <a className="btn" href="/api/export" download>
          <DownloadSimple size={16} />
          Export
        </a>
      </Row>
      <Row
        title="Reset workspace"
        info="Erase local conversations, saved memories, settings, generated files and attachments, and disconnect plugins. Files on disk in connected folders and project folders will stay there."
      >
        <button className="btn danger" onClick={() => showReset(!reset)}>
          Reset
        </button>
      </Row>
      {reset && (
        <div className="stack reset-prompt">
          <label className="field">
            Type DELETE to permanently erase the workspace
            <input className="input" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </label>
          <div className="dialog-actions">
            <button
              className="btn"
              onClick={() => {
                setConfirm('')
                showReset(false)
              }}
            >
              Cancel
            </button>
            <Submit className="btn destructive" disabled={confirm !== 'DELETE'} onClick={erase}>
              Delete workspace data
            </Submit>
          </div>
        </div>
      )}
    </>
  )
}

function Connected() {
  const { data, open } = useApp()
  return (
    <>
      <div className="row">
        <h2>Plugins</h2>
        <span className="spacer" />
        <button className="btn" onClick={() => open({ name: 'plugins' })}>
          <Plus size={16} />
          Add plugins
        </button>
      </div>
      <p className="pref-note">Choose which apps, folders and tools OpenDawn can access.</p>
      <button className="settings-plugin" onClick={() => open({ name: 'plugins', id: 'oauth' })}>
        <PluginMark name="mcp" />
        <span>
          <strong>Connect with OAuth</strong>
          <small>Browse account sign-ins and {hostedMcp.length} hosted MCP services.</small>
        </span>
        <CaretRight size={14} />
      </button>
      <SectionTitle>Connected</SectionTitle>
      {data.connectors.filter(connected).map((c) => (
        <button className="settings-plugin" key={c.id} onClick={() => open({ name: 'plugins', id: c.id })}>
          <PluginMark name={iconFor(c)} connected />
          <span>
            <strong>{c.name}</strong>
            <small>{accessLabel(c)}</small>
          </span>
          <CaretRight size={14} />
        </button>
      ))}
      {!data.connectors.some(connected) && <p className="pref-note">No connected apps yet.</p>}
      {data.connectors.some((c) => !connected(c)) && <SectionTitle>Needs attention</SectionTitle>}
      {data.connectors
        .filter((c) => !connected(c))
        .map((c) => (
          <button className="settings-plugin" key={c.id} onClick={() => open({ name: 'plugins', id: c.id })}>
            <PluginMark name={iconFor(c)} />
            <span>
              <strong>{c.name}</strong>
              <small>{accessLabel(c)}</small>
            </span>
            <CaretRight size={14} />
          </button>
        ))}
      <SectionTitle>Available</SectionTitle>
      {availablePlugins(data.connectors, '', undefined, Boolean(nativeApple() || data.options.appleAvailable)).map(
        (p) => (
          <button className="settings-plugin" key={p.key} onClick={() => open({ name: 'plugins', id: p.key })}>
            <PluginMark name={p.key} />
            <span>
              <strong>{p.title}</strong>
              <small>{p.summary}</small>
            </span>
            <Plus size={17} />
          </button>
        ),
      )}
    </>
  )
}
export function Settings({ initial }: { initial?: Section }) {
  const { open, data, small } = useApp()
  const [section, select] = useState<Section>(initial || 'General')
  const [show, setShow] = useState(!small || !!initial)
  const [query, setQuery] = useState('')
  const close = () => open(null)
  const content = useRef<HTMLDivElement>(null)
  const choose = (name: Section) => {
    select(name)
    setShow(true)
    setQuery('')
    if (content.current) content.current.scrollTop = 0
  }
  const keys = (Object.keys(sections) as Section[]).filter((s) =>
    (s + ' ' + sections[s].terms).toLowerCase().includes(query.trim().toLowerCase()),
  )
  useEffect(() => {
    if (!small) setShow(true)
  }, [small])
  const selected = query && keys.length ? keys[0] : section
  return (
    <Modal title="Settings" className="settings-dialog" close={close}>
      <div className="settings-layout">
        {(!small || !show) && (
          <nav className="pref-nav" aria-label="Settings">
            <FilterBox value={query} onChange={setQuery} placeholder="Search" />
            {keys.map((key) => {
              const Mark = sections[key].icon
              return (
                <button
                  className={cx('pref-nav-item', selected === key && 'active')}
                  key={key}
                  onClick={() => choose(key)}
                  aria-current={selected === key ? 'page' : undefined}
                >
                  <Mark size={18} />
                  {key}
                  <span className="spacer" />
                  {key === 'Plugins' && <small>{data.connectors.filter(connected).length}</small>}
                  {small && <CaretRight size={14} />}
                </button>
              )
            })}
            {!keys.length && <p className="pref-note">No matching settings</p>}
          </nav>
        )}
        {(!small || show) && (
          <div className="pref-page" key={selected} ref={content}>
            {small && (
              <button className="text-btn pref-back" onClick={() => setShow(false)}>
                <CaretLeft size={16} />
                Settings
              </button>
            )}
            {selected === 'General' ? (
              <General select={choose} />
            ) : selected === 'Models' ? (
              <Models />
            ) : selected === 'Notifications' ? (
              <Notifications />
            ) : selected === 'Account' ? (
              <Account select={choose} />
            ) : selected === 'Usage' ? (
              <UsagePanel />
            ) : selected === 'Plugins' ? (
              <Connected />
            ) : (
              <Notes kind={selected === 'Rules' ? 'rule' : selected === 'Skills' ? 'skill' : 'memory'} />
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}
