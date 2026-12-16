// Leave the output silent. Only signed, mono PCM leaves the audio thread.
// A rational phase accumulator keeps 44.1 kHz and 48 kHz sources in sync
// across render quanta, averaging each 16 kHz sample's source interval.
class OpenDawnRecorder extends AudioWorkletProcessor {
  constructor() {
    super()
    this.block = new Int16Array(320)
    this.index = 0
    this.total = 0
    this.remaining = sampleRate
  }

  process(inputs) {
    const channel = inputs[0]?.[0]
    if (!channel) return true
    for (let i = 0; i < channel.length; i++) {
      let ticks = 16000
      while (ticks > 0) {
        const count = Math.min(ticks, this.remaining)
        this.total += channel[i] * count
        ticks -= count
        this.remaining -= count
        if (this.remaining) continue
        const value = Math.round((this.total / sampleRate) * 32768)
        this.block[this.index++] = Math.min(32767, Math.max(-32768, value))
        this.total = 0
        this.remaining = sampleRate
        if (this.index === this.block.length) {
          this.port.postMessage(this.block, [this.block.buffer])
          this.block = new Int16Array(320)
          this.index = 0
        }
      }
    }
    return true
  }
}
registerProcessor('opendawn-recorder', OpenDawnRecorder)
