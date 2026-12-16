import { DictationMark } from '../controls.tsx'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import {
  ArrowUp,
  Check,
  CircleNotch,
  Microphone,
  MicrophoneSlash,
  PhoneDisconnect,
  SpeakerHigh,
  SpeakerSlash,
  Stop,
  Subtitles,
  X,
} from '@phosphor-icons/react'
import type { Message } from '../../shared/app.ts'
import { cx, IconButton, Modal } from '../ui.tsx'
import { useApp } from '../workspace.tsx'
import { speak, useVoices } from './speech.ts'
import { setup, useRecorder } from './useRecorder.ts'
import { recordingIssue, releaseMicrophone } from './audio.ts'
import { Wave, elapsed } from './Wave.tsx'
import { CallClock, inactiveMessage } from './call.ts'
import './voice.css'

export { VoiceMessage } from './VoiceMessage.tsx'

interface DictateProps {
  onText: (text: string) => void
  className?: string
  size?: number
}

export function Dictate({ onText, className, size = 18 }: DictateProps) {
  const { data, notice, route, overlay } = useApp()
  const { stage, start, meter, finish, cancel } = useRecorder(false, onText, notice)
  useEffect(() => {
    if (stage === 'idle') return
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        cancel()
      }
    }
    const visibility = () => {
      if (document.hidden) cancel()
    }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('pagehide', cancel)
    window.addEventListener('opendawn-pause-voice', cancel)
    window.addEventListener('opendawn-end-voice', cancel)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('pagehide', cancel)
      window.removeEventListener('opendawn-pause-voice', cancel)
      window.removeEventListener('opendawn-end-voice', cancel)
    }
  }, [stage, cancel])
  useEffect(() => cancel, [route.channel, route.view, route.id, overlay, cancel])

  if (stage === 'idle')
    return (
      <IconButton
        icon={DictationMark}
        label="Start dictation"
        className={className}
        size={size}
        data-opendawn-mic={data.voiceReady ? 'dictation' : undefined}
        onClick={(event) => {
          if (!event.isTrusted) return
          const issue = data.voiceReady ? recordingIssue() : setup
          if (issue) notice(issue)
          else start()
        }}
      />
    )
  return (
    <span className="dv-dictate" role="group" aria-label="Dictation">
      <IconButton icon={X} size={size} label="Cancel dictation" onClick={cancel} />
      {stage === 'listening' ? (
        <>
          <Microphone className="dv-recording" weight="fill" aria-label="Microphone on" size={14} />
          <Wave meter={meter} small />
          <span className="dv-clock">{elapsed(meter.seconds)}</span>
          <IconButton className="dv-finish" label="Finish dictation" size={size} icon={Check} onClick={finish} />
        </>
      ) : (
        <span role="status" className="dv-processing">
          <CircleNotch size={size} className="spinning" />
          <span>{stage === 'transcribing' ? 'Transcribing…' : 'Connecting…'}</span>
        </span>
      )}
    </span>
  )
}

type Line = { from: 'user' | 'assistant'; text: string }

function Transcript({ lines, pending }: { lines: Line[]; pending?: Message }) {
  const box = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  useEffect(() => {
    if (box.current && following.current) box.current.scrollTop = box.current.scrollHeight
  }, [lines, pending?.text])
  return (
    <div
      className="dv-transcript"
      role="log"
      aria-label="Voice transcript"
      ref={box}
      onScroll={({ currentTarget: el }) => {
        following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
      }}
    >
      {lines.map(({ from, text }, index) => (
        <p key={index} className={'dv-' + from}>
          <span className="sr-only">{from === 'user' ? 'You' : 'OpenDawn'} </span>
          {text}
        </p>
      ))}
      {pending?.text && <p className="dv-assistant">{pending.text}</p>}
    </div>
  )
}

export function VoiceChat() {
  const { data, channel } = useApp()
  // Losing a channel or changing providers invalidates consent for the next turn.
  const { provider, model } = data.settings.model
  return <VoiceSession key={JSON.stringify([channel.id, provider, model, data.voiceReady])} />
}

function VoiceSession() {
  const { data, channel, send, open, mutate } = useApp()
  const [started, setStarted] = useState(false)
  const clock = useRef<CallClock>(undefined)
  const [seconds, setSeconds] = useState(0)
  const [paused, setPaused] = useState(false)
  const [muted, setMuted] = useState(false)
  const [captions, setCaptions] = useState(true)
  const [error, setError] = useState('')
  const [lines, setLines] = useState<Line[]>([])
  const [sending, setSending] = useState(false)
  const [reply, setReply] = useState<Message>()
  const [playing, setPlaying] = useState(false)
  const [review, setReview] = useState(false)
  const [preference, setPreference] = useState(data.settings.voice)
  const { voices, voice } = useVoices(preference)
  const reading = useRef<AbortController | null>(null)
  const session = useRef(0)
  const latest = reply && (data.messages.find((m) => m.id === reply.id && m.channel === channel.id) || reply)
  const waiting = sending || !!reply
  const alert = useCallback((reason: string) => {
    releaseMicrophone()
    setPaused(true)
    setError(reason)
  }, [])
  const publish = async (text: string) => {
    const turn = session.current
    setSending(true)
    setLines((current) => [...current, { from: 'user', text }])
    try {
      const result = await send({ channel: channel.id, text })
      if (session.current !== turn) return
      if (!result) alert('Couldn’t send that message. Your words are in the transcript.')
      else setReply(result)
    } catch {
      if (session.current === turn) alert('Couldn’t send that message. Try again.')
    } finally {
      if (session.current === turn) setSending(false)
    }
  }
  const { stage, meter, start, cancel, finish } = useRecorder(true, publish, alert, {
    active: () => callActive(),
    idle: () => endCall(inactiveMessage),
  })
  const stopSpeaking = useCallback(() => {
    reading.current?.abort()
    reading.current = null
    setPlaying(false)
  }, [])
  const endCall = useCallback(
    (reason: string) => {
      session.current++
      clock.current = undefined
      releaseMicrophone()
      cancel()
      stopSpeaking()
      setStarted(false)
      setReply(undefined)
      setSending(false)
      setReview(false)
      setPaused(false)
      setError(reason)
    },
    [cancel, stopSpeaking],
  )
  const callActive = useCallback((): boolean => {
    if (!clock.current) return false
    const reason = clock.current.ended
    if (reason) {
      endCall(reason)
      return false
    }
    return !document.hidden
  }, [endCall])
  const close = () => {
    endCall('')
    open(null)
  }
  useEffect(
    () => () => {
      session.current++
      clock.current = undefined
      releaseMicrophone()
      reading.current?.abort()
    },
    [],
  )

  useEffect(() => {
    if (!started) return
    // Bound wall time independently from the recorder's sample counter.
    const tick = window.setInterval(() => {
      if (callActive() && clock.current) setSeconds(Math.floor(clock.current.elapsed / 1000))
    }, 1000)
    const pauseForPrivacy = () => {
      releaseMicrophone()
      cancel()
      stopSpeaking()
      setPaused(true)
    }
    const hide = () => {
      if (document.hidden) pauseForPrivacy()
    }
    const terminate = () => endCall('Voice chat ended while this workspace was away.')
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', terminate)
    window.addEventListener('opendawn-pause-voice', pauseForPrivacy)
    window.addEventListener('opendawn-end-voice', terminate)
    return () => {
      window.clearInterval(tick)
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', terminate)
      window.removeEventListener('opendawn-pause-voice', pauseForPrivacy)
      window.removeEventListener('opendawn-end-voice', terminate)
    }
  }, [started, callActive, endCall, cancel, stopSpeaking])

  // A restored window may deliver the next clock tick before passive effects.
  // Commit the speech state with the meter the person sees.
  useLayoutEffect(() => {
    clock.current?.quiet(paused || (stage === 'listening' && !meter.voiced))
  }, [paused, stage, meter.voiced])

  // Bind each turn to the exact output id returned by POST /messages. A
  // scheduled task or another open channel must never be read out instead.
  useEffect(() => {
    if (!latest || latest.status === 'queued' || latest.status === 'writing') return
    setReply(undefined)
    if (latest.status === 'error') return alert(latest.error || 'Couldn’t generate a reply.')
    if (latest.status === 'stopped') return
    if (latest.channel !== channel.id || latest.internal) return alert('Open the conversation to view this reply.')
    const text = latest.text.trim() || 'Check the conversation for the result.'
    setLines((current) => [...current, { from: 'assistant', text }])
    setReview(Boolean(latest.approval))
    if (latest.approval) {
      releaseMicrophone()
      setPaused(true)
    }
    if (paused || muted || !voice || !callActive()) return
    const controller = new AbortController()
    reading.current = controller
    setPlaying(true)
    void speak(text, voice, controller.signal)
      .catch((cause) => {
        if (!controller.signal.aborted) alert(cause.message)
      })
      .finally(() => {
        if (!controller.signal.aborted) stopSpeaking()
      })
  }, [latest, channel.id, paused, muted, voice, alert, stopSpeaking, callActive])

  // Give acoustic echo a moment to decay before reopening the microphone.
  useEffect(() => {
    if (!started || paused || waiting || playing || stage !== 'idle') return
    const timer = window.setTimeout(() => {
      if (!document.hidden) start()
    }, 240)
    return () => window.clearTimeout(timer)
  }, [started, paused, waiting, playing, stage, start])

  const resume = (event: MouseEvent<HTMLButtonElement>) => {
    if (!event.isTrusted || document.hidden) return
    if (!started) {
      clock.current = new CallClock()
      setSeconds(0)
      setLines([])
    } else if (!callActive()) return
    clock.current?.quiet(false)
    setError('')
    setStarted(true)
    setPaused(false)
    if (!waiting && !playing) start()
  }
  const pause = () => {
    releaseMicrophone()
    cancel()
    setPaused(true)
  }
  const togglePlayback = () => {
    setMuted(!muted)
    if (!muted) stopSpeaking()
  }
  const phase = !started
    ? 'Voice chat'
    : playing
      ? 'Speaking'
      : waiting
        ? latest?.activity || 'Thinking…'
        : paused
          ? 'Microphone off'
          : stage === 'transcribing'
            ? 'Transcribing…'
            : stage === 'requesting'
              ? 'Connecting…'
              : 'Listening'
  const connected = stage === 'listening'
  const issue = data.voiceReady ? recordingIssue() : setup
  const { model, provider } = data.settings.model
  const providerName = (
    { claude: 'Claude Code', codex: 'Codex', openai: 'OpenAI compatible', ollama: 'Ollama' } as const
  )[provider]
  const showTranscript = (captions || muted || !voice) && lines.length > 0
  return (
    <Modal className="dv-dialog" title="Voice chat" close={close}>
      <div className="dv-body">
        <div className="dv-stage">
          <div className={cx('dv-face', playing && 'dv-speaking')} aria-hidden="true">
            <img src="/opendawn-face.png" alt="" />
          </div>
          <div className="dv-state" role="status">
            {started ? phase : 'Talk with OpenDawn'}
          </div>
          {started && (
            <div className="dv-call-info">
              <span className={cx('dv-mic', connected && 'dv-recording')}>
                {connected ? <Microphone weight="fill" size={15} /> : <MicrophoneSlash size={15} />}
                {paused ? 'Muted' : connected ? 'Mic on' : 'Mic off'}
              </span>
              <span className="dv-clock" role="timer" aria-label="Call duration">
                {elapsed(seconds)} / 60:00
              </span>
            </div>
          )}
          {connected && (
            <div className="dv-signal">
              <Wave meter={meter} />
              {meter.voiced && <span className="dv-clock">{elapsed(meter.seconds)}</span>}
            </div>
          )}
          {!started && (
            <p className="dv-intro">
              {issue || (
                <>
                  Speak in English. After a pause, OpenDawn sends the transcript to{' '}
                  <strong>{model || providerName}</strong> in {channel.title}. Audio stays on this device. Calls
                  last up to one hour.
                </>
              )}
            </p>
          )}
          {started && connected && !lines.length && !meter.voiced && (
            <p className="dv-intro">Pause when you’ve finished a thought.</p>
          )}
        </div>
        {showTranscript && <Transcript lines={lines} pending={latest} />}
        {error && (
          <p role="alert" className="dv-error">
            {error}
          </p>
        )}
        {review && paused && (
          <button type="button" className="btn dv-review" onClick={close}>
            Review in chat
          </button>
        )}
        <div className="dv-footer">
          {started ? (
            <div className="dv-controls">
              <IconButton
                tip={false}
                icon={paused ? MicrophoneSlash : Microphone}
                label={paused ? 'Unmute microphone' : 'Mute microphone'}
                aria-pressed={paused}
                data-opendawn-mic={paused ? 'call' : undefined}
                className={cx('dv-round', paused && 'dv-quiet')}
                size={21}
                onClick={paused ? resume : pause}
              />
              {playing ? (
                <button className="btn dv-action" type="button" onClick={stopSpeaking}>
                  <Stop weight="fill" size={15} />
                  Interrupt
                </button>
              ) : latest && (latest.status === 'queued' || latest.status === 'writing') ? (
                <button
                  className="btn dv-action"
                  type="button"
                  onClick={() => void mutate('/messages/' + latest.id + '/stop')}
                >
                  <Stop weight="fill" size={15} />
                  Stop reply
                </button>
              ) : paused ? (
                <button className="btn dv-action" type="button" data-opendawn-mic="call" onClick={resume}>
                  Resume
                </button>
              ) : stage === 'transcribing' || stage === 'requesting' ? (
                <button className="btn dv-action" type="button" onClick={pause}>
                  Cancel
                </button>
              ) : (
                <button
                  className="btn dv-action"
                  type="button"
                  onClick={finish}
                  disabled={!connected || !meter.voiced}
                >
                  <ArrowUp size={16} />
                  Send now
                </button>
              )}
              <IconButton
                tip={false}
                icon={PhoneDisconnect}
                label="End voice chat"
                className="dv-round dv-hangup"
                weight="fill"
                size={22}
                onClick={close}
              />
            </div>
          ) : (
            !issue && (
              <button
                className="btn primary dv-start"
                type="button"
                data-autofocus
                data-opendawn-mic="call"
                onClick={resume}
              >
                <Microphone size={18} />
                Start voice chat
              </button>
            )
          )}
          {!issue && (
            <div className="dv-options">
              {voice ? (
                <>
                  <IconButton
                    icon={muted ? SpeakerSlash : SpeakerHigh}
                    label={muted ? 'Enable spoken replies' : 'Mute spoken replies'}
                    aria-pressed={muted}
                    onClick={togglePlayback}
                  />
                  <select
                    aria-label="Local voice"
                    value={voice.voiceURI}
                    disabled={muted}
                    onChange={(event) => {
                      const next = event.target.value
                      setPreference(next)
                      void mutate('/settings', { voice: next }, 'PATCH')
                    }}
                  >
                    {voices.map((v, index) => (
                      <option key={index} value={v.voiceURI}>
                        {v.name} · {v.lang}
                      </option>
                    ))}
                  </select>
                  <IconButton
                    icon={Subtitles}
                    label={captions ? 'Hide transcript' : 'Show transcript'}
                    aria-pressed={captions}
                    disabled={muted}
                    onClick={() => setCaptions(!captions)}
                  />
                </>
              ) : (
                <span>No local voice found. Replies appear as text.</span>
              )}
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}
