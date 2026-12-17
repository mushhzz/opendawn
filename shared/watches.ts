/** Only this projection is exposed to Tasks. Fingerprints, provider identities,
 * thread membership and sender matching stay inside the worker. */
export type WatchCondition = 'reply' | 'silence' | 'change'
export type WatchOutput = 'notify' | 'draft' | 'summary'
export type WatchControl = 'pause' | 'resume' | 'cancel'
export type WatchStatus = 'watching' | 'paused' | 'completed' | 'cancelled'

export const watchDiagnostics = {
  baseline: 'Waiting for something new.',
  unchanged: 'No matching change at the last check.',
  observed: 'A possible match is waiting for verification.',
  unavailable: 'I couldn’t verify the source. I’ll try again.',
  incomplete: 'Only part of the source was available. I’ll check again before drawing a conclusion.',
  access: 'Check the original connection and its background permissions.',
  answered: 'A reply arrived before the deadline. No reminder was needed.',
  reply: 'A new reply arrived.',
  change: 'The pull request changed.',
  deadline: 'No matching reply was visible by the deadline.',
  late: 'A reply arrived after the deadline.',
  paused: 'Checks are paused. Resuming will include changes since the original request.',
  cancelled: 'No further checks.',
  background: 'Background work is off in Settings.',
  local: 'Choose a local model to resume checks.',
  quiet: 'Waiting for quiet hours to end.',
  busy: 'Waiting for a break in chat.',
} as const

export interface WatchView {
  id: string
  revision: number
  channel: string
  origin: string
  /** Opens the latest result in the original conversation. */
  result?: string
  /** Signed source reference, omitted when the original grant is unavailable. */
  sourceId?: string
  title: string
  status: WatchStatus
  condition: WatchCondition
  output: WatchOutput
  createdAt: number
  deadline?: number
  checkedAt?: number
  nextCheck?: number
  diagnostic: keyof typeof watchDiagnostics
  deferred?: 'background' | 'local' | 'quiet' | 'busy'
}

export const watchStatus = {
  watching: 'Watching',
  paused: 'Paused',
  completed: 'Completed',
  cancelled: 'Cancelled',
} as const

export function watchTime(at: number, zone: string) {
  return new Date(at).toLocaleString('en-AU', {
    timeZone: zone,
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}
