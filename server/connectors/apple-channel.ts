import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import { record } from './common.ts'

/** The Mac client verifies both the OS peer PID and a fresh proof from this process.
 * No endpoint locator, key, approval or privileged request goes through the web view. */
interface Client {
  ready(): string[]
  receive(message: Record<string, unknown>): void
  detached(): void
}

function owned(path: string, directory: boolean) {
  const st = lstatSync(path)
  if (
    (directory ? !st.isDirectory() : !st.isFile() || st.nlink !== 1) ||
    st.uid !== process.getuid?.() ||
    st.mode & 0o077
  )
    throw Error('Unsafe local rendezvous.')
  return st
}

const maxFrame = 1_048_576
export class AppleChannel {
  readonly #client: Client
  readonly #connections = new Set<Socket>()
  #peer?: Socket
  #server?: Server
  #cleanup?: () => void
  #identify?: (challenge: string, port: number) => string | undefined
  constructor(client: Client) {
    this.#client = client
  }

  /** A fresh HTTP challenge proves the listener and private locator belong to the same workspace.
   * The protocol prefix separates this proof from both directions of the Apple socket handshake. */
  workspaceProof(challenge: string, port: number): string | undefined {
    if (challenge.length !== 64 || !/^[0-9a-f]{64}$/.test(challenge)) return
    return this.#identify?.(challenge, port)
  }

  serve(dir: string, port: number) {
    if (this.#server || !Number.isInteger(port) || port < 1 || port > 65535) return
    try {
      owned(dir, true)
      const parent = realpathSync(dir)
      const locator = join(parent, '.apple-' + port + '.json')
      const secret = randomBytes(32)
      const file = '.d-' + randomBytes(8).toString('hex')
      // Darwin sockaddr_un.sun_path is 104 bytes. Keep the locator in the workspace
      // even for deep checkouts where the socket needs a shorter private directory.
      const temp = Buffer.byteLength(join(parent, file)) > 102 ? mkdtempSync('/tmp/opendawn-apple-') : undefined
      const socket = join(temp ?? parent, file)
      const server = createServer((stream) => this.#accept(stream, secret))
      this.#server = server
      server.maxConnections = 4
      let published: number | undefined
      this.#cleanup = () => {
        try {
          if (published !== undefined && owned(locator, false).ino === published) unlinkSync(locator)
        } catch {
          /* No replacement locator is ever removed. */
        }
        if (temp) {
          try {
            rmdirSync(temp)
          } catch {
            /* Never recursively delete a directory. */
          }
        }
      }
      server.on('error', () => this.close())
      server.listen(socket, () => {
        if (this.#server !== server) return
        try {
          chmodSync(socket, 0o600)
          const pending = join(parent, file + '.json')
          const body = {
            version: 1,
            root: realpathSync('.'),
            port,
            pid: process.pid,
            socket,
            secret: secret.toString('base64'),
          }
          writeFileSync(pending, JSON.stringify(body), { flag: 'wx', mode: 0o600 })
          try {
            try {
              owned(locator, false)
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
            }
            published = owned(pending, false).ino
            renameSync(pending, locator)
            const context = ['opendawn-workspace-v1', port, body.pid, body.root, parent, socket, ''].join('\0')
            this.#identify = (challenge, localPort) =>
              localPort === port
                ? createHmac('sha256', secret).update(context).update(challenge).digest('base64')
                : undefined
          } catch {
            unlinkSync(pending)
            this.close()
          }
        } catch {
          this.close()
        }
      })
      server.unref()
    } catch {
      this.close()
    } // This optional integration never blocks the local workspace.
  }

  #accept(stream: Socket, secret: Buffer) {
    if (!this.#server || this.#peer) return stream.destroy()
    this.#connections.add(stream)
    stream.unref()
    stream.on('error', () => stream.destroy())
    stream.on('close', () => {
      this.#connections.delete(stream)
      if (stream === this.#peer) {
        this.#peer = undefined
        this.#client.detached()
      }
    })
    const challenge = randomBytes(32).toString('hex')
    const proof = (side: string) =>
      createHmac('sha256', secret)
        .update('opendawn-apple-v1:' + side + ':' + challenge)
        .digest('hex')
    const timer = setTimeout(() => stream.destroy(), 3000)
    timer.unref()
    stream.once('close', () => clearTimeout(timer))
    stream.write(JSON.stringify({ type: 'hello', challenge }) + '\n')
    let buffer = ''
    stream.setEncoding('utf8')
    stream.on('data', (part) => {
      try {
        buffer += part
        let end: number
        while ((end = buffer.indexOf('\n')) >= 0) {
          if (end > maxFrame || (this.#peer !== stream && end > 256)) return stream.destroy()
          const frame = buffer.slice(0, end)
          buffer = buffer.slice(end + 1)
          if (Buffer.byteLength(frame) > maxFrame) return stream.destroy()
          const message: unknown = JSON.parse(frame)
          if (!record(message) || !this.#server) return stream.destroy()
          if (this.#peer !== stream) {
            if (
              this.#peer ||
              message.type !== 'pair' ||
              typeof message.proof !== 'string' ||
              !/^[0-9a-f]{64}$/.test(message.proof) ||
              !timingSafeEqual(Buffer.from(proof('client')), Buffer.from(message.proof))
            )
              return stream.destroy()
            clearTimeout(timer)
            this.#peer = stream
            this.send({ type: 'ready', proof: proof('server'), services: this.#client.ready() })
          } else {
            this.#client.receive(message)
          }
        }
        if (buffer.length > (this.#peer === stream ? maxFrame : 256)) stream.destroy()
      } catch {
        stream.destroy()
      }
    })
  }

  send(message: object): boolean {
    const stream = this.#peer
    if (!stream || stream.destroyed || !stream.writable) return false
    if (stream.writableLength > 128 * 1024) {
      stream.destroy()
      return false
    }
    stream.write(JSON.stringify(message) + '\n')
    return true
  }

  /** Expire consent in progress without removing the listener for a fresh Mac session. */
  reset() {
    this.#peer = undefined
    for (const stream of this.#connections) stream.destroy()
    this.#connections.clear()
  }

  close() {
    this.#identify = undefined
    this.reset()
    this.#server?.close()
    this.#server = undefined
    this.#cleanup?.()
    this.#cleanup = undefined
  }
}
