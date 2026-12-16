import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from 'react'
import { ArrowUp, CircleNotch, Microphone, Pause, Play, Stop, Trash } from '@phosphor-icons/react'
import { Modal } from '../ui.tsx'
import { request, useApp } from '../workspace.tsx'
import { pauseSentRecordings } from './audio.ts'
import { setup, useRecorder } from './useRecorder.ts'
import { Wave, elapsed } from './Wave.tsx'
import { headerBytes, voiceFile } from './wav.ts'
import './message.css'

type Take = ReturnType<typeof voiceFile> & { url: string }
type Props = {
  onClose: () => void
  onSend: (audio: File, text: string, durationMs: number) => Promise<boolean>
  providerLabel?: string
  goalReply?: boolean
  disabled?: boolean
}
const transcriptLimit = 20_000

function Preview({
  take,
  player,
  disabled,
}: {
  take: Take
  player: RefObject<HTMLAudioElement | null>
  disabled: boolean
}) {
  const [playing, setPlaying] = useState(false)
  const [position, setPosition] = useState(0)
  const [failed, setFailed] = useState(false)
  useLayoutEffect(() => {
    // The parent can replace this dialog directly. Pause before React detaches the audio ref.
    const audio = player.current
    return () => audio?.pause()
  }, [player])
  const time = elapsed(Math.floor(position / 1000)) + ' / ' + elapsed(Math.ceil(take.durationMs / 1000))
  function seek(ms: number) {
    if (!player.current) return
    const next = Math.max(0, Math.min(take.durationMs, ms))
    player.current.currentTime = next / 1000
    setPosition(next)
  }
  return (
    <>
      <audio
        ref={player}
        src={take.url}
        data-testid="voice-message-audio"
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(event) => setPosition(Math.round(event.currentTarget.currentTime * 1000))}
        onEnded={() => {
          setPlaying(false)
          setPosition(take.durationMs)
        }}
        onError={() => {
          if (player.current?.getAttribute('src')) setFailed(true)
        }}
      />
      <div className="vm-player">
        <button
          type="button"
          className="vm-play"
          autoFocus
          aria-label={playing ? 'Pause recording' : 'Play recording'}
          disabled={disabled}
          onClick={(event) => {
            const audio = player.current
            if (!event.isTrusted || !audio || document.hidden) return
            if (!audio.paused) return audio.pause()
            if (audio.ended) seek(0)
            setFailed(false)
            void audio.play().catch(() => {
              if (player.current === audio && audio.getAttribute('src')) setFailed(true)
            })
          }}
        >
          {playing ? <Pause weight="fill" size={17} /> : <Play weight="fill" size={17} />}
        </button>
        <div className="vm-seek" data-testid="voice-message-waveform">
          {take.peaks.map((peak, index) => (
            <i
              key={index}
              aria-hidden
              className={index * take.durationMs < position * take.peaks.length ? 'played' : ''}
              style={{ height: 3 + 32 * peak }}
            />
          ))}
          <input
            type="range"
            aria-label="Playback position"
            aria-valuetext={time}
            min={0}
            max={take.durationMs}
            step={20}
            value={position}
            disabled={disabled}
            onChange={(event) => seek(event.currentTarget.valueAsNumber)}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
              event.preventDefault()
              seek(position + (event.key === 'ArrowRight' ? 5000 : -5000))
            }}
          />
        </div>
        <span className="dv-clock">{time}</span>
      </div>
      {failed && (
        <p className="vm-error" role="alert">
          Couldn’t play the recording. Try again or record a new message.
        </p>
      )}
    </>
  )
}

export function VoiceMessage({ onClose, onSend, providerLabel, goalReply, disabled = false }: Props) {
  const { data } = useApp()
  const [take, setTake] = useState<Take>()
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [transcribing, setTranscribing] = useState(false)
  const [sending, setSending] = useState(false)
  const draft = useRef<Take | undefined>(undefined)
  const player = useRef<HTMLAudioElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const recordButton = useRef<HTMLButtonElement>(null)
  const pending = useRef<AbortController | undefined>(undefined)
  const closed = useRef(false)
  const submitting = useRef(false)
  const dismiss = useRef(onClose)
  dismiss.current = onClose
  const { stage, meter, start, finish, cancel } = useRecorder(false, { onRecording: recorded }, setError)
  const listening = stage === 'listening'
  const requesting = stage === 'requesting'
  const canSend =
    !!take && !disabled && !sending && !transcribing && !!text.trim() && text.length <= transcriptLimit

  const release = useCallback(() => {
    pending.current?.abort()
    pending.current = undefined
    const audio = player.current
    if (audio) {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
    }
    if (draft.current) URL.revokeObjectURL(draft.current.url)
    draft.current = undefined
  }, [])
  const clear = useCallback(() => {
    cancel()
    release()
    setTake(undefined)
    setText('')
    setError('')
    setTranscribing(false)
  }, [cancel, release])
  const close = useCallback(() => {
    if (closed.current) return
    closed.current = true
    clear()
    dismiss.current()
  }, [clear])
  useEffect(() => {
    closed.current = false
    pauseSentRecordings()
    const visibility = () => {
      if (document.hidden) close()
    }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', close)
    window.addEventListener('opendawn-pause-voice', close)
    window.addEventListener('opendawn-end-voice', close)
    visibility()
    return () => {
      closed.current = true
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', close)
      window.removeEventListener('opendawn-pause-voice', close)
      window.removeEventListener('opendawn-end-voice', close)
      release()
    }
  }, [close, release])

  function record(event: MouseEvent<HTMLButtonElement>) {
    if (!event.isTrusted || document.hidden || closed.current || submitting.current) return
    if (listening) return finish()
    if (disabled || requesting) return
    clear()
    start()
  }
  function recorded(pcm: ArrayBuffer) {
    if (document.hidden || closed.current) return
    try {
      const clip = voiceFile(pcm)
      const next = { ...clip, url: URL.createObjectURL(clip.file) }
      draft.current = next
      setTake(next)
      if (data.voiceReady && !disabled) void transcribe(next, pcm)
    } catch {
      setError('Couldn’t prepare this recording for playback. Try recording again.')
    }
  }
  async function transcribe(clip: Take, pcm?: ArrayBuffer) {
    if (draft.current !== clip || pending.current || submitting.current || document.hidden) return
    const controller = new AbortController()
    pending.current = controller
    setTranscribing(true)
    setError('')
    try {
      const input = pcm || (await clip.file.slice(headerBytes).arrayBuffer())
      controller.signal.throwIfAborted()
      const result = await request<{ text: string }>('/transcribe', input, 'POST', controller.signal)
      if (controller.signal.aborted || document.hidden) return
      if (result.text.trim()) setText(result.text.trim())
      else setError('No words detected. Type the transcript or try again.')
    } catch {
      if (!controller.signal.aborted) setError('Local transcription failed. Try again or type the transcript.')
    } finally {
      if (pending.current === controller) {
        pending.current = undefined
        setTranscribing(false)
      }
    }
  }
  async function send(event: MouseEvent<HTMLButtonElement>) {
    if (!event.isTrusted || !canSend || !take || draft.current !== take || submitting.current || document.hidden)
      return
    submitting.current = true
    player.current?.pause()
    setSending(true)
    setError('')
    let sent = false
    try {
      sent = await onSend(take.file, text.trim(), take.durationMs)
    } catch {
      /* Keep the draft for retry. */
    }
    submitting.current = false
    if (draft.current !== take || closed.current) return
    if (sent) close()
    else {
      setSending(false)
      setError('Couldn’t send the voice message. Your recording is ready to retry.')
    }
  }

  const recordAction = (
    <button
      key="record"
      type="button"
      ref={recordButton}
      data-autofocus={!disabled || undefined}
      data-opendawn-mic={!listening && !requesting ? 'dictation' : undefined}
      className={take ? 'btn' : 'btn primary'}
      disabled={sending || (!listening && disabled)}
      aria-disabled={requesting || undefined}
      onClick={record}
    >
      {requesting ? (
        <CircleNotch size={16} className="spinning" />
      ) : listening ? (
        <Stop size={15} weight="fill" />
      ) : (
        <Microphone size={16} />
      )}
      {requesting ? 'Connecting…' : listening ? 'Stop recording' : take ? 'Record again' : 'Record'}
    </button>
  )
  return (
    <Modal
      title="Voice message"
      className="vm-dialog"
      close={close}
      footer={
        take ? (
          <>
            {recordAction}
            <button
              key="send"
              className="btn primary"
              type="button"
              aria-label="Send voice message"
              disabled={!canSend}
              onClick={send}
            >
              {sending ? <CircleNotch className="spinning" size={16} /> : <ArrowUp size={16} weight="bold" />}
              {sending ? 'Sending…' : 'Send'}
            </button>
          </>
        ) : (
          <>
            <button className="btn" type="button" onClick={close}>
              Cancel
            </button>
            {recordAction}
          </>
        )
      }
    >
      <div className="vm-body">
        {take ? (
          <>
            <Preview take={take} player={player} disabled={sending} />
            <div className="vm-line">
              <label htmlFor="voice-transcript">Transcript</label>
              <button
                type="button"
                className="text-btn"
                aria-label="Clear recording"
                disabled={sending}
                onClick={() => {
                  clear()
                  requestAnimationFrame(() => recordButton.current?.focus())
                }}
              >
                <Trash size={15} />
                Clear
              </button>
            </div>
            <textarea
              ref={field}
              className="input"
              id="voice-transcript"
              rows={4}
              value={text}
              readOnly={transcribing || sending}
              placeholder={transcribing ? 'Transcribing on this device…' : 'Type or edit the transcript'}
              maxLength={transcriptLimit}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setText(event.target.value)
                setError('')
              }}
            />
            <div className="vm-line vm-note" role="status">
              {transcribing ? (
                <>
                  <span>
                    <CircleNotch className="spinning" size={15} /> Transcribing…
                  </span>
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => {
                      pending.current?.abort()
                      pending.current = undefined
                      setTranscribing(false)
                      requestAnimationFrame(() => field.current?.focus())
                    }}
                  >
                    Type instead
                  </button>
                </>
              ) : text.length > transcriptLimit ? (
                'Shorten the transcript to 20,000 characters.'
              ) : text.trim() ? (
                'Review the transcript before sending.'
              ) : (
                <>
                  <span>A transcript is required.</span>
                  {data.voiceReady && (
                    <button
                      type="button"
                      className="text-btn"
                      disabled={disabled || sending}
                      onClick={() => void transcribe(take)}
                    >
                      Retry transcription
                    </button>
                  )}
                </>
              )}
            </div>
          </>
        ) : (
          <div className="vm-live">
            <div role="status" className={listening ? 'vm-on' : ''}>
              {listening
                ? 'Microphone on'
                : requesting
                  ? 'Waiting for microphone access'
                  : 'Record up to 3 minutes'}
            </div>
            <Wave meter={meter} />
            <span className="dv-clock">{elapsed(meter.seconds)} / 3:00</span>
          </div>
        )}
        {error && (
          <p className="vm-error" role="alert">
            {error}
          </p>
        )}
        {disabled && !sending && (
          <p className="vm-note" role="status">
            Sending is unavailable right now. You can try again when OpenDawn is ready.
          </p>
        )}
        {!data.voiceReady && (
          <details className="vm-note">
            <summary>Type your own transcript or set up dictation</summary>
            {setup}
          </details>
        )}
        <p className="vm-note vm-privacy">
          Audio stays on this device.{' '}
          {providerLabel
            ? 'Sending shares your transcript' +
              (goalReply ? ' and the results of this goal' : '') +
              ' with ' +
              providerLabel +
              '.'
            : 'Only the transcript goes to the local model.'}{' '}
          Closing or hiding OpenDawn discards unsent audio.
        </p>
      </div>
    </Modal>
  )
}
