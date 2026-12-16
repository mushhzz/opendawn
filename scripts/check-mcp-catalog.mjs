// Opt-in public discovery check. Never calls registration, tokens or the MCP transport.
import { discoverMcp } from '../server/connectors/mcp-oauth.ts'
import { hostedMcp } from '../shared/mcp-catalog.ts'

const queue = [...hostedMcp]
let passed = 0
async function checkNext() {
  while (queue.length) {
    const { name, url } = queue.shift()
    try {
      const info = await discoverMcp(
        { kind: 'mcp', url, trustedOrigin: new URL(url).origin },
        AbortSignal.timeout(20_000),
      )
      console.log('OK', name, info.method)
      passed++
    } catch (e) {
      console.error('Failed', name, e.message)
      process.exitCode = 1
    }
  }
}
await Promise.all(Array.from({ length: 4 }, checkNext))
console.log(passed, 'of', hostedMcp.length, 'published compatible metadata')
