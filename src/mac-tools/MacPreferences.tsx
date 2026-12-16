import { useCallback, useEffect, useId, useRef, useState, type MouseEvent } from 'react'

type Action =
  | 'read'
  | 'showMenu'
  | 'hideMenu'
  | 'showStatus'
  | 'hideStatus'
  | 'keepAwake'
  | 'allowSleep'
  | 'addLogin'
  | 'removeLogin'
  | 'manageLogin'

type Bridge = { postMessage(message: { action: Action }): Promise<unknown> }

function nativeBridge() {
  if (typeof window === 'undefined' || window.top !== window) return
  const host = window as Window & { webkit?: { messageHandlers?: { opendawnMacPreferences?: Bridge } } }
  const bridge = host.webkit?.messageHandlers?.opendawnMacPreferences
  return typeof bridge?.postMessage === 'function' ? bridge : undefined
}

const loginNotes = {
  off: 'Start this copy of OpenDawn when you sign in to your Mac.',
  on: 'This copy opens when you sign in. Turn this off before moving the app.',
  pending: 'macOS needs your approval in Login Items. OpenDawn won’t open at login yet.',
  developer: 'To open at login, use the packaged Mac app. The developer launcher uses this checkout.',
  temporary: 'Move the app to a permanent folder, then reopen it to set up login.',
  unavailable: 'macOS couldn’t verify this copy. You can manage login items in System Settings.',
}
type Options = { menu: boolean; status: boolean; awake: boolean; login: keyof typeof loginNotes }

function valid(value: unknown): value is Options & { issue?: string } {
  const result = value as Partial<Options> | null
  return (
    typeof result?.menu === 'boolean' &&
    typeof result.status === 'boolean' &&
    (result.menu || !result.status) &&
    typeof result.awake === 'boolean' &&
    typeof result.login === 'string' &&
    Object.hasOwn(loginNotes, result.login)
  )
}
const notices: Record<string, string> = {
  cancelled: 'Cancelled. Your login setting is unchanged.',
  unavailable: 'Return to the OpenDawn window and try again.',
  menu: 'Show OpenDawn in the menu bar first.',
  changed: 'Your login setting changed in macOS. Check its current state and try again.',
  login:
    'macOS couldn’t update this login item. Locally signed builds may need to be added or removed manually in Login Items.',
}

function Option({
  title,
  note,
  checked,
  action,
  disabled,
  choose,
}: {
  title: string
  note: string
  checked: boolean
  action: Action
  disabled: boolean
  choose: (event: MouseEvent, action: Action) => void
}) {
  const description = useId()
  return (
    <div className="pref-row">
      <div className="pref-copy">
        <div className="pref-label">{title}</div>
        <div className="pref-note" id={description}>
          {note}
        </div>
      </div>
      <div className="pref-control">
        <button
          type="button"
          className="switch"
          role="switch"
          aria-checked={checked}
          aria-label={title}
          aria-describedby={description}
          data-opendawn-mac-action={action}
          disabled={disabled}
          onClick={(event) => choose(event, action)}
        >
          <span />
        </button>
      </div>
    </div>
  )
}

export function MacPreferences() {
  const [bridge] = useState(nativeBridge)
  return bridge ? <Preferences bridge={bridge} /> : null
}

function Preferences({ bridge }: { bridge: Bridge }) {
  const [options, setOptions] = useState<Options>()
  const [issue, setIssue] = useState<string>()
  const [saving, setSaving] = useState(false)
  const changing = useRef(false)
  const request = useRef(0)

  const send = useCallback(
    async (action: Action) => {
      // A focus refresh after the native confirmation must not replace its answer.
      if (changing.current) return
      const id = ++request.current
      const change = action !== 'read'
      if (change) {
        changing.current = true
        setSaving(true)
      }
      try {
        const response = await bridge.postMessage({ action })
        if (request.current !== id) return
        if (!valid(response)) throw Error()
        setOptions(response)
        setIssue(response.issue)
      } catch {
        if (request.current === id) setIssue('unavailable')
      } finally {
        if (change) {
          changing.current = false
          if (request.current === id) setSaving(false)
        }
      }
    },
    [bridge],
  )

  useEffect(() => {
    const refresh = () => void send('read')
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      request.current++
      window.removeEventListener('focus', refresh)
    }
  }, [send])

  function choose(event: MouseEvent, action: Action) {
    if (event.isTrusted) void send(action)
  }
  const pending = options?.login === 'pending'
  const manage = pending || options?.login === 'unavailable' || issue === 'login'
  const disabled = saving || issue === 'unavailable'
  const feedback = issue ? (Object.hasOwn(notices, issue) ? notices[issue] : notices.unavailable) : undefined

  return (
    <section aria-label="Mac app">
      <h3>Mac app</h3>
      {options && (
        <>
          <Option
            title="Show OpenDawn in the menu bar"
            note="You can always reopen the window from the Dock."
            checked={options.menu}
            action={options.menu ? 'hideMenu' : 'showMenu'}
            disabled={disabled}
            choose={choose}
          />
          <Option
            title="Show your status in the menu bar"
            note={
              options.menu
                ? 'Shows “Working” or “Ready” based only on OpenDawn’s own tasks.'
                : 'Show OpenDawn in the menu bar first.'
            }
            checked={options.status}
            action={options.status ? 'hideStatus' : 'showStatus'}
            disabled={disabled || !options.menu}
            choose={choose}
          />
          <Option
            title="Keep this Mac awake while OpenDawn works"
            note="Delay idle sleep for up to two hours of continuous work. Your display can sleep. This may use more battery."
            checked={options.awake}
            action={options.awake ? 'allowSleep' : 'keepAwake'}
            disabled={disabled}
            choose={choose}
          />
          <Option
            title="Open OpenDawn at login"
            note={loginNotes[options.login]}
            checked={options.login === 'on'}
            action={options.login === 'on' ? 'removeLogin' : 'addLogin'}
            disabled={disabled || !['on', 'off'].includes(options.login)}
            choose={choose}
          />
          {manage && (
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn"
                disabled={disabled}
                data-opendawn-mac-action="manageLogin"
                onClick={(event) => choose(event, 'manageLogin')}
              >
                Open Login Items…
              </button>
              {pending && (
                <button
                  type="button"
                  className="btn"
                  disabled={disabled}
                  data-opendawn-mac-action="removeLogin"
                  onClick={(event) => choose(event, 'removeLogin')}
                >
                  Remove login item
                </button>
              )}
            </div>
          )}
        </>
      )}
      {feedback && (
        <div className="pref-note" role={issue === 'cancelled' ? 'status' : 'alert'}>
          {feedback}{' '}
          {issue === 'unavailable' && (
            <button type="button" className="btn" disabled={saving} onClick={() => send('read')}>
              Try again
            </button>
          )}
        </div>
      )}
    </section>
  )
}
