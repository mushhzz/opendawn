import { pipeline, env } from '@huggingface/transformers'
import { resolve } from 'node:path'

env.cacheDir = resolve(process.env.OPENDAWN_VOICE_DIR || '.local/voice')
const model = 'onnx-community/whisper-base.en'
const speech = await pipeline('automatic-speech-recognition', model, {
  dtype: 'q8',
  progress_callback: (p) => {
    if (p.status === 'done') console.log('Cached', p.file)
  },
  session_options: { intraOpNumThreads: 3, interOpNumThreads: 1 },
})
await speech.dispose()
console.log('Offline speech recognition is ready.')
