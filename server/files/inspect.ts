import { parentPort, workerData } from 'node:worker_threads'
import { AppError } from '../store.ts'
import { MAX_TEXT, textWarning } from './limits.ts'
import { officeText } from './office.ts'
import { inspectPdf } from './pdf.ts'

try {
  const bytes = Buffer.from(workerData.bytes)
  if (workerData.sheet !== undefined) {
    const { convert } = await import('./convert.ts')
    const content = await convert(workerData.kind, bytes, workerData.sheet)
    parentPort!.postMessage({ content })
  } else if (workerData.kind === 'pdf') {
    const content = await inspectPdf(bytes, true)
    parentPort!.postMessage({ content })
  } else {
    const text = officeText(bytes, workerData.kind)
    parentPort!.postMessage({ content: { text, warning: text.length > MAX_TEXT ? textWarning : undefined } })
  }
} catch (error) {
  parentPort!.postMessage({
    error:
      error instanceof AppError
        ? error.message
        : 'Couldn’t read this document. Choose a complete, unencrypted file.',
  })
}
