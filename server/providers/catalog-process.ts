import { spawn } from 'node:child_process'
import type { Writable } from 'node:stream'
import { lines, ModelError } from './wire.ts'

/** A catalog probe owns one transient subprocess. It cannot receive workspace
 * data, API keys, the parent CLI's active session, or arbitrary environment flags. */
export async function probeCatalog<T>(
  provider: 'claude' | 'codex',
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  exchange: (input: Writable, output: AsyncIterable<string>) => Promise<T>,
): Promise<T | undefined> {
  if (process.env.OPENDAWN_LOCAL_ONLY === '1' || signal.aborted) return
  const isolated: NodeJS.ProcessEnv =
    provider === 'claude' ? { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' } : {}
  for (const key of [
    'PATH',
    'HOME',
    'TMPDIR',
    'TMP',
    'TEMP',
    'LANG',
    'USERPROFILE',
    'SYSTEMROOT',
    provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME',
  ]) {
    if (env[key]) isolated[key] = env[key]
  }
  const detached = process.platform !== 'win32'
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)])
  try {
    const child = spawn(provider, args, {
      cwd,
      env: isolated,
      detached,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const done = new Promise<number | null>((resolve) => {
      child.once('error', () => resolve(null))
      child.once('close', (code) => resolve(code))
    })
    // On POSIX, descendants can inherit the pipe even after the CLI exits.
    // Stop the private process group on failure, cancellation or timeout.
    let stopped = false
    const stop = () => {
      if (stopped) return
      stopped = true
      if (detached && child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {}
      }
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      child.stdin.destroy()
      child.stdout.destroy()
    }
    deadline.addEventListener('abort', stop, { once: true })
    child.stdin.once('error', stop)
    try {
      const limit = provider === 'claude' ? 1024 * 1024 : 4 * 1024 * 1024
      async function* bounded() {
        let size = 0
        for await (const chunk of child.stdout) {
          size += chunk.length
          if (size > limit) throw new ModelError('The model catalog is too large.')
          yield chunk
        }
      }
      const result = await exchange(child.stdin, lines(bounded()))
      if ((await done) !== 0 || stopped || deadline.aborted) return
      return result
    } finally {
      deadline.removeEventListener('abort', stop)
      stop()
      await done
    }
  } catch {
    return undefined
  }
}
