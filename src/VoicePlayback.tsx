import { useEffect, useRef, useState } from 'react'
import { Play, Pause } from '@phosphor-icons/react'
import type { Message } from '../shared/app.ts'
import { IconButton } from './ui.tsx'

const clock = (seconds: number) =>
  Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')

export function VoicePlayback({ id, voice }: { id: string; voice: NonNullable<Message['voice']> }) {
  const player = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [failed, setFailed] = useState(false)
  const [speed, setSpeed] = useState(1)
  const duration = voice.durationMs / 1000
  const end = clock(Math.ceil(duration))

  useEffect(() => {
    const element = player.current!
    const stop = () => element.pause()
    const hidden = () => {
      if (document.hidden) stop()
    }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', stop)
    window.addEventListener('opendawn-pause-voice', stop)
    window.addEventListener('opendawn-end-voice', stop)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', stop)
      window.removeEventListener('opendawn-pause-voice', stop)
      window.removeEventListener('opendawn-end-voice', stop)
    }
  }, [])

  function toggle() {
    const element = player.current!
    if (!element.paused) {
      element.pause()
      return
    }
    for (const other of document.querySelectorAll<HTMLAudioElement>('.message-recording audio')) {
      if (other !== element) other.pause()
    }
    setFailed(false)
    if (element.error || element.ended || element.currentTime >= duration) {
      // Reset pending seek/end events before replay, including in WebKit.
      element.load()
      setElapsed(0)
    }
    element.playbackRate = speed
    void element.play().catch((err) => {
      if (err?.name !== 'AbortError') setFailed(true)
    })
  }
  return (
    <div className="message-recording" role="group" aria-label="Sent voice message">
      <audio
        ref={player}
        preload="none"
        src={'/api/messages/' + id + '/voice'}
        onTimeUpdate={(e) => setElapsed(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={(e) => setPlaying(!e.currentTarget.paused)}
        // WebKit also fires ended when a paused listener seeks to the end.
        // Keep that position visible until the next play.
        onEnded={(e) => {
          if (!e.currentTarget.ended) return
          setElapsed(duration)
          setPlaying(false)
        }}
        onError={() => {
          setPlaying(false)
          setFailed(true)
        }}
      />
      <IconButton
        className="play-voice"
        icon={playing ? Pause : Play}
        weight="fill"
        size={15}
        label={playing ? 'Pause voice message' : failed ? 'Retry voice playback' : 'Play voice message'}
        onClick={toggle}
      />
      {failed ? (
        <span role="status">Couldn’t play recording.</span>
      ) : (
        <>
          <div className="recording-seek">
            <div className="recording-bars" aria-hidden>
              {voice.peaks.map((height, i) => (
                <span
                  key={i}
                  style={{ height: Math.max(3, height * 0.25) }}
                  className={i < (elapsed * voice.peaks.length) / duration ? 'played' : ''}
                />
              ))}
            </div>
            <input
              type="range"
              aria-label="Seek in voice message"
              aria-valuetext={clock(elapsed) + ' of ' + end}
              value={elapsed}
              min={0}
              max={duration}
              step="0.05"
              onChange={(e) => {
                const time = e.currentTarget.valueAsNumber
                const element = player.current!
                if (element.networkState === HTMLMediaElement.NETWORK_EMPTY) element.load()
                element.currentTime = time
                setElapsed(time)
              }}
            />
          </div>
          <span className="recording-time">{elapsed ? clock(elapsed) : end}</span>
          <button
            type="button"
            className="recording-speed"
            aria-label={'Playback speed, ' + speed + ' times'}
            onClick={() => {
              const next = speed === 2 ? 1 : speed + 0.5
              player.current!.playbackRate = next
              setSpeed(next)
            }}
          >
            {speed}×
          </button>
        </>
      )}
    </div>
  )
}
