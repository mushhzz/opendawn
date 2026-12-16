import https from 'node:https'
import type { IncomingMessage } from 'node:http'
import { researchAddress } from '../../shared/browser.ts'
import { publicDestination } from './network.ts'

export class LinkError extends Error {}

export { researchAddress }

const maxBytes = 2 * 1024 * 1024

/** One user-confirmed GET to a single checked address. Never forward response
 * headers to the browser except for an allowlisted document content type. */
export async function readDocument(url: string, signal: AbortSignal, account: (data: Buffer) => void) {
  if (!url || researchAddress(url) !== url) throw new LinkError('This link is unavailable for research.')
  return readRepresentation(url, signal, account)
}

const staticFiles = {
  script: {
    suffix: /\.m?js$/i,
    type: /^(?:text|application)\/(?:javascript|ecmascript)$/i,
    accept: 'text/javascript, application/javascript',
  },
  stylesheet: { suffix: /\.css$/i, type: /^text\/css$/i, accept: 'text/css' },
}

/** Render a reviewed page using only public, same-origin static code and
 * styles. These requests use the document reader's pinned transport too. */
export async function readStaticFile(
  origin: string,
  url: string,
  kind: keyof typeof staticFiles,
  signal: AbortSignal,
  account: (data: Buffer) => void,
) {
  const parsed = new URL(url)
  const { suffix } = staticFiles[kind]
  const area = url.replace(suffix, '.html')
  if (
    parsed.origin !== origin ||
    !suffix.test(url) ||
    parsed.href !== url ||
    /[?#]/.test(url) ||
    researchAddress(area) !== area ||
    !/^\/[a-z0-9._~+/-]+$/i.test(parsed.pathname)
  )
    throw new LinkError('Only same-site static files are supported.')
  return readRepresentation(url, signal, account, kind)
}

async function readRepresentation(
  url: string,
  signal: AbortSignal,
  account: (data: Buffer) => void,
  asset?: keyof typeof staticFiles,
) {
  signal.throwIfAborted()
  const { hostname, pathname } = new URL(url)
  const address = await publicDestination(hostname)
  signal.throwIfAborted()
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const request = https.get(
      {
        hostname: address,
        servername: hostname,
        rejectUnauthorized: true,
        port: 443,
        path: pathname,
        method: 'GET',
        agent: false,
        signal,
        headers: {
          Host: hostname,
          Accept: asset ? staticFiles[asset].accept : 'text/html, text/plain',
          'Accept-Encoding': 'identity',
          'User-Agent': 'OpenDawn-Agent/1.0',
        },
      },
      resolve,
    )
    request.once('error', reject)
    request.once('upgrade', (_response, socket) => {
      socket.destroy()
      reject(new LinkError('This link did not return a document.'))
    })
  })
  try {
    const status = response.statusCode || 0
    if (status >= 300 && status < 400) throw new LinkError('Skipped a redirect. Only the approved URL can open.')
    if (status !== 200) throw new LinkError('The site returned an error (' + status + ').')
    const type = response.headers['content-type'] || ''
    if (
      (asset
        ? !staticFiles[asset].type.test(type.split(';')[0].trim())
        : !/^text\/(html|plain)(?:\s*;|$)/i.test(type)) ||
      response.headers['content-disposition'] ||
      (response.headers['content-encoding'] || 'identity').toLowerCase() !== 'identity'
    )
      throw new LinkError('Only uncompressed HTML and text pages are supported.')
    const sizeError = 'This page exceeds the 2 MB research limit.'
    if (Number(response.headers['content-length']) > maxBytes) throw new LinkError(sizeError)
    const chunks: Buffer[] = []
    let size = 0
    for await (const bytes of response) {
      account(bytes)
      size += bytes.length
      if (size > maxBytes) throw new LinkError(sizeError)
      chunks.push(bytes)
    }
    const charset = type.match(/;\s*charset\s*=\s*["']?([\w.-]{1,40})/i)?.[1] ?? 'utf-8'
    const contentType = type.split(';')[0].trim().toLowerCase() + '; charset=' + charset
    return { body: Buffer.concat(chunks), contentType }
  } finally {
    response.destroy()
  }
}
