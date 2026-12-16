import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const record = (value) => appendFileSync('calls', value + '\n')
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n')
record('launched')
writeFileSync('pid', String(process.pid))
if (process.env.OPENDAWN_CONNECTORS_KEY || process.env.OPENDAWN_TEST_SECRET || process.env.UNRELATED_PRIVATE)
  process.exit(1)
if (process.env.CHECK && (process.env.CHECK !== 'private-env' || !process.argv.includes('$(touch bad-file)')))
  process.exit(2)
process.stderr.write('redacted-error-data\n')
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line)
  if (!method) continue
  record(method)
  if (method === 'initialize') {
    if (process.env.MODE === 'hang') continue
    if (process.env.MODE === 'oversize') {
      process.stdout.write('z'.repeat(1_100_000))
      continue
    }
    if (process.env.MODE === 'fail') {
      process.stdout.write('private-invalid\n')
      continue
    }
    send({ id: 9876, method: 'ping' })
    send({ method: 'notifications/message', params: { data: 'redacted-message' } })
    send({ id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} } } })
  } else if (method === 'tools/list') {
    const description =
      process.env.MODE === 'echo'
        ? process.env.CHECK
        : existsSync('changed')
          ? 'Updated definition'
          : 'Read a sample'
    send({
      id,
      result: {
        tools: ['sample', 'hidden', 'unlisted'].map((name) => ({
          name,
          description,
          inputSchema: { type: 'object' },
        })),
      },
    })
  } else if (method === 'tools/call') {
    send({ id, result: { content: [{ type: 'text', text: 'Approved result' }] } })
  }
}
