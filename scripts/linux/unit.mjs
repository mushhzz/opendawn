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

function parse(args) {
  const opts = { port: 4419, phone: 4429, mode: 'print' }
  const seen = new Set()
  while (args.length) {
    const name = args.shift()
    if (seen.has(name)) throw new Error('Each option can be used once.')
    seen.add(name)
    if (name === '--port' || name === '--phone-port') {
      const value = args.shift() || ''
      if (!/^[1-9]\d{3,4}$/.test(value) || Number(value) < 1024 || Number(value) > 65535)
        throw new Error('Use a numeric port between 1024 and 65535.')
      opts[name === '--port' ? 'port' : 'phone'] = Number(value)
    } else if (name === '--check' || name === '--write') {
      if (opts.mode !== 'print') throw new Error('Choose either --check or --write.')
      if (name === '--check') opts.mode = 'check'
      else {
        const path = args.shift() || ''
        if (path.startsWith('-') || !path.endsWith('.service') || /[\p{Cc}]/u.test(path))
          throw new Error('Pass the output .service file to --write.')
        opts.mode = 'write'
        opts.path = resolve(path)
      }
    } else throw new Error('Unknown option. Use --help to see valid arguments.')
  }
  if (opts.port === opts.phone || [opts.port, opts.phone].includes(11434))
    throw new Error('Choose separate desktop, companion and Ollama ports.')
  return opts
}

const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)))
const node = realpathSync(process.execPath)
function directory(value) {
  // WorkingDirectory is a path, not an argument list. Keep spaces literal
  // and escape systemd specifiers. Never let a path continue onto another line.
  if (!value.startsWith('/') || /[\\\p{Cc}\p{Cf}]/u.test(value) || value.trim() !== value)
    throw new Error('Choose an absolute installation path without trailing space, controls or backslashes.')
  return value.replaceAll('%', '%%')
}
function unit(opts) {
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
Environment=OPENDAWN_LOCAL_ONLY=1
Environment=OPENDAWN_DATA_DIR=%S/opendawn
Environment=OPENDAWN_PORT=${opts.port}
Environment=OPENDAWN_COMPANION_PORT=${opts.phone}
Environment=OPENDAWN_OLLAMA_URL=http://127.0.0.1:11434
ExecStart=${executable} server/main.ts
Restart=on-failure
RestartSec=10s
KillMode=mixed
TimeoutStopSec=30s

[Install]
WantedBy=default.target
`
}

function check() {
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 24 || (major === 24 && minor < 12)) throw new Error('Use a current Node 24.12+ or Node 26 release.')
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  if (manifest.name !== 'opendawn' || manifest.type !== 'module')
    throw new Error('Run from a OpenDawn checkout.')
  accessSync(node, constants.X_OK)
  for (const path of [
    'server/main.ts',
    'server/app.ts',
    'dist/client/index.html',
    'node_modules/express/package.json',
  ]) {
    const file = join(root, path)
    if (!statSync(file, { throwIfNoEntry: false })?.isFile() || !statSync(file).size)
      throw new Error('Missing ' + path + '. Run npm ci and npm run build in this checkout first.')
    accessSync(file, constants.R_OK)
  }
  const html = readFileSync(join(root, 'dist/client/index.html'), 'utf8')
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[\w.-]+)"/g)].map((m) => m[1])
  if (
    !assets.some((asset) => asset.endsWith('.js')) ||
    assets.some((asset) => !statSync(join(root, 'dist/client', asset), { throwIfNoEntry: false })?.isFile())
  )
    throw new Error('The production client is incomplete. Run npm run build again.')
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
  writeFileSync(options.path, data, { flag: 'wx', mode: 0o600 })
  console.log('Created ' + options.path + '. Review it before enabling it on this Linux host.')
}
try {
  main(process.argv.slice(2))
} catch (error) {
  const message =
    error.code === 'EEXIST'
      ? 'The destination already exists. Choose a new file and compare it first.'
      : error.message
  console.error(message)
  process.exitCode = 1
}
