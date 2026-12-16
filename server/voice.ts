import { fork, type ChildProcess } from 'node:child_process'
import { statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const model = 'onnx-community/whisper-base.en'
const modelFiles = [
  'config.json',
  'generation_config.json',
  'preprocessor_config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'onnx/encoder_model_quantized.onnx',
  'onnx/decoder_model_merged_quantized.onnx',
]
const setup = 'Offline speech recognition is unavailable. Run node scripts/voice-setup.mjs to install the model.'
const failure = 'Could not transcribe this recording. Try again, or reinstall the offline speech model.'
const workerFlag = '--opendawn-speech-worker'
const cache = () => resolve(process.env.OPENDAWN_VOICE_DIR || '.local/voice')

/** No imports, downloads or inference until the user submits audio. */
export function voiceReady(): boolean {
  const root = join(cache(), model)
  try {
    return modelFiles.every((file) => {
      const info = statSync(join(root, file))
      return info.isFile() && info.size > 0
    })
  } catch {
    return false
  }
}

// Keep ONNX and the audio preprocessing loop off the HTTP server's event loop.
// A separate process can release native resources fully on idle, timeout or crash.
async function loadRecognizer() {
  const { env, pipeline } = await import('@huggingface/transformers')
  env.allowRemoteModels = false
  env.allowLocalModels = true
  env.useFSCache = false
  env.localModelPath = cache()
  return pipeline('automatic-speech-recognition', model, {
    dtype: 'q8',
    device: 'cpu',
    local_files_only: true,
    session_options: { intraOpNumThreads: 3, interOpNumThreads: 1 },
  })
}

if (process.argv[2] === workerFlag && process.send) {
  let recognizer: Awaited<ReturnType<typeof loadRecognizer>> | undefined
  process.on('disconnect', () => process.exit(0))
  process.on('message', async (pcm: Buffer) => {
    try {
      const samples = new Float32Array(pcm.length / 2)
      let audible = 0
      for (let i = 0; i < samples.length; i++) {
        const sample = pcm.readInt16LE(2 * i)
        if (Math.abs(sample) > 40) audible++
        samples[i] = sample / 32768
      }
      // Whisper can hallucinate filler words on complete silence or a single click.
      if (audible < 160) {
        process.send?.('')
        return
      }
      recognizer ??= await loadRecognizer()
      const result = await recognizer(samples, { chunk_length_s: 30, stride_length_s: 5 })
      process.send?.(result.text.trim())
    } catch {
      process.send?.(null)
    }
  })
}

let worker: ChildProcess | undefined
let idle: NodeJS.Timeout | undefined
let pending = 0
let tail: Promise<void> = Promise.resolve()

function stop(child: ChildProcess) {
  if (worker === child) worker = undefined
  if (child.exitCode === null && !child.killed) child.kill('SIGKILL')
}

function recognize(pcm: Buffer) {
  clearTimeout(idle)
  if (!worker?.connected) {
    worker = fork(new URL(import.meta.url), [workerFlag], {
      execArgv: [],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: { OPENDAWN_VOICE_DIR: cache(), HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' },
    })
  }
  const child = worker
  child.ref()
  child.channel?.ref()
  return new Promise<string>((resolveText, reject) => {
    const timeout = setTimeout(
      () => fail('The recording took too long to process. Please try a shorter one.'),
      120_000,
    )
    let settled = false
    function cleanup() {
      settled = true
      clearTimeout(timeout)
      child.off('message', reply)
      child.off('error', failed)
      child.off('exit', failed)
    }
    function fail(message: string) {
      if (settled) return
      cleanup()
      stop(child)
      reject(new Error(message))
    }
    function failed() {
      fail(failure)
    }
    function reply(text: unknown) {
      if (typeof text !== 'string') return failed()
      cleanup()
      child.unref()
      child.channel?.unref()
      idle = setTimeout(() => stop(child), 60_000).unref()
      resolveText(text)
    }
    child.once('message', reply)
    child.once('error', failed)
    child.once('exit', failed)
    child.send(pcm, (error) => {
      if (error) failed()
    })
  })
}

/** Raw mono signed little-endian PCM at 16 kHz. No audio is written to disk. */
export async function transcribe(pcm: Buffer): Promise<string> {
  if (!Buffer.isBuffer(pcm) || !pcm.length || pcm.length % 2)
    throw new Error('Provide a valid 16-bit PCM recording.')
  if (pcm.length > 180 * 16_000 * 2) throw new Error('Record up to three minutes at a time.')
  if (!voiceReady()) throw new Error(setup)
  if (pending >= 3) throw new Error('Speech recognition is busy. Try again in a moment.')
  pending++
  const next = tail.then(() => recognize(pcm))
  tail = next.then(
    () => {},
    () => {},
  )
  try {
    return await next
  } finally {
    pending--
  }
}
