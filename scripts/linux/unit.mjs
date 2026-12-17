#!/usr/bin/env node
// Generate on the target host so the paths remain valid at login and reboot.
// This script never starts a process, opens a port, installs packages, modifies
// another unit, or runs systemctl. Without --write its only output is text.
import { constants, accessSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const usage = `Usage: node scripts/linux/unit.mjs [--port N] [--phone-port N] [--check | --write FILE]
  No action flag   Print the user service to stdout without writing any files.
  --check          Check the local checkout and installed production client.
  --write FILE     Exclusively create a new .service file after the checks.
  --port N         Loopback desktop port, default 4419.
  --phone-port N   Optional companion port, default 4429. This does not enable it.
  --help           Print this help.

Run on the target Linux host as the account that will run OpenDawn.
Read docs/linux.md before enabling a generated service.`

export class SetupError extends Error {}

export function parse(args) {
  const opts = { port: 4419, phone: 4429, mode: 'print' }
  const seen = new Set()
  while (args.length) {
    const name = args.shift()
    if (seen.has(name)) throw new SetupError('Each option can be used once.')
    seen.add(name)
    if (name === '--port' || name === '--phone-port') {
      const value = args.shift() || ''
      if (!/^[1-9]\d{3,4}$/.test(value) || Number(value) < 1024 || Number(value) > 65535)
        throw new SetupError('Use a numeric port between 1024 and 65535.')
      opts[name === '--port' ? 'port' : 'phone'] = Number(value)
    } else if (name === '--check' || name === '--write') {
      if (opts.mode !== 'print') throw new SetupError('Choose either --check or --write.')
      if (name === '--check') opts.mode = 'check'
      else {
        const path = args.shift() || ''
        if (path.startsWith('-') || !path.endsWith('.service') || /[\p{Cc}]/u.test(path))
          throw new SetupError('Pass the output .service file to --write.')
        opts.mode = 'write'
        opts.path = resolve(path)
      }
    } else throw new SetupError('Unknown option. Use --help to see valid arguments.')
  }
  if (opts.port === opts.phone || [opts.port, opts.phone].includes(11434))
    throw new SetupError('Choose separate desktop, companion and Ollama ports.')
  return opts
}

export const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)))
const node = realpathSync(process.execPath)
function directory(value) {
  // WorkingDirectory is a path, not an argument list. Keep spaces literal
  // and escape systemd specifiers. Never let a path continue onto another line.
  if (!value.startsWith('/') || /[\\\p{Cc}\p{Cf}]/u.test(value) || value.trim() !== value)
    throw new SetupError('Choose an absolute installation path without trailing space, controls or backslashes.')
  return value.replaceAll('%', '%%')
}
export function unit(opts) {
  // systemd parses a quoted command directly. The colon prefix disables
  // environment expansion, including literal dollar signs in Node's path.
  const executable = JSON.stringify(':' + directory(node))
  return `[Unit]
Description=OpenDawn private workspace
StartLimitIntervalSec=120
StartLimitBurst=5

[Service]
Type=exec
WorkingDirectory=${directory(root)}
StateDirectory=opendawn
StateDirectoryMode=0700
UMask=0077
NoNewPrivileges=yes
Environment=NODE_ENV=production
Environment=NODE_USE_ENV_PROXY=0
Environment=OPENDAWN_HOST_MODE=linux-service
Environment=OPENDAWN_LOCAL_ONLY=1
Environment=OPENDAWN_DATA_DIR=%S/opendawn
Environment=OPENDAWN_PORT=${opts.port}
Environment=OPENDAWN_COMPANION_PORT=${opts.phone}
Environment=OPENDAWN_OLLAMA_URL=http://127.0.0.1:11434
ExecStartPre=${executable} scripts/linux/host.mjs --preflight
ExecStart=${executable} server/main.ts
Restart=on-failure
RestartSec=10s
KillMode=mixed
TimeoutStopSec=30s

[Install]
WantedBy=default.target
`
}

export function check() {
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 24 || (major === 24 && minor < 12))
    throw new SetupError('Use a current Node 24.12+ or Node 26 release.')
  let manifest
  try {
    manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  } catch {
    throw new SetupError('Restore the OpenDawn package manifest in this checkout.')
  }
  if (manifest?.name !== 'opendawn' || manifest?.type !== 'module')
    throw new SetupError('Run from an OpenDawn checkout.')
  accessSync(node, constants.X_OK)
  for (const path of [
    'server/main.ts',
    'server/app.ts',
    'server/host/index.ts',
    'scripts/linux/host.mjs',
    'dist/client/index.html',
    'node_modules/express/package.json',
  ]) {
    const file = join(root, path)
    const info = statSync(file, { throwIfNoEntry: false })
    if (!info?.isFile() || !info.size) {
      const hint = /^(?:server|scripts)\//.test(path)
        ? 'Restore the matching OpenDawn checkout.'
        : 'Run npm ci and npm run build in this checkout first.'
      throw new SetupError('Missing ' + path + '. ' + hint)
    }
    accessSync(file, constants.R_OK)
  }
  // Check direct runtime packages without importing any application code.
  // Never echo a dependency name supplied by a malformed manifest.
  for (const id of Object.keys(manifest.dependencies || {})) {
    if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(id))
      throw new SetupError('Check the runtime dependencies in the OpenDawn package manifest.')
    const info = statSync(join(root, 'node_modules', id, 'package.json'), { throwIfNoEntry: false })
    if (!info?.isFile() || !info.size)
      throw new SetupError('A runtime dependency is missing. Run npm ci in this checkout.')
  }
  const html = readFileSync(join(root, 'dist/client/index.html'), 'utf8')
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[\w.-]+)"/g)].map((m) => m[1])
  if (
    !assets.some((asset) => asset.endsWith('.js')) ||
    assets.some((asset) => {
      const info = statSync(join(root, 'dist/client', asset), { throwIfNoEntry: false })
      return !info?.isFile() || !info.size
    })
  )
    throw new SetupError('The production client is incomplete. Run npm run build again.')
}

function main(args) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(usage)
    return
  }
  const options = parse(args)
  const data = unit(options)
  if (options.mode === 'print') {
    process.stdout.write(data)
    return
  }
  check()
  if (options.mode === 'check') {
    console.log('Found the checkout, Node, Express, production client and its entry assets.')
    console.log(
      'Desktop on 127.0.0.1:' + options.port + '. Optional phone gateway on 127.0.0.1:' + options.phone + '.',
    )
    console.log('No ports, services or model connections were opened.')
    if (process.platform !== 'linux')
      console.log('Preview only. Generate and verify the unit on the target Linux host.')
    return
  }
  // No shell, implicit destination, autostart, nor replacement of existing
  // files, including links. Use a new filename for a proposed update.
  writeUnit(options.path, data)
  console.log('Created a new service file. Review it before enabling it on this Linux host.')
}

export function writeUnit(path, data) {
  try {
    writeFileSync(path, data, { flag: 'wx', mode: 0o600, flush: true })
  } catch (error) {
    if (error.code === 'EEXIST')
      throw new SetupError('The destination already exists. Choose a new file and compare it first.')
    throw new SetupError('Could not write the service file. Check the destination and permissions.')
  }
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof SetupError ? error.message : 'Check the installation files and permissions.')
    process.exitCode = 1
  }
}
