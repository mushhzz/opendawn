import { Worker } from 'node:worker_threads'
import type { Connector, SourceItem } from '../../shared/connectors.ts'
import { ConnectorError } from './common.ts'
import type { Search } from './time.ts'

export interface CalendarRequest {
  type: 'calendar'
  text: string
  path: string
  connector: Connector
  search: Omit<Search, 'signal'>
  detail?: string
}

export interface CalendarResponse {
  items: SourceItem[]
  truncated: boolean
  invalid: boolean
}

export interface DocumentRequest {
  type: 'pdf' | 'office'
  data: Uint8Array
}

export const BINARY_EXTENSIONS = ['.pdf', '.docx', '.xlsx', '.pptx']

/** Serialize parsing within one scan. Malformed documents and recurrences cannot block the HTTP loop. */
export class SourceParser {
  #worker?: Worker

  read(input: CalendarRequest, signal?: AbortSignal): Promise<CalendarResponse>
  read(input: DocumentRequest, signal?: AbortSignal): Promise<string>
  async read(input: CalendarRequest | DocumentRequest, signal?: AbortSignal): Promise<CalendarResponse | string> {
    signal?.throwIfAborted()
    const worker = (this.#worker ??= new Worker(new URL('./parse-worker.ts', import.meta.url), {
      resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 16 },
    }))
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        worker.removeListener('message', received)
        worker.removeListener('error', failed)
        worker.removeListener('exit', failed)
      }
      const received = (result: CalendarResponse | string | null) => {
        if (result === null) return failed()
        cleanup()
        resolve(result)
      }
      const failed = () => {
        cleanup()
        this.close()
        reject(
          new ConnectorError('Cannot read this source. Check the file or choose a smaller document.', 'provider'),
        )
      }
      const abort = () => {
        cleanup()
        this.close()
        reject(signal?.reason)
      }
      const timer = setTimeout(failed, input.type === 'calendar' ? 3500 : 6500)
      worker.once('message', received)
      worker.once('error', failed)
      worker.once('exit', failed)
      signal?.addEventListener('abort', abort, { once: true })
      worker.postMessage(input)
    })
  }

  close() {
    if (!this.#worker) return
    const worker = this.#worker
    this.#worker = undefined
    worker.once('error', () => {})
    void worker.terminate()
  }
}
