import { useCallback, useEffect, useRef, useState } from 'react'
import { request } from '../workspace.tsx'
import { capture, micError, Utterance, type Meter } from './audio.ts'

export const setup = 'Run node scripts/voice-setup.mjs to install offline English dictation, then reload OpenDawn.'
const empty: Meter = { level: 0, seconds: 0, voiced: false }

type Stage = 'idle' | 'requesting' | 'listening' | 'transcribing'
type Operation = { cancel: () => void; finish: () => void }
type CallLimits = { active: () => boolean; idle: () => void }
type Delivery = ((text: string) => void) | { onRecording: (pcm: ArrayBuffer) => void }

export function useRecorder(
  handsFree: boolean,
  delivery: Delivery,
  onError: (message: string) => void,
  limits?: CallLimits,
) {
  const [stage, setStage] = useState<Stage>('idle')
  const [meter, setMeter] = useState(empty)
  const operation = useRef<Operation | null>(null)
  const callbacks = useRef({ delivery, onError, limits })
  callbacks.current = { delivery, onError, limits }
  const cancel = useCallback(() => {
    operation.current?.cancel()
    operation.current = null
    setStage('idle')
    setMeter(empty)
  }, [])
  useEffect(() => () => operation.current?.cancel(), [])

  const start = useCallback(() => {
    if (operation.current || callbacks.current.limits?.active() === false) return
    const audio = new AbortController()
    const pending = new AbortController()
    const active = () => !pending.signal.aborted && callbacks.current.limits?.active() !== false
    const clip = new Utterance(handsFree)
    const fail = (message: string) => {
      if (pending.signal.aborted) return
      cancel()
      callbacks.current.onError(message)
    }
    const finish = async () => {
      if (audio.signal.aborted || !active()) return
      // Release the actual device before processing, playback or a model call.
      audio.abort()
      const pcm = clip.pcm()
      if (!pcm) return fail('No speech detected. Try again closer to the microphone.')
      // Voice messages need the original samples for playback and a chance
      // to retry transcription without asking for the microphone again.
      const target = callbacks.current.delivery
      if (typeof target !== 'function') {
        cancel()
        target.onRecording(pcm)
        return
      }
      setStage('transcribing')
      try {
        const result = await request<{ text: string }>('/transcribe', pcm, 'POST', pending.signal)
        if (!active()) return
        const text = result.text.trim()
        if (!text) return fail('No speech detected. Try again closer to the microphone.')
        cancel()
        const current = callbacks.current.delivery
        if (typeof current === 'function') current(text)
      } catch (error) {
        fail(micError(error))
      }
    }
    operation.current = {
      finish,
      cancel: () => {
        audio.abort()
        pending.abort()
      },
    }
    setStage('requesting')
    let frames = 0
    let lastFrame = Date.now()
    const monitor = window.setInterval(() => {
      if (active() && Date.now() - lastFrame > (frames ? 15_000 : 45_000))
        fail('No microphone signal. Check permissions and try again.')
    }, 1000)
    audio.signal.addEventListener('abort', () => window.clearInterval(monitor), { once: true })
    void capture(
      audio.signal,
      (block) => {
        if (!active()) return
        lastFrame = Date.now()
        const { meter, idle, complete } = clip.append(block)
        if (++frames % 3 === 1) setMeter(meter)
        if (idle && callbacks.current.limits) callbacks.current.limits.idle()
        else if (complete) void finish()
      },
      fail,
      handsFree,
    )
      .then(() => {
        if (!audio.signal.aborted && active()) setStage('listening')
      })
      .catch((error) => fail(micError(error)))
  }, [cancel, handsFree])

  return { stage, meter, start, cancel, finish: () => operation.current?.finish() }
}
