const sampleRate = 16_000
const byteRate = sampleRate * 2
export const headerBytes = 44

/** The local recorder already supplies mono signed 16-bit little-endian PCM. */
export function voiceFile(pcm: ArrayBuffer) {
  if (pcm.byteLength < 32 || pcm.byteLength % 2 || pcm.byteLength > byteRate * 180)
    throw new Error('Record up to three minutes of audio.')
  const header = new ArrayBuffer(headerBytes)
  const data = new DataView(header)
  const mark = (offset: number, label: string) => {
    for (let i = 0; i < label.length; i++) data.setUint8(offset + i, label.charCodeAt(i))
  }
  mark(0, 'RIFF')
  data.setUint32(4, 36 + pcm.byteLength, true)
  mark(8, 'WAVEfmt ')
  data.setUint32(16, 16, true)
  data.setUint16(20, 1, true)
  data.setUint16(22, 1, true)
  data.setUint32(24, sampleRate, true)
  data.setUint32(28, byteRate, true)
  data.setUint16(32, 2, true)
  data.setUint16(34, 16, true)
  mark(36, 'data')
  data.setUint32(40, pcm.byteLength, true)

  const samples = new DataView(pcm)
  const count = pcm.byteLength / 2
  // Match the 44 amplitude bars in a sent voice message.
  const peaks = new Array<number>(44).fill(0)
  for (let j = 0; j < count; j++) {
    const index = Math.floor((j * peaks.length) / count)
    peaks[index] = Math.max(peaks[index], Math.abs(samples.getInt16(j * 2, true)))
  }
  const scale = Math.max(500, ...peaks)
  return {
    file: new File([header, pcm], 'voice-message.wav', { type: 'audio/wav' }),
    durationMs: Math.round((pcm.byteLength * 1000) / byteRate),
    peaks: peaks.map((value) => Math.sqrt(value / scale)),
  }
}
