import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy, HardDrives } from '@phosphor-icons/react'
import type { HostStatus, ModelCheck } from '../../server/host/index.ts'
import { request, useApp } from '../workspace.tsx'
import './host.css'

const modelNotes: Record<ModelCheck, string> = {
  unchecked: '',
  listed: 'Ollama listed your model at the last check. Test a reply in Models.',
  missing: 'Ollama didn’t list the selected local model. Install it on the host or choose another in Models.',
  unavailable: 'Couldn’t read the local Ollama catalog. Check that Ollama is running on the host.',
  manual: 'Use Test model in Models to check your local API. This check skips API credentials.',
  hosted: 'This model needs an online account. Host checks skip account sign-ins.',
  blocked: 'This host blocks online models. Select a local model in Models.',
}

function Command({ text, label }: { text: string; label: string }) {
  const [copy, setCopy] = useState<'idle' | 'done' | 'failed'>('idle')
  useEffect(() => {
    if (copy !== 'done') return
    const reset = setTimeout(() => setCopy('idle'), 2000)
    return () => clearTimeout(reset)
  }, [copy])
  return (
    <>
      <div className="host-command">
        <code className="selectable">{text}</code>
        <button
          className="btn"
          type="button"
          aria-label={(copy === 'done' ? 'Copied ' : 'Copy ') + label}
          aria-live="polite"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text)
              setCopy('done')
            } catch {
              setCopy('failed')
            }
          }}
        >
          {copy === 'done' ? <Check size={16} /> : <Copy size={16} />}
          {copy === 'done' ? 'Copied' : 'Copy'}
        </button>
      </div>
      {copy === 'failed' && <p role="status">Select the command to copy it manually.</p>}
    </>
  )
}

function Setup({ service, phonePort }: Pick<HostStatus, 'service' | 'phonePort'>) {
  const port = service ? Number(location.port) : 4419
  const phone = Number(phonePort) || 4429
  const flags = port === 4419 && phone === 4429 ? '' : ' --port ' + port + ' --phone-port ' + phone
  return (
    <details>
      <summary>{service ? 'Connect from a laptop' : 'Keep working while your laptop sleeps'}</summary>
      <div className="host-steps">
        {!service && (
          <>
            <p>
              The Mac app can delay idle sleep during active work for up to two hours. For overnight schedules, use
              a private Linux computer that stays awake. Start a separate workspace there.
            </p>
            <p>
              Follow the{' '}
              <a
                href="https://github.com/mushhzz/opendawn/blob/HEAD/docs/linux.md"
                target="_blank"
                rel="noopener noreferrer"
              >
                Linux setup guide
              </a>{' '}
              or open <code>docs/linux.md</code> in your checkout. After installing the app and a local model, run
              this read-only check.
            </p>
            <Command text="node scripts/linux/host.mjs --check" label="Linux readiness check" />
            <p>
              Preview with <code className="selectable">node scripts/linux/unit.mjs</code>. To create a new unit
              without starting it, run the next command. Review the unit and follow the activation and logout
              checks in the guide.
            </p>
            <Command text="node scripts/linux/host.mjs --prepare" label="Linux service preparation" />
            <p>
              Pause duplicate schedules on this computer. Reconnect sources on Linux and never sync a running
              database or copy sign-in files.
            </p>
          </>
        )}
        {service && (
          <>
            <p>
              On Linux, check startup after logout, the worker and the selected model. Verify again after a reboot.
              The host and its model server must stay awake.
            </p>
            <Command text={'node scripts/linux/host.mjs --status' + flags} label="Linux service check" />
          </>
        )}
        <p>
          On your laptop, replace <code>user@linux-host</code> with your trusted SSH destination. Use the same
          desktop port at both ends.
        </p>
        <Command
          key={port}
          text={`ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:${port}:127.0.0.1:${port} user@linux-host`}
          label="private SSH tunnel"
        />
        <p>
          With the tunnel open, visit <code className="selectable">http://127.0.0.1:{port}/</code> in a browser.
          Control-C closes the tunnel. The Linux service keeps working.
        </p>
        <p>
          For a phone, use Phone access in the Linux workspace. Keep its private Serve session on that host. Never
          publish the desktop or model port.
        </p>
      </div>
    </details>
  )
}

function uptime(seconds: number) {
  if (seconds < 60) return 'under a minute'
  if (seconds < 3600) return Math.floor(seconds / 60) + ' min'
  return Math.floor(seconds / 3600) + ' h ' + Math.floor((seconds % 3600) / 60) + ' min'
}

export function HostSettings({ select }: { select?: (section: 'Models' | 'Notifications') => void }) {
  const { data } = useApp()
  const { model } = data.settings
  const [status, setStatus] = useState<HostStatus>()
  const [error, setError] = useState(false)
  const [checking, setChecking] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const refresh = useCallback(async (probe = false) => {
    if (document.hidden || (pending.current && !probe)) return
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    const deadline = setTimeout(() => controller.abort(), 6000)
    if (probe) setChecking(true)
    try {
      const result = await request<HostStatus>(
        '/host' + (probe ? '?model=1' : ''),
        undefined,
        'GET',
        controller.signal,
      )
      if (pending.current !== controller) return
      if (
        result.app !== 'opendawn' ||
        typeof result.service !== 'boolean' ||
        typeof result.localOnly !== 'boolean' ||
        typeof result.background !== 'boolean' ||
        !Number.isSafeInteger(result.uptimeSeconds) ||
        result.uptimeSeconds < 0 ||
        !['running', 'waiting', 'stale'].includes(result.scheduler) ||
        !Object.hasOwn(modelNotes, result.model)
      )
        throw Error()
      setStatus((prev) => ({
        ...result,
        model: probe || !prev || prev.uptimeSeconds > result.uptimeSeconds ? result.model : prev.model,
      }))
      setError(false)
    } catch {
      if (pending.current === controller) {
        setStatus(undefined)
        setError(true)
      }
    } finally {
      clearTimeout(deadline)
      if (pending.current === controller) {
        pending.current = null
        setChecking(false)
      }
    }
  }, [])

  useEffect(() => {
    setStatus(undefined)
    setChecking(false)
    const update = () => void refresh()
    update()
    const timer = setInterval(update, 20_000)
    document.addEventListener('visibilitychange', update)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
      pending.current?.abort()
      pending.current = null
    }
  }, [refresh, model.provider, model.model])

  const delayed = status?.scheduler !== 'running'
  return (
    <section className="host-settings" aria-label="Workspace host">
      <div className="row">
        <HardDrives size={19} />
        <strong>Workspace host</strong>
        <span className="spacer" />
        <button type="button" className="btn" disabled={checking} onClick={() => refresh(true)}>
          {checking ? 'Checking…' : 'Check host'}
        </button>
      </div>
      {status ? (
        <>
          <p>
            <strong>{status.service ? 'Linux user service' : 'Current session'}</strong> · Up for{' '}
            {uptime(status.uptimeSeconds)} · {status.localOnly ? 'Local models only' : 'Online models allowed'}
          </p>
          <p className={delayed || !status.background ? 'host-warning' : undefined}>
            {delayed
              ? 'No recent scheduler check. Verify that the worker is running on the host.'
              : !status.background
                ? 'Scheduled work is paused. Turn on Work in the background in Notifications.'
                : status.service
                  ? 'The scheduler is running on Linux. You can disconnect your laptop.'
                  : 'The scheduler is running. It pauses when this computer sleeps or OpenDawn quits.'}
          </p>
          <p role="status">
            {modelNotes[status.model] ||
              (model.provider === 'ollama'
                ? 'Choose Check host to look for your model in Ollama. No prompt is sent.'
                : 'Use Models to test the selected provider. Host checks skip account credentials.')}
          </p>
          {select && !status.background && (
            <button type="button" className="btn" onClick={() => select('Notifications')}>
              Review scheduled work
            </button>
          )}
          {select && status.model !== 'unchecked' && (
            <button type="button" className="btn" onClick={() => select('Models')}>
              Open Models
            </button>
          )}
        </>
      ) : (
        <p role="status">
          {error ? 'Host status unavailable. Check your connection and try again.' : 'Reading host status…'}
        </p>
      )}
      {status && <Setup service={status.service} phonePort={status.phonePort} />}
    </section>
  )
}
