import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  opendirSync,
  readSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeSync,
  type BigIntStats,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, parse, resolve, sep } from 'node:path'
import { PROJECT_LIMITS, type ProjectListing } from '../../shared/projects.ts'
import { AppError } from '../store.ts'

export interface Root {
  path: string
  identity: string
  dataDir: string
  scratch: boolean
}

interface Stamp {
  identity: string
  hash: string
  modified: string
}

export interface PlannedFile {
  path: string
  content: string
  before?: Stamp
}

const extensions = new Set(
  (
    'ts tsx mts cts js jsx mjs cjs html htm css scss sass less vue svelte astro md mdx rst txt ' +
    'json jsonc yaml yml toml xml graphql gql sql py pyi rb php java kt kts scala cs csproj fs ' +
    'go mod rs c cpp cc h hpp m mm swift dart lua ex exs elm sh bash zsh fish ps1 r clj proto'
  ).split(' '),
)
const filenames = new Set(['makefile', 'dockerfile', 'gemfile', 'rakefile', 'license', 'readme'])
const skipped = new Set([
  'node_modules',
  'vendor',
  'target',
  'build',
  'dist',
  'out',
  'coverage',
  'venv',
  '__pycache__',
  'bin',
  'obj',
  'package-lock.json',
  'pnpm-lock.yaml',
  'composer.lock',
  'yarn.lock',
  'cache',
  'tmp',
  'logs',
])
const sensitive =
  /(?:^|[-_. ])(?:env|secrets?|credentials?|passw(?:or)?ds?|tokens?|cookies?|private[-_]?keys?|service[-_]?accounts?|client[-_]?secrets?|kubeconfig|id_rsa|id_ed25519|keystore|keychain|oauth|api[-_]?keys?)(?:[-_. ]|$)/i
const dangerousText = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\p{Bidi_Control}]/u
const secretPatterns = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\b(?:sk-[a-zA-Z0-9_-]{16,}|gh[pousr]_[\w-]{16,}|github_pat_[\w-]{16,}|xox[baprs]-[\w-]{12,}|A(?:KI|SI)A[A-Z0-9]{16}|AIza[\w-]{28,})/,
  /\beyJ[\w-]{9,}\.[\w-]{8,}\.[\w-]{8,}/,
  /(?:https?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s:@/]+:[^\s/@]+@/i,
  /\b(?:bearer|basic)\s+[a-z0-9._~+/-]{12,}/i,
  /(?:api[-_]?key|secret|password|passwd|access[-_]?token|refresh[-_]?token|private[-_]?key|auth[-_]?token|token)["']?\s*[:=]\s*["'`][^"'\n`]{3,}["'`]/i,
  /^[ \t]*(?:export[ \t]+)?[\w.-]*(?:api[-_]?key|secret|password|passwd|access[-_]?token|private[-_]?key|auth[-_]?token)\s*[:=]\s*(?!process\.env|env\(|\$)[^\s]{3,}/im,
]
const stale = 'The project changed since this proposal was prepared. Refresh the files and request a new change.'
const folderChanged = 'The project folder moved or changed. Disconnect and reconnect it to continue.'
const unsafe =
  'Use a visible source file inside the connected folder. Linked, private and generated files are excluded.'
const tooLarge = 'Select at most 8 source files and 48 KiB of UTF-8 text in total.'

export function check(value: unknown, message: string, status = 400): asserts value {
  if (!value) throw new AppError(message, status)
}

export function filesystem<T>(fn: () => T): T {
  try {
    return fn()
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError(
      'Cannot access the project. Check its location, file permissions and available disk space.',
      409,
    )
  }
}

function within(path: string, root: string) {
  return path === root || path.startsWith(root + sep)
}

function identity(stat: BigIntStats) {
  return stat.dev + ':' + stat.ino
}

function attributes(path: string) {
  return lstatSync(path, { bigint: true, throwIfNoEntry: false })
}

function canonical(path: string) {
  return realpathSync.native(path)
}

function safeDirectory(path: string) {
  const stat = attributes(path)
  check(stat && stat.isDirectory() && canonical(path) === path, folderChanged, 409)
  return stat
}

export function connectRoot(data: string, id: string, requested?: string): Root {
  check(process.platform === 'darwin' || process.platform === 'linux', 'Project access requires macOS or Linux.')
  const dataDir = canonical(data)
  const scratch = requested === undefined
  let path: string
  if (scratch) {
    const projects = join(dataDir, 'projects')
    if (!attributes(projects)) mkdirSync(projects, { mode: 0o700 })
    safeDirectory(projects)
    path = join(projects, id)
    mkdirSync(path, { mode: 0o700 })
  } else {
    check(
      typeof requested === 'string' &&
        isAbsolute(requested) &&
        requested.length <= 2048 &&
        !/[\p{Cc}\p{Bidi_Control}]/u.test(requested) &&
        !requested.split(sep).includes('..'),
      'Choose an absolute path to a local project folder.',
    )
    const absolute = resolve(requested)
    path = canonical(absolute)
    // macOS exposes /var and /tmp through system-level aliases.
    const expected =
      process.platform === 'darwin' && /^\/(var|tmp)(?:\/|$)/.test(absolute) ? '/private' + absolute : absolute
    const roots = [
      parse(path).root,
      canonical(homedir()),
      canonical(tmpdir()),
      '/home',
      '/Users',
      '/private',
      '/private/var',
    ]
    check(
      expected === path &&
        !roots.includes(path) &&
        !within(path, dataDir) &&
        !/^\/(?:etc|usr|proc|dev|sys|System|Applications|Library|Windows|private\/etc)(?:\/|$)/i.test(path) &&
        !path
          .split(sep)
          .some((part) =>
            /^\.(?:ssh|gnupg|aws|azure|kube|config|codex|claude|git|npm|docker|secrets?|password-store)$/i.test(
              part,
            ),
          ),
      'Choose a specific project folder outside private, system or linked locations.',
    )
  }
  return { path, identity: identity(safeDirectory(path)), dataDir, scratch }
}

export function verifyRoot(root: Root) {
  check(identity(safeDirectory(root.path)) === root.identity, folderChanged, 409)
}

function visible(name: string) {
  return (
    Boolean(name) &&
    !name.startsWith('.') &&
    name.trim() === name &&
    !name.endsWith('.') &&
    Buffer.byteLength(name) <= 200 &&
    !/[\\/:*?"<>|%\p{Cc}\p{Bidi_Control}]/u.test(name) &&
    !sensitive.test(name) &&
    !skipped.has(name.toLowerCase()) &&
    !/^(?:auth|settings\.local|kube|gcloud|firebase-adminsdk.*)\.json$/i.test(name)
  )
}

function eligible(path: string) {
  const parts = path.split('/')
  return (
    parts.length <= 10 &&
    Buffer.byteLength(path) <= 512 &&
    parts.every(visible) &&
    (extensions.has(extname(path).slice(1).toLowerCase()) || filenames.has(basename(path).toLowerCase()))
  )
}

export function paths(input: string[]) {
  check(Array.isArray(input) && input.length <= PROJECT_LIMITS.files, tooLarge)
  const names: string[] = []
  for (const path of input) {
    check(typeof path === 'string' && eligible(path), unsafe)
    const key = path.normalize('NFC').toLowerCase()
    check(
      !names.some((name) => within(key, name) || within(name, key)),
      'Each proposed file needs its own distinct path.',
    )
    names.push(key)
  }
}

export function validText(text: string) {
  check(typeof text === 'string' && Buffer.byteLength(text) <= PROJECT_LIMITS.bytes, tooLarge)
  check(
    !/\p{Cs}/u.test(text) && !dangerousText.test(text) && !secretPatterns.some((pattern) => pattern.test(text)),
    'This file may contain private credentials, hidden controls or binary data. Choose a different source file.',
  )
}

export function total(bytes: number) {
  check(bytes <= PROJECT_LIMITS.bytes, tooLarge)
}

function fullPath(root: Root, path: string) {
  const full = join(root.path, path)
  check(eligible(path) && within(full, root.path) && (root.scratch || !within(full, root.dataDir)), unsafe)
  return full
}

// Verify each existing ancestor. Never use recursive mkdir on an untrusted path.
function parents(root: Root, path: string, created?: string[]) {
  let current = root.path
  for (const part of path.split('/').slice(0, -1)) {
    current = join(current, part)
    if (!attributes(current)) {
      if (!created) return false
      safeDirectory(dirname(current))
      mkdirSync(current, { mode: 0o700 })
      created.push(current)
    }
    safeDirectory(current)
  }
  return true
}

export function newPath(root: Root, path: string) {
  const full = fullPath(root, path)
  verifyRoot(root)
  check(
    !parents(root, path) || !attributes(full),
    'A file already exists at a proposed new path. Select it before requesting an edit.',
    409,
  )
}

// Darwin's O_NOFOLLOW_ANY rejects links anywhere in the path. On Linux, pin
// each ancestor with a directory descriptor before opening its child.
function openFile(root: Root, path: string, flags: number) {
  const full = fullPath(root, path)
  verifyRoot(root)
  check(parents(root, path), stale, 409)
  if (process.platform === 'darwin') {
    const noFollowAny = 0x20000000 // Darwin sys/fcntl.h (not exported by node:fs)
    return openSync(full, flags | noFollowAny | constants.O_NONBLOCK, 0o600)
  }
  check(process.platform === 'linux', 'Project access requires macOS or Linux.')
  const directoryFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY
  let parent = openSync(root.path, directoryFlags)
  try {
    check(identity(fstatSync(parent, { bigint: true })) === root.identity, folderChanged, 409)
    const parts = path.split('/')
    for (const part of parts.slice(0, -1)) {
      const next = openSync('/proc/self/fd/' + parent + '/' + part, directoryFlags)
      closeSync(parent)
      parent = next
    }
    return openSync(
      '/proc/self/fd/' + parent + '/' + parts.at(-1),
      flags | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      0o600,
    )
  } finally {
    closeSync(parent)
  }
}

function verifyHandle(root: Root, path: string, fd: number) {
  const stat = fstatSync(fd, { bigint: true })
  const full = fullPath(root, path)
  const file = attributes(full)
  check(
    stat.isFile() &&
      stat.nlink === 1n &&
      file?.isFile() &&
      identity(file) === identity(stat) &&
      canonical(full) === full &&
      stat.dev === safeDirectory(root.path).dev,
    unsafe,
    409,
  )
  return stat
}

function readHandle(root: Root, path: string, fd: number) {
  const stat = verifyHandle(root, path, fd)
  total(Number(stat.size))
  const bytes = Buffer.alloc(Number(stat.size))
  let offset = 0
  while (offset < bytes.length) {
    const count = readSync(fd, bytes, offset, bytes.length - offset, offset)
    check(count, stale, 409)
    offset += count
  }
  const after = fstatSync(fd, { bigint: true })
  check(stat.size === after.size && stat.ctimeNs === after.ctimeNs, stale, 409)
  let content: string
  try {
    content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new AppError('Only UTF-8 source files are supported.')
  }
  validText(content)
  const stamp: Stamp = {
    identity: identity(stat),
    hash: createHash('sha256').update(bytes).digest('hex'),
    modified: String(stat.mtimeNs),
  }
  return { content, stamp }
}

export function read(root: Root, path: string) {
  const full = fullPath(root, path)
  check(parents(root, path) && attributes(full)?.isFile(), unsafe, 409)
  const fd = openFile(root, path, constants.O_RDONLY)
  try {
    return readHandle(root, path, fd)
  } finally {
    closeSync(fd)
  }
}

export function listing(root: Root): ProjectListing {
  verifyRoot(root)
  const queue = ['']
  const files: ProjectListing['files'] = []
  let remaining = 8 * 1024 * 1024
  let entries = 0
  let truncated = false
  const until = performance.now() + 350
  scan: while (queue.length) {
    const current = queue.shift()!
    const parent = join(root.path, current)
    let dir
    try {
      safeDirectory(parent)
      dir = opendirSync(parent)
    } catch {
      check(current, folderChanged, 409)
      truncated = true
      continue
    }
    try {
      for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
        if (++entries > 2500 || files.length >= 800 || remaining <= 0 || performance.now() > until) {
          truncated = true
          break scan
        }
        if (!visible(entry.name) || entry.isSymbolicLink()) continue
        const path = current ? current + '/' + entry.name : entry.name
        const full = join(root.path, path)
        if (!root.scratch && within(full, root.dataDir)) continue
        if (entry.isDirectory()) {
          if (path.split('/').length < 10) queue.push(path)
          else truncated = true
        } else if (entry.isFile() && eligible(path)) {
          try {
            const meta = attributes(full)
            if (!meta?.isFile() || meta.nlink > 1n) continue
            const size = Number(meta.size)
            if (size > PROJECT_LIMITS.bytes || size > remaining) {
              truncated = true
              continue
            }
            remaining -= size
            const { content } = read(root, path)
            files.push({ path, bytes: Buffer.byteLength(content) })
          } catch {
            /* Private, unreadable or non-text file. */
          }
        }
      }
    } finally {
      dir.closeSync()
    }
  }
  verifyRoot(root)
  return { files: files.sort((a, b) => a.path.localeCompare(b.path)), truncated }
}

function write(fd: number, content: string) {
  const bytes = Buffer.from(content)
  let offset = 0
  while (offset < bytes.length) {
    const n = writeSync(fd, bytes, offset, bytes.length - offset, offset)
    check(n, 'An approved file could not be written.', 409)
    offset += n
  }
  ftruncateSync(fd, bytes.length)
  fsyncSync(fd)
}

interface Prepared {
  change: PlannedFile
  fd: number
  original: string
  started: boolean
  written?: boolean
}

function checkedBefore(root: Root, item: Prepared) {
  const { change, fd } = item
  const { stamp, content } = readHandle(root, change.path, fd)
  const before = change.before
  if (before)
    check(
      stamp.hash === before.hash && stamp.identity === before.identity && stamp.modified === before.modified,
      stale,
      409,
    )
  else check(!content.length, stale, 409)
  return content
}

/** Open and re-check every approved target before editing any existing bytes. */
export function apply(root: Root, changes: PlannedFile[], finish: () => void) {
  const prepared: Prepared[] = []
  const created: string[] = []
  try {
    verifyRoot(root)
    for (const change of changes) {
      if (!change.before) {
        newPath(root, change.path)
        continue
      }
      const full = fullPath(root, change.path)
      check(parents(root, change.path) && attributes(full)?.isFile(), stale, 409)
      const fd = openFile(root, change.path, constants.O_RDWR)
      const item = { change, fd, original: '', started: false }
      prepared.push(item)
      item.original = checkedBefore(root, item)
    }
    for (const change of changes) {
      if (change.before) continue
      parents(root, change.path, created)
      const fd = openFile(root, change.path, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL)
      prepared.push({ change, fd, original: '', started: false })
    }
    for (const item of prepared) {
      verifyRoot(root)
      checkedBefore(root, item)
      item.started = true
      write(item.fd, item.change.content)
      item.written = true
    }
    for (const { fd, change } of prepared) {
      const { content } = readHandle(root, change.path, fd)
      check(content === change.content, stale, 409)
    }
    finish()
  } catch (error) {
    let complete = true
    for (const item of prepared.reverse()) {
      try {
        if (item.change.before && !item.started) continue
        verifyRoot(root)
        verifyHandle(root, item.change.path, item.fd)
        // A racing editor may have saved after us. Preserve its data in that case.
        if (item.written || !item.started) {
          const { content } = readHandle(root, item.change.path, item.fd)
          check(content === (item.written ? item.change.content : ''), stale, 409)
        }
        if (item.change.before) write(item.fd, item.original)
        else unlinkSync(fullPath(root, item.change.path))
      } catch {
        complete = false
      }
    }
    for (const dir of created.reverse()) {
      try {
        safeDirectory(dir)
        rmdirSync(dir)
      } catch {
        complete = false
      }
    }
    if (!complete)
      throw new AppError('The project changed during approval. Check your files before continuing.', 409)
    throw error
  } finally {
    for (const { fd } of prepared) closeSync(fd)
  }
}
