import { nativeNotice } from '../notifications.ts'

// The worklet emits twenty milliseconds per block. Keep a little leading
// audio so the onset detector doesn't clip the first syllable of a turn.
const blockSize = 320
const blocksPerSecond = 50
const preRoll = 15
const maxBlocks = 180 * blocksPerSecond

export interface Meter {
  level: number
  seconds: number
  voiced: boolean
}

export class Utterance {
  private blocks: Int16Array[] = []
  private floor = 0.003
  private speech = 0
  private onset = 0
  private quiet = 0
  private count = 0
  private active = false
  private automatic: boolean

  constructor(automatic: boolean) {
    this.automatic = automatic
  }

  append(block: Int16Array) {
    if (block.length !== blockSize) throw new Error('Invalid microphone data.')
    let sum = 0
    for (const sample of block) sum += sample * sample
    const rms = Math.sqrt(sum / blockSize) / 32768
    const threshold = Math.max(0.008, this.floor * 3)
    this.blocks.push(block)
    this.count++
    if (!this.active) {
      if (rms >= threshold) this.onset++
      else {
        this.onset = Math.max(0, this.onset - 1)
        this.floor = this.floor * 0.95 + rms * 0.05
      }
      this.active = this.onset >= 3
      if (this.automatic && !this.active && this.blocks.length > preRoll)
        this.blocks.splice(0, this.blocks.length - preRoll)
    }
    if (this.active) {
      if (rms > threshold * 0.6) {
        this.speech++
        this.quiet = 0
      } else if (++this.quiet > 15 && this.speech < 4) {
        // Ignore isolated taps and clicks.
        this.active = false
        this.speech = this.onset = this.quiet = 0
      }
    }
    return {
      meter: {
        level: Math.min(1, Math.sqrt(rms * 5.5)),
        seconds: Math.floor(this.blocks.length / blocksPerSecond),
        voiced: this.speech >= 4,
      },
      complete: this.blocks.length >= maxBlocks || (this.automatic && this.quiet >= 62),
      idle: this.automatic && !this.active && this.count >= 90 * blocksPerSecond,
    }
  }

  pcm(): ArrayBuffer | undefined {
    if (this.speech < 4) return
    const buffer = new ArrayBuffer(Math.min(maxBlocks, this.blocks.length) * blockSize * 2)
    const output = new DataView(buffer)
    let offset = 0
    for (const block of this.blocks.slice(0, maxBlocks)) {
      for (const sample of block) {
        output.setInt16(offset, sample, true)
        offset += 2
      }
    }
    return buffer
  }
}

let owner: AbortSignal | undefined

export function releaseMicrophone() {
  document.dispatchEvent(new Event('opendawn-release-microphone'))
}

const sentRecording = '.message-recording audio'

export function pauseSentRecordings() {
  for (const audio of document.querySelectorAll<HTMLAudioElement>(sentRecording)) audio.pause()
}

function unavailable() {
  return nativeNotice()
    ? 'This Mac window can’t record audio. Choose File → Open in Browser to use the microphone there.'
    : 'Open OpenDawn on localhost in a browser that supports microphone recording.'
}

export function recordingIssue() {
  if (
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof window.AudioContext === 'function' &&
    typeof window.AudioWorkletNode === 'function'
  )
    return
  return unavailable()
}

export async function capture(
  signal: AbortSignal,
  receive: (block: Int16Array) => void,
  fail: (message: string) => void,
  handsFree: boolean,
) {
  const issue = recordingIssue()
  if (issue) throw new Error(issue)
  if (document.hidden || window.top !== window) throw new Error('Open OpenDawn in the foreground to start recording.')
  if (owner && !owner.aborted) throw new Error('Finish the other recording first.')
  // Keep earlier messages out of the next transcript, including a clip the
  // user starts while the inline dictation controls are still listening.
  pauseSentRecordings()
  document.addEventListener(
    'play',
    (event) => {
      if (event.target instanceof HTMLAudioElement && event.target.matches(sentRecording)) event.target.pause()
    },
    { capture: true, signal },
  )
  const context = new AudioContext()
  if (!context.audioWorklet?.addModule) {
    void context.close().catch(() => {})
    throw new Error(unavailable())
  }
  owner = signal
  let microphone: MediaStream | undefined
  let node: AudioWorkletNode | undefined
  const stopTracks = () => microphone?.getTracks().forEach((track) => track.stop())
  signal.addEventListener(
    'abort',
    () => {
      if (owner === signal) {
        delete document.documentElement.dataset.opendawnMicRequest
        owner = undefined
        if (!handsFree) releaseMicrophone()
      }
      stopTracks()
      node?.port.close()
      node?.disconnect()
      void context.close().catch(() => {})
    },
    { once: true },
  )

  // Correlate an active request with the native window's isolated click check.
  // This marker alone never supplies permission.
  document.documentElement.dataset.opendawnMicRequest = handsFree ? 'call' : 'dictation'
  const permission = navigator.mediaDevices
    .getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    })
    .then((stream) => {
      microphone = stream
      // A browser can resolve a pending permission prompt after its dialog closes.
      if (signal.aborted || document.hidden) {
        stopTracks()
        if (!signal.aborted) throw new Error('Open OpenDawn in the foreground to start recording.')
      }
      return stream
    })
  const [stream] = await Promise.all([
    permission,
    context.resume(),
    context.audioWorklet.addModule('/opendawn-recorder.js'),
  ])
  if (signal.aborted) return
  if (!stream.getAudioTracks().some((track) => track.readyState === 'live') || stream.getVideoTracks().length)
    throw new Error('A microphone-only stream was unavailable. Check your input device and try again.')
  const disconnected = () => {
    if (!signal.aborted) fail('Microphone disconnected. Check your input device and try again.')
  }
  stream.getAudioTracks().forEach((track) => track.addEventListener('ended', disconnected, { signal }))
  node = new AudioWorkletNode(context, 'opendawn-recorder', {
    channelCount: 1,
    channelCountMode: 'explicit',
    outputChannelCount: [1],
  })
  node.onprocessorerror = disconnected
  node.port.onmessage = ({ data }: MessageEvent<Int16Array>) => {
    if (!signal.aborted) receive(data)
  }
  context.createMediaStreamSource(stream).connect(node).connect(context.destination)
}

export function micError(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError')
      return nativeNotice()
        ? 'Allow microphone access for OpenDawn in System Settings → Privacy & Security → Microphone, then try again. You can also choose File → Open in Browser.'
        : 'Allow microphone access in your browser and system settings, then try again.'
    if (error.name === 'NotFoundError') return 'No microphone found. Connect an input device and try again.'
    if (nativeNotice()) return 'Check the microphone in System Settings or choose File → Open in Browser.'
    return 'Couldn’t start the microphone. Check your input device and try again.'
  }
  return error instanceof Error ? error.message : 'Couldn’t record audio. Try again.'
}
