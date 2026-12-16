const hour = 60 * 60_000
const inactivity = 90_000
export const inactiveMessage = 'Voice chat ended after 90 seconds of inactivity.'
export const timeLimitMessage = 'Voice chat ended at the one-hour limit.'

/** Include time spent asleep as well as time with a muted microphone. A clock
 * adjustment cannot buy additional recording time during a running session. */
export class CallClock {
  #created = Date.now()
  #origin = performance.now()
  #elapsed = 0
  #quiet?: number

  get elapsed(): number {
    this.#elapsed = Math.max(this.#elapsed, Date.now() - this.#created, performance.now() - this.#origin)
    return this.#elapsed
  }

  quiet(value: boolean) {
    if (!value) this.#quiet = undefined
    else this.#quiet ??= this.elapsed
  }

  get ended(): string | undefined {
    const age = this.elapsed
    if (age >= hour) return timeLimitMessage
    if (this.#quiet !== undefined && age - this.#quiet >= inactivity) return inactiveMessage
  }
}
