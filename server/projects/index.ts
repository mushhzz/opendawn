import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { FILE_HEADERS_ONLY, formatPatch, structuredPatch } from 'diff'
import type {
  ProjectChange,
  ProjectContext,
  ProjectInfo,
  ProjectInput,
  ProjectListing,
  ProjectProposal,
} from '../../shared/projects.ts'
import { AppError, type Store } from '../store.ts'
import {
  apply,
  check,
  connectRoot,
  filesystem,
  listing,
  newPath,
  paths,
  read,
  total,
  validText,
  verifyRoot,
  type PlannedFile,
  type Root,
} from './files.ts'

interface Connection {
  info: ProjectInfo
  root: Root
}

function diff(path: string, previous: string, change: PlannedFile): ProjectChange {
  const operation = change.before ? 'edit' : 'add'
  const patch = structuredPatch(
    change.before ? 'a/' + path : '/dev/null',
    'b/' + path,
    previous,
    change.content,
    undefined,
    undefined,
    { context: 3, timeout: 80, maxEditLength: 4000 },
  )
  check(patch, 'This change is too large to compare. Request a smaller edit.')
  let additions = 0
  let deletions = 0
  for (const hunk of patch.hunks)
    for (const line of hunk.lines) {
      if (line.startsWith('+')) additions++
      else if (line.startsWith('-')) deletions++
    }
  return { path, operation, patch: formatPatch(patch, FILE_HEADERS_ONLY), additions, deletions }
}

function snapshot(connection: Connection, selected: string[]): ProjectContext {
  const { info, root } = connection
  paths(selected)
  verifyRoot(root)
  let bytes = 0
  const files = selected.map((path) => {
    const { content, stamp } = read(root, path)
    bytes += Buffer.byteLength(content)
    total(bytes)
    return { path, content, sha256: stamp.hash }
  })
  return { channel: info.channel, projectId: info.id, files }
}

/** Only a user decision writes files. Model outputs are untrusted proposals. */
export class Projects {
  readonly #store: Store

  constructor(store: Store) {
    this.#store = store
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS project_links (
        channel TEXT PRIMARY KEY,
        info TEXT NOT NULL CHECK(json_valid(info)),
        root TEXT NOT NULL CHECK(json_valid(root))
      );
      CREATE TABLE IF NOT EXISTS project_reviews (
        id TEXT PRIMARY KEY,
        channel TEXT NOT NULL REFERENCES project_links(channel) ON DELETE CASCADE,
        message TEXT,
        review TEXT NOT NULL CHECK(json_valid(review)),
        plan TEXT CHECK(plan IS NULL OR json_valid(plan))
      );
      CREATE INDEX IF NOT EXISTS project_reviews_channel ON project_reviews(channel);
      CREATE INDEX IF NOT EXISTS project_reviews_message ON project_reviews(message);
      CREATE TRIGGER IF NOT EXISTS project_unlink AFTER DELETE ON items WHEN OLD.kind='channels' BEGIN
        DELETE FROM project_links WHERE channel=OLD.id;
      END;
      CREATE TRIGGER IF NOT EXISTS project_forget_review AFTER DELETE ON items WHEN OLD.kind='messages' BEGIN
        DELETE FROM project_reviews WHERE message=OLD.id;
      END;
    `)
  }

  #need(channel: string): Connection {
    const row = this.#store.db.prepare('SELECT info, root FROM project_links WHERE channel=?').get(channel)
    check(row, 'Connect a project folder to this coding session first.', 404)
    return { info: JSON.parse(String(row.info)), root: JSON.parse(String(row.root)) }
  }

  get(channel: string): ProjectInfo | undefined {
    const row = this.#store.db.prepare('SELECT info FROM project_links WHERE channel=?').get(channel)
    return row ? JSON.parse(String(row.info)) : undefined
  }

  list(): ProjectInfo[] {
    return this.#store.db
      .prepare('SELECT info FROM project_links ORDER BY rowid')
      .all()
      .map((row) => JSON.parse(String(row.info)))
  }

  connect(channel: string, absolutePath?: string): ProjectInfo {
    return filesystem(() =>
      this.#store.atomic(() => {
        const session = this.#store.need('channels', channel)
        check(session.kind === 'session', 'Choose a coding session.')
        check(!this.get(channel), 'Disconnect the existing project before connecting another.', 409)
        const id = randomUUID()
        const root = connectRoot(this.#store.dir, id, absolutePath)
        const now = Date.now()
        const info: ProjectInfo = {
          id,
          channel,
          path: root.path,
          name: root.scratch ? 'Scratch project' : basename(root.path),
          scratch: root.scratch,
          selected: [],
          createdAt: now,
          updatedAt: now,
        }
        this.#store.db
          .prepare('INSERT INTO project_links VALUES(?,?,?)')
          .run(channel, JSON.stringify(info), JSON.stringify(root))
        this.#store.touch()
        return info
      }),
    )
  }

  disconnect(channel: string): void {
    this.#store.db.prepare('DELETE FROM project_links WHERE channel=?').run(channel)
    this.#store.touch()
  }

  files(channel: string): ProjectListing {
    return filesystem(() => listing(this.#need(channel).root))
  }

  select(channel: string, selected: string[]): ProjectInfo {
    return filesystem(() =>
      this.#store.atomic(() => {
        const connection = this.#need(channel)
        snapshot(connection, selected)
        const info = { ...connection.info, selected: [...selected], updatedAt: Date.now() }
        this.#store.db
          .prepare('UPDATE project_links SET info=? WHERE channel=?')
          .run(JSON.stringify(info), channel)
        this.#store.touch()
        return info
      }),
    )
  }

  context(channel: string): ProjectContext {
    const connection = this.#need(channel)
    return filesystem(() => snapshot(connection, connection.info.selected))
  }

  propose(channel: string, context: ProjectContext, input: ProjectInput, message?: string): ProjectProposal {
    return filesystem(() =>
      this.#store.atomic(() => {
        const connection = this.#need(channel)
        const { info, root } = connection
        if (message !== undefined)
          check(
            this.#store.get('messages', message)?.channel === channel,
            'The proposal message is unavailable in this session.',
            409,
          )
        check(
          context?.channel === channel &&
            context.projectId === info.id &&
            Array.isArray(context.files) &&
            context.files.length === info.selected.length &&
            context.files.every((f, i) => f.path === info.selected[i]),
          'Project selection changed while the model was working. Retry with the current selection.',
          409,
        )
        const fresh = snapshot(connection, info.selected)
        check(
          fresh.files.every(
            (file, i) => file.sha256 === context.files[i].sha256 && file.content === context.files[i].content,
          ),
          'A selected file changed while the model was working. Refresh and try again.',
          409,
        )
        check(Array.isArray(input?.files) && input.files.length, 'The model did not propose any file changes.')
        paths(input.files.map((file) => file?.path))
        const plan: PlannedFile[] = []
        const changes: ProjectChange[] = []
        let size = 0
        for (const { path, content } of input.files) {
          validText(content)
          size += Buffer.byteLength(content)
          total(size)
          const selected = context.files.find((file) => file.path === path)
          let change: PlannedFile
          if (selected) {
            const current = read(root, path)
            check(
              current.stamp.hash === selected.sha256 && current.content === selected.content,
              'A selected file changed while the model was working. Refresh and try again.',
              409,
            )
            if (current.content === content) continue
            change = { path, content, before: current.stamp }
          } else {
            newPath(root, path)
            change = { path, content }
          }
          plan.push(change)
          changes.push(diff(path, selected?.content || '', change))
        }
        check(changes.length, 'The proposed files are identical to the current files.')
        const summary = typeof input.summary === 'string' ? input.summary.slice(0, 300).trim() : ''
        validText(summary)
        const now = Date.now()
        const review: ProjectProposal = {
          id: randomUUID(),
          channel,
          message,
          createdAt: now,
          updatedAt: now,
          state: 'pending',
          summary: summary || 'Proposed file changes',
          changes,
        }
        this.#store.db
          .prepare('INSERT INTO project_reviews VALUES(?,?,?,?,?)')
          .run(review.id, channel, message ?? null, JSON.stringify(review), JSON.stringify(plan))
        this.#store.touch()
        return review
      }),
    )
  }

  reviews(channel?: string): ProjectProposal[] {
    const query = this.#store.db.prepare(
      'SELECT review FROM project_reviews ' +
        (channel === undefined ? '' : 'WHERE channel=? ') +
        'ORDER BY rowid DESC',
    )
    return query.all(...(channel === undefined ? [] : [channel])).map((row) => JSON.parse(String(row.review)))
  }

  /** Omitted files are rejected. An empty selection rejects the entire proposal. */
  decide(channel: string, proposalId: string, acceptedPaths: string[]): ProjectProposal {
    return filesystem(() =>
      this.#store.atomic(() => {
        const { info, root } = this.#need(channel)
        const row = this.#store.db
          .prepare('SELECT review, plan FROM project_reviews WHERE channel=? AND id=?')
          .get(channel, proposalId)
        check(row, 'This proposal is unavailable in this session.', 404)
        const review: ProjectProposal = JSON.parse(String(row.review))
        check(review.state === 'pending' && row.plan, 'This proposal was already resolved.', 409)
        paths(acceptedPaths)
        const all: PlannedFile[] = JSON.parse(String(row.plan))
        const selected = all.filter((change) => acceptedPaths.includes(change.path))
        check(selected.length === acceptedPaths.length, 'Select only files included in this proposal.')
        check(
          selected.every((change) => !change.before || info.selected.includes(change.path)),
          'A proposed source file was removed from this session. Select it again or reject the proposal.',
          409,
        )
        const result: ProjectProposal = {
          ...review,
          updatedAt: Date.now(),
          state: !selected.length ? 'rejected' : selected.length === all.length ? 'accepted' : 'partial',
          changes: review.changes.map((change) => ({ ...change, accepted: acceptedPaths.includes(change.path) })),
        }
        const finish = () => {
          const saved = this.#store.db
            .prepare(
              'UPDATE project_reviews SET review=?, plan=NULL WHERE id=? AND channel=? AND plan IS NOT NULL',
            )
            .run(JSON.stringify(result), proposalId, channel)
          if (!saved.changes) throw new AppError('This proposal was already resolved.', 409)
          this.#store.touch()
        }
        if (selected.length) apply(root, selected, finish)
        else finish()
        return result
      }),
    )
  }
}
