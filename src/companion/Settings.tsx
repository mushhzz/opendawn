import { useEffect, useRef, useState, type FormEvent } from 'react'
import { DeviceMobile, Copy, Check } from '@phosphor-icons/react'
import { request, useApp } from '../workspace.tsx'
import type { PhoneCode, PhoneSettings } from '../../shared/companion.ts'
import { matches, PreviewList, PreviewPicker, type Picked } from './Previews.tsx'
import { DeviceOptions } from './DeviceOptions.tsx'
import './settings.css'

function Copyable({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)
  return (
    <>
      <div className="phone-copy row">
        <code>{text}</code>
        <button
          className="btn"
          aria-label={'Copy ' + label}
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text)
              setFailed(false)
              setCopied(true)
            } catch {
              setFailed(true)
            }
          }}
        >
          {copied ? <Check size={16} /> : <Copy size={16} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      {failed && <small role="status">Select the text and copy it manually.</small>}
    </>
  )
}

function Instructions({ origin, port }: { origin: string; port: number }) {
  const https = origin.endsWith(':8443') ? '8443' : '443'
  return (
    <div className="phone-setup">
      <p>
        On your computer, check <code>tailscale serve status</code>. Use a dedicated, unused HTTPS address. Never
        replace another service or publish the main OpenDawn port.
      </p>
      <p>If the port is free, run this in a terminal. Leave it running while you use your phone.</p>
      <Copyable label="Serve command" text={'tailscale serve --https=' + https + ' http://127.0.0.1:' + port} />
      <p>
        Match the address printed by Serve to this one. On your phone, connect to Tailscale with the same login and
        open this address.
      </p>
      <Copyable label="phone address" text={origin} />
      <p>
        For a Home Screen app, install it before pairing. A browser and an installed app may need separate codes.
      </p>
      <p>
        Press Control-C in the terminal to stop Serve before turning off phone access or quitting OpenDawn. Never
        use Funnel or expose the phone port to the internet.
      </p>
    </div>
  )
}

export function CompanionSettings() {
  const { data } = useApp()
  const [settings, setSettings] = useState<PhoneSettings>()
  const [show, setShow] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [consent, setConsent] = useState(false)
  const [origin, setOrigin] = useState('')
  const [login, setLogin] = useState('')
  const [selected, choose] = useState<string[]>([])
  const [ask, setAsk] = useState(false)
  const [save, setSave] = useState(false)
  const [goals, setGoals] = useState(false)
  const [pick, setPick] = useState(false)
  const [results, setResults] = useState<Picked[]>([])
  const [code, setCode] = useState<PhoneCode>()
  const [confirm, setConfirm] = useState<string>()
  const mounted = useRef(false)
  const serial = useRef(0)
  const [tick, setTick] = useState(0)
  const options = data.channels.filter(
    (c) =>
      !c.archived &&
      (c.kind === 'main' || c.kind === 'channel') &&
      (!c.parent || data.channels.some((p) => p.kind === 'group' && p.id === c.parent && !p.archived)),
  )
  const active = settings?.access
  const model = data.settings.model
  const canAsk = model.provider === 'ollama' && Boolean(model.model)
  const isPending = Boolean(settings?.pending)
  const awaitingPhone = settings?.devices.some((d) => d.mail || d.notifications?.state === 'waiting')
  const channels = active?.channels.map((id) => options.find((c) => c.id === id)?.title || 'Unavailable channel')
  const validAddress = /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net(:8443)?\/?$/i.test(origin.trim())
  const valid =
    selected.length > 0 &&
    selected.length <= 12 &&
    consent &&
    validAddress &&
    Boolean(login.trim()) &&
    selected.every((id) => options.some((c) => c.id === id)) &&
    (!pick ||
      (results.length > 0 &&
        results.every((r) => selected.includes(r.channel) && data.artifacts.some((file) => matches(file, r))))) &&
    (!ask || canAsk)
  const time = (at: number) =>
    new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      serial.current++
    }
  }, [])
  useEffect(() => {
    if (busy) return
    let cancelled = false
    const controller = new AbortController()
    async function refresh() {
      const sequence = ++serial.current
      try {
        const status = await request<PhoneSettings>('/companion', undefined, 'GET', controller.signal)
        if (!cancelled && sequence === serial.current) {
          setSettings(status)
          setCode((prev) =>
            prev?.id === status.pending?.id && (prev?.expires || 0) > Date.now() ? prev : undefined,
          )
        }
      } catch (e) {
        if (!cancelled && sequence === serial.current) {
          setCode(undefined)
          setError(e instanceof Error ? e.message : 'Could not check phone access.')
        }
      }
    }
    void refresh()
    const timer = setInterval(
      () => {
        if (document.visibilityState === 'visible') void refresh()
      },
      isPending ? 2500 : awaitingPhone ? 5000 : 20000,
    )
    const visibility = () => {
      if (document.hidden) setCode(undefined)
      else void refresh()
    }
    document.addEventListener('visibilitychange', visibility)
    return () => {
      cancelled = true
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [busy, isPending, awaitingPhone, tick])

  async function update(path: string, input: unknown) {
    if (busy) return
    setBusy(true)
    setConfirm(undefined)
    serial.current++
    setError('')
    setCode(undefined)
    try {
      if (path === 'issue') {
        const grant = await request<PhoneCode>('/companion/issue', input)
        if (mounted.current && !document.hidden) {
          setCode(grant)
          setSettings((prev) => prev && { ...prev, pending: { id: grant.id, expires: grant.expires } })
        }
      } else {
        const status = await request<PhoneSettings>('/companion/' + path, input)
        if (mounted.current) {
          setSettings(status)
          if (path === 'enable' || path === 'disable') {
            setConsent(false)
            setShow(false)
            setLogin('')
            setOrigin('')
            choose([])
            setAsk(false)
            setSave(false)
            setGoals(false)
            setPick(false)
            setResults([])
          }
        }
      }
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : 'Could not update phone access.')
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  function enable(e: FormEvent) {
    e.preventDefault()
    if (!valid) return
    void update('enable', {
      origin: origin.trim(),
      login: login.trim(),
      channels: selected,
      model: ask ? model.model : undefined,
      saveTasks: save,
      goals: goals || undefined,
      results: pick ? results : undefined,
      confirm: true,
    })
  }
  return (
    <section aria-label="Phone access" className="phone-settings">
      <div className="row">
        <DeviceMobile size={20} />
        <strong>Phone access</strong>
        <span className="spacer" />
        {settings && !active && (
          <button className="btn" type="button" onClick={() => setShow(!show)}>
            {show ? 'Close setup' : 'Set up'}
          </button>
        )}
        {active && <span className="muted">{settings.listening ? 'Enabled' : 'Unavailable'}</span>}
      </div>
      {error && (
        <div role="alert" className="phone-failure">
          <span>{error}</span>{' '}
          <button
            className="btn"
            type="button"
            disabled={busy}
            onClick={() => {
              setError('')
              setTick(tick + 1)
            }}
          >
            Refresh
          </button>
        </div>
      )}
      {!settings && !error && <p role="status">Checking access…</p>}
      {!active && settings && (
        <p>
          Pair a phone on your private Tailscale network to see selected conversations, briefs and tasks while this
          computer is awake.
        </p>
      )}
      {!active && show && settings && (
        <form onSubmit={enable} className="phone-setup">
          <p>
            Both devices need Tailscale with private HTTPS enabled. This sets up a separate local port. You
            configure Serve yourself after setup. Use a dedicated address and never enable Funnel.
          </p>
          <label className="phone-field">
            Private HTTPS address
            <input
              className="input"
              type="url"
              placeholder="https://computer.tailnet.ts.net:8443"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={origin}
              onChange={(e) => setOrigin(e.target.value)}
              required
              maxLength={190}
            />
          </label>
          <p>
            Use your computer’s full Tailscale name and port 8443 or the default HTTPS port. Check the name in the
            Tailscale app.
          </p>
          <label className="phone-field">
            Your Tailscale login
            <input
              className="input"
              type="text"
              placeholder="you@example.com"
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              value={login}
              onChange={(e) => setLogin(e.target.value)}
              required
              maxLength={180}
            />
          </label>
          <fieldset className="phone-channels">
            <legend>Share up to 12 channels</legend>
            {options.map((c) => (
              <label key={c.id}>
                <input
                  type="checkbox"
                  checked={selected.includes(c.id)}
                  disabled={selected.length >= 12 && !selected.includes(c.id)}
                  onChange={(e) => {
                    setConsent(false)
                    if (!e.target.checked) setResults(results.filter((result) => result.channel !== c.id))
                    choose(e.target.checked ? [...selected, c.id] : selected.filter((id) => id !== c.id))
                  }}
                />
                <span>{c.title}</span>
              </label>
            ))}
          </fieldset>
          <p>
            Each paired phone can read recent chat text, brief details and task titles in those channels, including
            sensitive information already quoted from other apps. Project sessions and original files stay on this
            computer. Notifications and one-time Gmail reviews require separate permission for each phone.
          </p>
          <label className="phone-check">
            <input
              type="checkbox"
              checked={goals}
              onChange={(e) => {
                setGoals(e.target.checked)
                setConsent(false)
              }}
            />
            <span>Share goal progress</span>
          </label>
          <p>
            Include current and future goals in these channels. Phones see titles, stages and step counts. Goals
            with private sources, attachments or email show only progress.
          </p>
          <label className="phone-check">
            <input
              type="checkbox"
              checked={pick}
              onChange={(e) => {
                setPick(e.target.checked)
                setConsent(false)
                setResults([])
              }}
            />
            <span>Choose Make previews to share</span>
          </label>
          {pick && (
            <PreviewPicker
              key={selected.join('/')}
              channels={selected}
              items={results}
              onChange={(items) => {
                setResults(items)
                setConsent(false)
              }}
            />
          )}
          <label className="phone-check">
            <input
              type="checkbox"
              checked={ask}
              disabled={!canAsk && !ask}
              onChange={(e) => {
                setAsk(e.target.checked)
                setConsent(false)
              }}
            />
            <span>Allow chat with {canAsk ? model.model : 'a local Ollama model'}</span>
          </label>
          <p>
            {canAsk
              ? 'Chat uses recent text from the selected channel without tools. Changing the model pauses phone chat.'
              : 'Select a local Ollama model under Models to allow phone questions.'}
          </p>
          <label className="phone-check">
            <input
              type="checkbox"
              checked={save}
              onChange={(e) => {
                setSave(e.target.checked)
                setConsent(false)
              }}
            />
            <span>Allow saving tasks for later</span>
          </label>
          <p>
            Saved tasks wait on this computer until you start them. Messages and tasks become part of normal
            workspace history.
          </p>
          <label className="phone-check">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>I trust this computer and want to share this selection with phones I pair for 30 days.</span>
          </label>
          <div className="row">
            <button type="submit" className="btn primary" disabled={!valid || busy}>
              Enable phone access
            </button>
          </div>
        </form>
      )}
      {active && settings && (
        <>
          <p className="selectable">
            {active.origin}
            <br />
            {active.login}
          </p>
          <p>
            <strong>Shared channels</strong> · {channels?.join(', ')}
          </p>
          {active.channels.length > 1 && (
            <details>
              <summary>Manage shared channels</summary>
              {active.channels.map((channel, i) => {
                const target = active.id + '/' + channel
                return (
                  <div className="phone-device" key={target}>
                    <span>{channels?.[i]}</span>
                    {confirm === target ? (
                      <>
                        <p>
                          All phones will lose access to this channel and its previews. Pending phone questions
                          here will stop. Sharing it again requires a new setup.
                        </p>
                        <div className="row phone-actions">
                          <button
                            type="button"
                            className="btn danger"
                            disabled={busy}
                            onClick={() => update('withdraw', { id: active.id, scope: 'channel', channel })}
                          >
                            Stop sharing now
                          </button>
                          <button type="button" className="btn" onClick={() => setConfirm(undefined)}>
                            Cancel
                          </button>
                        </div>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        aria-label={'Stop sharing ' + channels?.[i]}
                        onClick={() => setConfirm(target)}
                      >
                        Stop sharing
                      </button>
                    )}
                  </div>
                )
              })}
            </details>
          )}
          <p>
            {active.model
              ? model.provider === 'ollama' && active.model === model.model
                ? 'Chat with ' + active.model
                : 'Chat paused because the model changed'
              : 'Chat is read-only'}
            {active.saveTasks ? ' · Save tasks for later' : ''}
          </p>
          {(active.goals || active.results?.length) && (
            <div className="phone-previews">
              <strong>Read-only work</strong>
              {active.goals && (
                <div className="phone-device">
                  <span>Goal progress in shared channels</span>
                  <button
                    className="btn"
                    type="button"
                    disabled={busy}
                    onClick={() => update('withdraw', { id: active.id, scope: 'goals' })}
                  >
                    Stop sharing goals
                  </button>
                </div>
              )}
              <PreviewList
                items={active.results ?? []}
                disabled={busy}
                remove={(result) => update('withdraw', { id: active.id, scope: 'result', result })}
              />
              <p>
                Removing access affects every paired phone. To share more, turn access off and set it up again.
              </p>
            </div>
          )}
          {!settings.listening && (
            <p role="alert">
              The phone port is unavailable. Check for another app using it, then turn phone access off and set it
              up again.
            </p>
          )}
          {settings.listening && (
            <details open={!settings.devices.length && !isPending}>
              <summary>Connect through Tailscale Serve</summary>
              <Instructions origin={active.origin} port={settings.port} />
            </details>
          )}
          {settings.devices.map((d) => (
            <section aria-label={d.name + ' · ' + d.id.slice(-6)} key={d.id}>
              <div className="phone-device">
                <div>
                  <strong>{d.name}</strong>
                  <p>
                    Device {d.id.slice(-6)} · Paired {new Date(d.added).toLocaleDateString()} · Expires{' '}
                    {new Date(d.expires).toLocaleDateString()}
                  </p>
                </div>
                {confirm === d.id ? (
                  <div className="row">
                    <button
                      type="button"
                      className="btn danger"
                      onClick={() => update('revoke', { id: active.id, device: d.id })}
                    >
                      Revoke now
                    </button>
                    <button type="button" className="btn" onClick={() => setConfirm(undefined)}>
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    aria-label={'Revoke ' + d.name}
                    onClick={() => setConfirm(d.id)}
                  >
                    Revoke
                  </button>
                )}
              </div>
              <DeviceOptions
                access={active}
                device={d}
                busy={busy}
                listening={settings.listening}
                update={update}
              />
            </section>
          ))}
          {settings.pending && (
            <div className="phone-grant" role="status">
              {code?.id === settings.pending.id && (
                <strong>
                  {code.code.slice(0, 4)} {code.code.slice(4)}
                </strong>
              )}
              <p>
                Enter the code on your phone by {time(settings.pending.expires)}. Each code works once. Keep it
                private.
              </p>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => update('cancel', { id: settings.pending?.id })}
              >
                Cancel code
              </button>
            </div>
          )}
          <div className="row phone-actions">
            {settings.listening && (
              <button
                type="button"
                className="btn"
                disabled={busy || settings.devices.length >= 5}
                onClick={() => update('issue', { id: active.id })}
              >
                {settings.pending ? 'Get a new code' : 'Pair a phone'}
              </button>
            )}
            <button type="button" className="btn" disabled={busy} onClick={() => setConfirm('disable')}>
              Turn off phone access
            </button>
          </div>
          {confirm === 'disable' && (
            <div className="phone-setup">
              <p>
                This revokes every device and stops phone questions. First press Control-C in the terminal running
                Tailscale Serve. This app cannot stop the proxy for you.
              </p>
              <div className="row phone-actions">
                <button className="btn danger" type="button" onClick={() => update('disable', { id: active.id })}>
                  Turn off and revoke all
                </button>
                <button className="btn" type="button" onClick={() => setConfirm(undefined)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  )
}
