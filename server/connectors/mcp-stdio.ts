import { spawn, type ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import type { CommandConfig } from './mcp-config.ts'
import { check, ConnectorError, parseJson } from './common.ts'

const maxBytes = 1024 * 1024
const failed = () =>
  new ConnectorError('The local MCP process stopped. Check the executable, arguments and environment.', 'provider')

/** A fresh, non-interactive process for one connection check or approved call.
 * No shell, inherited app credentials, project scan or persistence between calls. */
export class Stdio {
  readonly #child: ChildProcessByStdio<Writable, Readable, null>
  readonly #reader: AsyncIterator<Buffer>
  readonly #signal: AbortSignal
  readonly #closed: Promise<void>
  #buffer: Buffer = Buffer.alloc(0)
  #failed = false

  constructor(config: CommandConfig, signal: AbortSignal) {
    signal.throwIfAborted()
    this.#signal = signal
    const env: NodeJS.ProcessEnv = Object.create(null)
    for (const key of [
      'HOME',
      'USER',
      'LOGNAME',
      'PATH',
      'LANG',
      'LC_ALL',
      'TMPDIR',
      'TEMP',
      'TMP',
      'SystemRoot',
      'USERPROFILE',
      'APPDATA',
      'LOCALAPPDATA',
    ]) {
      if (process.env[key]) env[key] = process.env[key]
    }
    try {
      this.#child = spawn(config.command, config.args, {
        cwd: config.cwd,
        env: { ...env, ...config.env },
        stdio: ['pipe', 'pipe', 'ignore'],
        shell: false,
        detached: process.platform !== 'win32',
        windowsHide: true,
      })
    } catch {
      throw failed()
    }
    const child = this.#child
    this.#closed = new Promise((resolve) => child.once('close', () => resolve()))
    const fail = () => {
      this.#failed = true
      this.#terminate()
    }
    child.once('error', fail)
    child.stdin.on('error', fail)
    child.stdout.on('error', fail)
    this.#reader = child.stdout[Symbol.asyncIterator]()
    signal.addEventListener('abort', this.#terminate, { once: true })
  }

  #kill(signal: NodeJS.Signals) {
    const child = this.#child
    if (!child.pid) return
    try {
      if (process.platform === 'win32') child.kill(signal)
      else process.kill(-child.pid, signal)
    } catch {
      /* already gone */
    }
  }
  #terminate = () => {
    this.#kill('SIGTERM')
    this.#child.stdin.destroy()
    this.#child.stdout.destroy()
  }
  async close() {
    this.#signal.removeEventListener('abort', this.#terminate)
    this.#terminate()
    await Promise.race([this.#closed, delay(350, undefined, { ref: false })])
    // Clean up descendants even if the launcher exited on SIGTERM.
    this.#kill('SIGKILL')
  }
  #write(message: unknown) {
    this.#signal.throwIfAborted()
    if (this.#failed || !this.#child.stdin.writable) throw failed()
    this.#child.stdin.write(JSON.stringify(message) + '\n')
  }
  async send(message: unknown, id?: number) {
    this.#write(message)
    if (id === undefined) return
    let bytes = this.#buffer.length
    for (;;) {
      this.#signal.throwIfAborted()
      const boundary = this.#buffer.indexOf(10)
      if (boundary < 0) {
        let next: IteratorResult<Buffer>
        try {
          next = await this.#reader.next()
        } catch {
          this.#signal.throwIfAborted()
          throw failed()
        }
        this.#signal.throwIfAborted()
        if (next.done || this.#failed) throw failed()
        bytes += next.value.length
        check(bytes <= maxBytes, 'The local tool stream exceeded 1 MiB.', 'oversize')
        this.#buffer = Buffer.concat([this.#buffer, next.value])
        continue
      }
      const line = this.#buffer.subarray(0, boundary).toString('utf8').trim()
      this.#buffer = this.#buffer.subarray(boundary + 1)
      if (!line) continue
      const reply = parseJson(line)
      if (reply.method !== undefined) {
        if (typeof reply.id === 'number' || typeof reply.id === 'string') {
          this.#write({
            jsonrpc: '2.0',
            id: reply.id,
            ...(reply.method === 'ping'
              ? { result: {} }
              : { error: { code: -32601, message: 'Method not supported' } }),
          })
        }
        continue
      }
      if (reply.id === id) return reply
    }
  }
}
