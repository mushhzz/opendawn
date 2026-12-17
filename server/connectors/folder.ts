import { createHash, randomUUID } from 'node:crypto'
import { accessSync, constants, lstatSync, mkdirSync, realpathSync, statSync } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join, parse, resolve, sep } from 'node:path'
import type {
  ActionResult,
  Connector,
  ConnectorAction,
  SearchResult,
  SourceItem,
  SourceKind,
} from '../../shared/connectors.ts'
import { FOLDER_EXTENSIONS, safeFilename } from './actions.ts'
import { BINARY_EXTENSIONS, SourceParser } from './parser.ts'
import { basicItem, check, clip, compact, ConnectorError, matches, singleLine, snippet } from './common.ts'
import { parseMessage } from './mail.ts'
import type { DisplayMail } from './mail-view.ts'
import type { ConnectionStore } from './storage.ts'
import { bounds, inRange, mailSlice, searchOptions, type Search } from './time.ts'

const TEXT_LIMIT = 1024 * 1024
const BINARY_LIMIT = 8 * TEXT_LIMIT
const SCAN_BYTES = 24 * TEXT_LIMIT
const SKIP = new Set(['node_modules', 'vendor', 'dist', 'target', 'build', '__pycache__'])

function extension(path: string): string {
  return extname(path).toLowerCase()
}

function sourceKind(path: string): SourceKind | undefined {
  const ext = extension(path)
  if (!FOLDER_EXTENSIONS.includes(ext) && !BINARY_EXTENSIONS.includes(ext)) return undefined
  return ext === '.eml' ? 'mail' : ext === '.ics' ? 'event' : 'file'
}

function visible(path: string): boolean {
  return path.length > 0 && !path.startsWith('.') && !SKIP.has(path) && !/[\p{Cc}\p{Bidi_Control}]/u.test(path)
}

function canonical(path: string): string {
  try {
    const absolute = realpathSync(path)
    check(statSync(absolute).isDirectory(), 'Select a folder.')
    accessSync(absolute, constants.R_OK | constants.X_OK)
    return absolute
  } catch {
    throw new ConnectorError('Cannot open this folder. Check its path and permissions.', 'missing')
  }
}

export function ensureFolder(path: string) {
  try {
    mkdirSync(path, { recursive: true, mode: 0o700 })
    if (lstatSync(path).isDirectory()) return
  } catch {
    /* Keep local paths and filesystem details out of the HTTP response. */
  }
  throw new ConnectorError('Check that the built-in folder is accessible and is not a symbolic link.', 'denied')
}

export class Folders {
  readonly #store: ConnectionStore
  readonly #data: string
  readonly inboxPath: string
  readonly examplesPath: string

  constructor(store: ConnectionStore, dataDir: string) {
    this.#store = store
    ensureFolder(dataDir)
    this.#data = canonical(dataDir)
    this.inboxPath = join(this.#data, 'inbox')
    this.examplesPath = join(this.#data, 'examples')
  }

  connect(input: string): Connector {
    const value = singleLine(input, 2048, 'folder path')
    const expanded = value.startsWith('~/') ? join(homedir(), value.slice(2)) : value
    check(isAbsolute(expanded), 'Enter an absolute folder path.')
    const path = canonical(expanded)
    const builtin = path === this.inboxPath ? 'inbox' : path === this.examplesPath ? 'examples' : undefined
    check(
      path !== parse(path).root && (builtin || (path !== this.#data && !path.startsWith(this.#data + sep))),
      'Choose a source folder outside the app data directory.',
      'denied',
    )
    const exists = this.#store.list().find((item) => item.kind === 'folder' && item.path === path)
    if (exists) {
      this.#trusted(exists)
      return exists
    }
    const stat = statSync(path, { bigint: true })
    const name = builtin === 'inbox' ? 'Local inbox' : builtin === 'examples' ? 'Examples' : basename(path)
    const connector: Connector = {
      id: randomUUID(),
      kind: 'folder',
      path,
      name,
      builtin,
      createdAt: new Date().toISOString(),
      sources: ['file', 'mail', 'event'],
      actions: ['create_file'],
    }
    return this.#store.insert(connector, { kind: 'folder', device: String(stat.dev), inode: String(stat.ino) })
  }

  #trusted(connector: Connector): string {
    const path = connector.path!
    const identity = this.#store.secret(connector, 'folder')
    check(canonical(path) === path, 'The folder moved. Reconnect it to continue.', 'denied')
    const stat = lstatSync(path, { bigint: true })
    check(
      stat.isDirectory() && String(stat.dev) === identity.device && String(stat.ino) === identity.inode,
      'The folder changed. Reconnect it to continue.',
      'denied',
    )
    return path
  }

  #resolve(root: string, relative: string): string {
    const full = resolve(root, relative)
    check(
      relative.split(sep).every(visible) &&
        full.startsWith(root + sep) &&
        (root.startsWith(this.#data + sep) || (full !== this.#data && !full.startsWith(this.#data + sep))),
      'This item is outside the connected source.',
      'denied',
    )
    return full
  }

  async #read(root: string, path: string, budget: number) {
    const full = this.#resolve(root, path)
    check((await realpath(full)) === full, 'Linked files are unavailable.', 'denied')
    const fd = await open(full, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
    try {
      const stat = await fd.stat()
      const current = await lstat(full)
      check(
        stat.isFile() &&
          stat.nlink === 1 &&
          current.dev === stat.dev &&
          current.ino === stat.ino &&
          (await realpath(full)) === full,
        'Only regular files can be read.',
        'denied',
      )
      const large = extension(path) === '.eml' || BINARY_EXTENSIONS.includes(extension(path))
      check(
        stat.size <= Math.min(large ? BINARY_LIMIT : TEXT_LIMIT, budget),
        'File exceeds the size limit.',
        'oversize',
      )
      const data = Buffer.alloc(stat.size)
      let offset = 0
      while (offset < data.length) {
        const { bytesRead } = await fd.read(data, offset, data.length - offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      return { data: data.subarray(0, offset), modified: stat.mtime.toISOString() }
    } finally {
      await fd.close()
    }
  }

  async #text(
    connector: Connector,
    path: string,
    data: Buffer,
    modified: string,
    parser: SourceParser,
    signal?: AbortSignal,
    display?: DisplayMail,
  ): Promise<SourceItem> {
    if (sourceKind(path) === 'mail') {
      return { ...basicItem(connector, 'mail', path), path, ...(await parseMessage(data, modified, { display })) }
    }
    if (BINARY_EXTENSIONS.includes(extension(path))) {
      const body = await parser.read({ type: extension(path) === '.pdf' ? 'pdf' : 'office', data }, signal)
      return {
        ...basicItem(connector, 'file', path),
        path,
        date: modified,
        title: basename(path),
        snippet: snippet(body),
        body,
      }
    }
    const body = new TextDecoder('utf-8', { fatal: true }).decode(data)
    check(!body.includes('\0'), 'Binary data is unsupported.')
    const heading = /^(?:#|\*) +(.+?)\s*$/m.exec(body)?.[1]
    return {
      ...basicItem(connector, 'file', path),
      path,
      date: modified,
      title: clip(compact(heading || basename(path)), 512),
      snippet: snippet(heading ? body.replace(heading, '').replace(/^#+\s*/, '') : body),
      body,
    }
  }

  async search(connector: Connector, search: Search): Promise<SearchResult> {
    if (search.mailKey) {
      // Local .eml files must be parsed even for a snippet. Use the same
      // signed-path and file checks as opening a citation, then drop the body.
      const item = await this.detail(connector, 'mail', search.mailKey, search.signal)
      delete item.body
      return { items: inRange(item, search) ? [item] : [], errors: [], truncated: false }
    }
    const root = this.#trusted(connector)
    const queue = ['']
    const parser = new SourceParser()
    const items: SourceItem[] = []
    const mail: { path: string; position: string; size: number }[] = []
    const { signal, ...options } = search
    let remaining = SCAN_BYTES
    let entries = 0
    let invalid = 0
    let truncated = false
    try {
      scan: while (queue.length) {
        signal?.throwIfAborted()
        const directory = queue.shift()!
        const full = directory ? this.#resolve(root, directory) : root
        if ((await realpath(full).catch(() => '')) !== full) {
          invalid++
          continue
        }
        const files = await opendir(full).catch(() => null)
        if (!files) {
          invalid++
          continue
        }
        for await (const file of files) {
          signal?.throwIfAborted()
          if (++entries > 4_000 || remaining <= 0 || items.length >= 2_000) {
            truncated = true
            break scan
          }
          if (!visible(file.name) || file.isSymbolicLink()) continue
          const path = join(directory, file.name)
          if (join(root, path) === this.#data) continue
          if (file.isDirectory()) {
            if (path.split(sep).length <= 8) queue.push(path)
            else truncated = true
            continue
          }
          const kind = sourceKind(path)
          if (!file.isFile() || !kind || (search.kind && search.kind !== kind)) continue
          try {
            if (search.mailPage) {
              // New imports can have old Date headers or preserved mtimes. Visit by
              // filesystem change time, breaking ties without storing the path.
              const stat = await lstat(this.#resolve(root, path), { bigint: true })
              if (!stat.isFile() || stat.nlink !== 1n) continue
              if (stat.size > BINARY_LIMIT) {
                truncated = true
                continue
              }
              const position =
                String(stat.ctimeNs).padStart(24, '0') + '-' + createHash('sha256').update(path).digest('hex')
              if (!search.mailPage.cursor || position < search.mailPage.cursor)
                mail.push({ path, position, size: Number(stat.size) })
              continue
            }
            const { data, modified } = await this.#read(root, path, remaining)
            remaining -= data.length
            if (kind === 'event') {
              const result = await parser.read(
                { type: 'calendar', connector, path, search: options, text: data.toString('utf8') },
                signal,
              )
              if (result.invalid) invalid++
              if (result.truncated) truncated = true
              items.push(...result.items)
            } else {
              if (kind === 'file') {
                const { from, until } = bounds(search, kind)
                const date = Date.parse(modified)
                if ((from !== undefined && date < from) || (until !== undefined && date >= until)) continue
              }
              const item = await this.#text(connector, path, data, modified, parser, signal)
              if (inRange(item, search) && matches(search.query, item)) {
                delete item.body
                items.push(item)
              }
            }
          } catch (error) {
            signal?.throwIfAborted()
            if (error instanceof ConnectorError && error.code === 'oversize') truncated = true
            else invalid++
          }
        }
      }
      let mailPage: SearchResult['mailPage']
      if (search.mailPage) {
        mail.sort((a, b) => (a.position > b.position ? -1 : a.position < b.position ? 1 : 0))
        const { rows, head, stopped } = mailSlice(search, mail.slice(0, search.limit), (row) => row.position)
        let consumed = 0
        for (const row of rows) {
          signal?.throwIfAborted()
          if (row.size > remaining) break
          try {
            const { data, modified } = await this.#read(root, row.path, remaining)
            remaining -= data.length
            const item = await this.#text(connector, row.path, data, modified, parser, signal)
            if (inRange(item, search)) {
              delete item.body
              items.push(item)
            }
          } catch {
            signal?.throwIfAborted()
            invalid++
          }
          consumed++
        }
        const more = consumed < rows.length || (!stopped && mail.length > search.limit)
        mailPage = { head, next: more ? rows[consumed - 1]?.position : undefined, limited: truncated }
        truncated ||= more
      }
      this.#trusted(connector)
      return {
        items,
        truncated,
        ...(mailPage && { mailPage }),
        errors: invalid
          ? [
              {
                connectorId: connector.id,
                message: invalid + ' ' + (invalid === 1 ? 'item could' : 'items could') + ' not be read.',
              },
            ]
          : [],
      }
    } finally {
      parser.close()
    }
  }

  async detail(
    connector: Connector,
    kind: SourceKind,
    key: string,
    signal?: AbortSignal,
    display?: DisplayMail,
  ): Promise<SourceItem> {
    const root = this.#trusted(connector)
    const [path, , timeZone] = kind === 'event' ? JSON.parse(key) : [key]
    check(sourceKind(path) === kind, 'The file type changed.', 'missing')
    const parser = new SourceParser()
    try {
      signal?.throwIfAborted()
      const { data, modified } = await this.#read(root, path, BINARY_LIMIT)
      let result: SourceItem
      if (kind === 'event') {
        const search = searchOptions('', { timeZone }, false)
        const match = await parser.read(
          { type: 'calendar', text: data.toString('utf8'), path, connector, search, detail: key },
          signal,
        )
        const item = match.items[0]
        check(item, 'The event changed or was removed.', 'missing')
        result = item
      } else {
        result = await this.#text(connector, path, data, modified, parser, signal, display)
        if (result.body) result.body = clip(result.body, 128 * 1024)
      }
      signal?.throwIfAborted()
      this.#trusted(connector)
      return result
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof ConnectorError) throw error
      throw new ConnectorError('Cannot read this file. Check its location and permissions.', 'missing')
    } finally {
      parser.close()
    }
  }

  async create(
    connector: Connector,
    action: Extract<ConnectorAction, { type: 'create_file' }>,
  ): Promise<ActionResult> {
    const root = this.#trusted(connector)
    const filename = safeFilename(action.filename)
    const path = this.#resolve(root, filename)
    try {
      const file = await open(path, 'wx', 0o600)
      try {
        this.#trusted(connector)
        const actual = await file.stat()
        const current = await lstat(path)
        check(
          actual.isFile() &&
            actual.nlink === 1 &&
            current.dev === actual.dev &&
            current.ino === actual.ino &&
            (await realpath(path)) === path,
          'The destination changed. No content was written.',
          'denied',
        )
        await file.writeFile(action.content, 'utf8')
        await file.sync()
      } finally {
        await file.close()
      }
      return { message: 'Created ' + filename + ' in ' + connector.name + '.' }
    } catch (error) {
      if (error instanceof ConnectorError) throw error
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new ConnectorError('A file with this name already exists. Choose a different name.', 'duplicate')
      }
      throw new ConnectorError(
        'Could not save the file. Check write permissions and available disk space.',
        'denied',
      )
    }
  }
}
