// Produce an independent Mac application. Copy only runtime files, never the
// caller's database, sign-in state, .env, browser profiles, or project files.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

process.umask(0o077)
if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch))
  throw Error('Build on the target Mac architecture.')
const project = fileURLToPath(new URL('../../', import.meta.url))
process.chdir(project)
const json = (p) => JSON.parse(readFileSync(p, 'utf8'))
const save = (p, v) => writeFileSync(p, JSON.stringify(v, null, 2) + '\n')
const exists = (p) => Boolean(lstatSync(p, { throwIfNoEntry: false }))
const run = (cmd, args, options = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...options })
function privateDirectory(path) {
  if (exists(path) && !lstatSync(path).isDirectory()) throw Error('Expected a local directory at ' + path)
  mkdirSync(path, { recursive: true, mode: 0o700 })
  return resolve(path)
}
privateDirectory('.local')
const cache = privateDirectory('.local/mac-cache')
const output = privateDirectory('.local/releases')
const folder = 'OpenDawn.app'
const devApp = resolve('.local/mac-build', folder)
const dest = resolve(folder)
const packageId = 'local.opendawn.launcher'
const isOurApp = (path) => {
  if (!lstatSync(path).isDirectory() || !existsSync(join(path, 'Contents/Resources/LocalRuntime.json')))
    return false
  return (
    execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', join(path, 'Contents/Info.plist')], {
      encoding: 'utf8',
    }).trim() === packageId
  )
}
function checkDestination() {
  if (!exists(dest)) return
  if (lstatSync(dest).isSymbolicLink() && readlinkSync(dest) === '.local/mac-build/OpenDawn.app') return
  if (!isOurApp(dest)) throw Error('An unrelated app or file occupies the package destination.')
}
checkDestination()
const stage = mkdtempSync(join(output, '.package-'))
const bundle = join(stage, folder),
  contents = join(bundle, 'Contents')
const resources = join(contents, 'Resources'),
  workspace = join(resources, 'Workspace')
const version = '24.24.0'
const sha = {
  arm64: 'b44dda7ea8b483f634fc68905757ce3f75f20a52467d748a12dfc364eb605960',
  x64: '9f749d88dc6e897408052afabe47634f9543b3f79a1e019324cbc8adba4c4862',
}
// https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
function installNode() {
  const name = `node-v${version}-darwin-${process.arch}`
  const file = name + '.tar.xz',
    archive = join(cache, file)
  if (!exists(archive)) {
    const incoming = join(stage, file)
    run('/usr/bin/curl', [
      '--fail',
      '--silent',
      '--show-error',
      '--proto',
      '=https',
      '--max-time',
      '180',
      '--retry',
      '2',
      '-o',
      incoming,
      `https://nodejs.org/dist/v${version}/${file}`,
    ])
    if (createHash('sha256').update(readFileSync(incoming)).digest('hex') !== sha[process.arch])
      throw Error('Runtime download does not match the published checksum.')
    renameSync(incoming, archive)
  }
  if (
    !lstatSync(archive).isFile() ||
    createHash('sha256').update(readFileSync(archive)).digest('hex') !== sha[process.arch]
  )
    throw Error('Invalid cached runtime at ' + archive)
  run('/usr/bin/tar', ['-xf', archive, '-C', stage, name + '/bin/node', name + '/LICENSE'])
  const node = join(contents, 'Helpers/node')
  mkdirSync(dirname(node))
  copyFileSync(join(stage, name, 'bin/node'), node)
  copyFileSync(join(stage, name, 'LICENSE'), join(resources, 'Node-LICENSE.txt'))
  run('/usr/bin/codesign', ['--verify', '--strict', node])
  const actual = execFileSync(node, ['--version'], { encoding: 'utf8' }).trim()
  if (actual !== 'v' + version) throw Error('Unexpected bundled Node version.')
}
function copyTree(source, destination) {
  cpSync(source, destination, {
    recursive: true,
    filter: (file) => {
      if (lstatSync(file).isSymbolicLink()) throw Error('Link in runtime inputs: ' + file)
      return !basename(file).startsWith('.')
    },
  })
}

function installDependencies() {
  const pkg = json('package.json'),
    lock = json('package-lock.json')
  // The browser bundles already contain their client libraries. Use the same
  // integrity-pinned registry packages for the service and native libraries.
  const dependencies = Object.fromEntries(
    Object.entries(pkg.dependencies).filter(
      ([name]) =>
        !/^(@radix-ui\/|@tiptap\/|@phosphor-icons\/|react$|react-dom$|react-markdown$|remark-gfm$|dompurify$|chart\.js$)/.test(
          name,
        ),
    ),
  )
  const runtime = {
    name: pkg.name,
    version: pkg.version,
    type: pkg.type,
    private: true,
    dependencies,
    overrides: pkg.overrides,
  }
  save(join(workspace, 'package.json'), runtime)
  lock.packages[''] = { name: pkg.name, version: pkg.version, dependencies }
  save(join(workspace, 'package-lock.json'), lock)
  run(
    'npm',
    ['ci', '--ignore-scripts', '--prefer-offline', '--omit=dev', '--no-audit', '--no-fund', '--no-bin-links'],
    { cwd: workspace },
  )
  const modules = join(workspace, 'node_modules')
  // The ONNX package ships runtimes for every platform, even for a single-arch build.
  const binaries = join(modules, 'onnxruntime-node/bin')
  for (const api of readdirSync(binaries).filter((n) => n.startsWith('napi-'))) {
    for (const other of ['linux', 'win32', process.arch === 'arm64' ? 'darwin/x64' : 'darwin/arm64'])
      rmSync(join(binaries, api, other), { recursive: true, force: true })
  }
  const inspect = (path) => {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) throw Error('Unexpected link in runtime package: ' + relative(workspace, path))
    if (stat.isDirectory()) for (const entry of readdirSync(path)) inspect(join(path, entry))
    else if (path.endsWith('.map')) rmSync(path)
  }
  inspect(modules)
}
function installModels() {
  const relativeModel = 'onnx-community/whisper-base.en'
  const folder = join(process.env.OPENDAWN_VOICE_DIR || '.local/voice', relativeModel)
  const speech = join(workspace, 'speech', relativeModel)
  // Whitelist the downloaded model assets. Never package unrecognized cache content.
  for (const file of [
    'config.json',
    'generation_config.json',
    'preprocessor_config.json',
    'tokenizer.json',
    'tokenizer_config.json',
    'onnx/encoder_model_quantized.onnx',
    'onnx/decoder_model_merged_quantized.onnx',
  ]) {
    const from = join(folder, file)
    if (!exists(from) || !lstatSync(from).isFile() || !lstatSync(from).size)
      throw Error('Run npm run voice:setup first.')
    mkdirSync(dirname(join(speech, file)), { recursive: true })
    copyFileSync(from, join(speech, file))
  }
  const core = dirname(fileURLToPath(import.meta.resolve('playwright-core/package.json')))
  const browser = json(join(core, 'browsers.json')).browsers.find((b) => b.name === 'chromium-headless-shell')
  const shell = 'chromium_headless_shell-' + browser.revision
  const root =
    process.env.PLAYWRIGHT_BROWSERS_PATH === '0'
      ? join(core, '.local-browsers')
      : process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), 'Library/Caches/ms-playwright')
  const files = join(root, shell, 'chrome-headless-shell-mac-' + process.arch)
  if (!existsSync(join(files, 'chrome-headless-shell')))
    throw Error('Run npx playwright install --only-shell chromium first.')
  copyTree(files, join(workspace, 'browsers', shell, basename(files)))
}

try {
  if (!existsSync(join(devApp, 'Contents/MacOS/OpenDawn'))) throw Error('Run npm run mac:build first.')
  console.log('Staging the desktop runtime in a private directory…')
  cpSync(devApp, bundle, { recursive: true })
  const settings = json(join(resources, 'Runtime.json'))
  rmSync(join(resources, 'Runtime.json'))
  // Preserve the installed CLI directories without embedding an account or a build path.
  const commands = settings.cliDirectories
    .filter((p) => p.startsWith(homedir() + '/'))
    .map((p) => relative(homedir(), p))
  save(join(resources, 'LocalRuntime.json'), { version: 1, commands: [...new Set(['.local/bin', ...commands])] })
  installNode()
  for (const dir of ['server', 'shared', 'dist/client', 'scripts/ocr']) copyTree(dir, join(workspace, dir))
  installDependencies()
  installModels()
  run('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', bundle])
  run('/usr/bin/codesign', ['--verify', '--strict', bundle])
  run(join(contents, 'MacOS/OpenDawn'), ['--check'])
  if (!isOurApp(bundle)) throw Error('The built application has an unexpected identifier.')
  run(process.execPath, ['scripts/macos/check-package.mjs', bundle], { timeout: 120000 })
  checkDestination()
  const previous = join(stage, 'previous.app')
  if (exists(dest)) renameSync(dest, previous)
  try {
    renameSync(bundle, dest)
  } catch (error) {
    if (exists(previous)) renameSync(previous, dest)
    throw error
  }
  console.log('Ready to open or move: ' + dest)
} finally {
  rmSync(stage, { recursive: true, force: true })
}
