import { randomBytes } from 'node:crypto'
import dns from 'node:dns/promises'
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { BlockList, connect, isIP, type Socket } from 'node:net'
import { networkInterfaces } from 'node:os'
import type { Duplex } from 'node:stream'
import { normalizeBrowserUrl } from '../../shared/browser.ts'

// Only globally routed addresses are acceptable. Keep literals out of the
// browser UI as well. Every proxy connection re-checks the complete answer.
const denied = new BlockList()
for (const block of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.31.196.0/24',
  '192.52.193.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '192.175.48.0/24',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  '2620:4f:8000::/48',
  '3fff::/20',
]) {
  const [address, bits] = block.split('/') as [string, string]
  denied.addSubnet(address, Number(bits), address.includes(':') ? 'ipv6' : 'ipv4')
}
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) return !denied.check(address)
  return (
    isIP(address) === 6 &&
    !address.includes('%') &&
    globalV6.check(address, 'ipv6') &&
    !denied.check(address, 'ipv6')
  )
}

export async function publicDestination(host: string): Promise<string> {
  // The trailing dot prevents the OS from appending private search domains.
  const answers = await dns.lookup(host + '.', { all: true, order: 'ipv4first' })
  const own = new Set(
    Object.values(networkInterfaces())
      .flat()
      .map((info) => info?.address),
  )
  const first = answers[0]
  if (!first || answers.some(({ address }) => !isPublicAddress(address) || own.has(address))) {
    throw new Error('Only public destinations are available.')
  }
  return first.address
}

const challenge = { 'Proxy-Authenticate': 'Basic realm="OpenDawn"' }

/**
 * Chromium sends all HTTP(S) here, including subresources and redirects.
 * A Playwright route alone cannot cover every redirect or prevent DNS races.
 * Tunnel TLS unchanged, and connect to a checked IP literal, never the name.
 */
export class BrowserNetwork {
  #credentials = { username: 'opendawn', password: randomBytes(32).toString('hex') }
  #expected = 'Basic ' + Buffer.from('opendawn:' + this.#credentials.password).toString('base64')
  #server = createServer({ maxHeaderSize: 32_768, requestTimeout: 15_000, headersTimeout: 10_000 })
  #sockets = new Set<Socket>()
  #traffic = 0
  #closed = false
  onLimit?: () => void

  async start() {
    this.#server.maxConnections = 48
    this.#server.on('connection', (socket) => {
      this.#sockets.add(socket)
      socket.on('close', () => this.#sockets.delete(socket))
      socket.on('error', () => socket.destroy())
      socket.setTimeout(30_000, () => socket.destroy())
    })
    this.#server.on('connect', (request, client, head) => {
      if (request.headers['proxy-authorization'] !== this.#expected) {
        client.end(
          'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: ' +
            challenge['Proxy-Authenticate'] +
            '\r\nContent-Length: 0\r\n\r\n',
        )
        return
      }
      void this.#tunnel(request.url ?? '', client, head).catch(() => {
        client.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
      })
    })
    this.#server.on('request', (request, response) => {
      if (request.headers['proxy-authorization'] !== this.#expected) {
        response.writeHead(407, challenge).end()
        return
      }
      void this.#plain(request, response).catch(() => {
        if (!response.headersSent) response.writeHead(403)
        response.end()
      })
    })
    await new Promise<void>((resolve, reject) => {
      this.#server.once('error', reject)
      this.#server.listen(0, '127.0.0.1', resolve)
    })
    const address = this.#server.address()
    if (!address || typeof address === 'string') throw new Error('Cannot start the isolated browser.')
    return { ...this.#credentials, server: 'http://127.0.0.1:' + address.port, bypass: '<-loopback>' }
  }

  close() {
    if (this.#closed) return
    this.#closed = true
    this.#server.close()
    for (const socket of this.#sockets) socket.destroy()
  }

  account = (data: Buffer) => {
    this.#traffic += data.length
    if (!this.#closed && this.#traffic > 100 * 1_024 * 1_024) {
      this.close()
      this.onLimit?.()
    }
  }

  async #tunnel(authority: string, client: Duplex, head: Buffer) {
    if (!/^[a-z\d.-]+:443$/i.test(authority)) throw new Error('Invalid destination.')
    const { hostname } = new URL(normalizeBrowserUrl('https://' + authority))
    const address = await publicDestination(hostname)
    if (client.destroyed || this.#closed) return
    const upstream = connect(443, address)
    upstream.setTimeout(15_000, () => upstream.destroy())
    upstream.on('error', () => client.destroy())
    upstream.on('close', () => client.destroy())
    client.on('close', () => upstream.destroy())
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      client.on('data', this.account)
      upstream.on('data', this.account)
      client.pipe(upstream).pipe(client)
    })
  }

  async #plain(request: IncomingMessage, response: ServerResponse) {
    // Form submissions must use HTTPS, even while the user is in control.
    if (!['GET', 'HEAD'].includes(request.method ?? '') || !request.url?.startsWith('http://')) {
      throw new Error('Only public HTTP reads are allowed.')
    }
    const url = new URL(normalizeBrowserUrl(request.url))
    const address = await publicDestination(url.hostname)
    if (response.destroyed || this.#closed) return
    const headers: IncomingMessage['headers'] = { ...request.headers, host: url.host }
    for (const key of [
      'proxy-authorization',
      'proxy-connection',
      'connection',
      'transfer-encoding',
      'upgrade',
      'content-length',
      'authorization',
      'cookie',
      'expect',
      'trailer',
      'te',
    ])
      delete headers[key]
    const upstream = httpRequest(
      {
        hostname: address,
        path: url.pathname + url.search,
        method: request.method,
        headers,
        agent: false,
        port: 80,
      },
      (incoming) => {
        incoming.on('error', () => response.destroy())
        incoming.on('data', this.account)
        const { 'set-cookie': _cookies, 'proxy-authenticate': _auth, ...fields } = incoming.headers
        response.writeHead(incoming.statusCode ?? 502, fields)
        incoming.pipe(response)
      },
    )
    upstream.setTimeout(15_000, () => upstream.destroy())
    upstream.on('error', () => response.destroy())
    response.on('close', () => upstream.destroy())
    upstream.end()
  }
}
