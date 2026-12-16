#!/usr/bin/env node
// Synthetic services for the headless runtime test. No models, personal files or external connections.
import { createServer } from 'node:http'
import { appendFileSync, readFileSync } from 'node:fs'

const model = process.argv[2] === 'serve'
const name = model ? 'model' : 'web'
const port = model ? Number(process.env.OLLAMA_HOST.split(':')[1]) : Number(process.argv[3])
if (model && (process.env.OLLAMA_NO_CLOUD !== '1' || process.env.OPENDAWN_LOCAL_ONLY)) process.exit(2)
if (!model && (process.argv[2] !== '--port' || port !== Number(process.env.OPENDAWN_PORT))) process.exit(3)
const server = createServer((req, res) => {
  const mode = readFileSync('mode', 'utf8')
  if (req.url === '/redirect-target') appendFileSync('events', 'followed redirect\n')
  if (model) {
    if (req.url !== '/api/version') return res.writeHead(404).end()
    return res.end(JSON.stringify({ version: '0.0.0-test' }))
  }
  if (req.url === '/api/mac-tools/activity') {
    if (req.headers['x-opendawn-mac-activity'] !== '1' || req.headers.origin || req.headers['sec-fetch-site'])
      return res.writeHead(403).end()
    if (mode === 'redirect') return res.writeHead(307, { location: '/redirect-target' }).end()
    if (mode === 'broken') return res.writeHead(500).end()
    if (mode !== 'foreign') res.setHeader('Content-Type', 'application/json')
    if (mode === 'bad-ok') return res.end('1')
    if (mode === 'oversize') return res.end('true' + ' '.repeat(100))
    return res.end(mode === 'idle' ? 'false' : 'true')
  }
  if (req.url !== '/api/health') return res.writeHead(404).end()
  if (mode === 'foreign') return res.end(JSON.stringify({ app: 'another-app', ok: true }))
  if (mode === 'bad-ok') return res.end(JSON.stringify({ app: 'opendawn', ok: 1 }))
  if (mode === 'redirect') return res.writeHead(307, { location: '/redirect-target' }).end()
  if (mode === 'oversize') return res.end(' '.repeat(5000) + JSON.stringify({ app: 'opendawn', ok: true }))
  if (mode === 'broken') return res.writeHead(500).end()
  return res.end(JSON.stringify({ app: 'opendawn', ok: true }))
})
server.listen(port, '127.0.0.1', () => appendFileSync('events', 'started ' + name + '\n'))
process.on('SIGTERM', () => {
  appendFileSync('events', 'stopped ' + name + '\n')
  server.close(() => process.exit(0))
})
setTimeout(() => process.exit(4), 45_000).unref()
