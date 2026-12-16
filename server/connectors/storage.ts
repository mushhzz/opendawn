import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type {
  Connector,
  ConnectorProposal,
  GmailInboxProposal,
  SourceItem,
  SourceKind,
  WorkAccess,
} from '../../shared/connectors.ts'
import { check, ConnectorError } from './common.ts'

interface Row {
  id: string
  config: string
  protected: string
}

/** OAuth metadata lives in the same authenticated envelope as the work access token. */
export interface WorkOAuthSecret {
  clientId: string
  subject: string
  access?: WorkAccess
  send?: boolean
  refreshToken?: string
  expires?: number
  refreshExpires?: number
}

type WorkCredential =
  | { kind: 'github'; token?: string; repo: string; repoId: number }
  | { kind: 'slack'; token: string; channel: string; origin: string; sharedTeams?: string }
  | { kind: 'notion'; token: string; page: string }
  | { kind: 'hubspot'; token: string; portal: string; object: '0-2' | '0-3'; id: string }
  | { kind: 'calendly'; token: string; user: string; email: string }

export type Secret =
  | (WorkCredential & { oauth?: WorkOAuthSecret })
  | {
      kind: 'microsoft'
      clientId: string
      tenant: string
      sub: string
      accessToken: string
      refreshToken: string
      expires: number
    }
  | { kind: 'apple' }
  | { kind: 'google'; sub: string; accessToken: string; refreshToken: string; expires: number }
  | import('./mcp-config.ts').McpConfig
  | { kind: 'folder'; device: string; inode: string }

function keyFile(dataDir: string): Buffer {
  if (process.env.OPENDAWN_CONNECTORS_KEY) {
    const key = Buffer.from(process.env.OPENDAWN_CONNECTORS_KEY, 'base64')
    check(key.length === 32, 'OPENDAWN_CONNECTORS_KEY must be a base64-encoded 32-byte key.')
    return key
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const path = join(dataDir, '.connectors.key')
  try {
    writeFileSync(path, randomBytes(32), { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
      throw new ConnectorError('Cannot create the connector key file.')
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    check(stat.isFile() && stat.size === 32 && stat.nlink === 1, 'Invalid connector key file.')
    check(
      process.platform === 'win32' || (stat.mode & 0o077) === 0,
      'Set the connector key file permissions to 0600.',
    )
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** SQLite contains public configuration and authenticated, separately keyed credential envelopes. */
export class ConnectionStore {
  readonly #key: Buffer
  readonly #db: DatabaseSync
  constructor(db: DatabaseSync, dataDir: string) {
    this.#db = db
    this.#key = keyFile(dataDir)
    db.exec(`
      CREATE TABLE IF NOT EXISTS opendawn_connector (
        id TEXT PRIMARY KEY,
        config TEXT NOT NULL,
        protected TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS opendawn_connector_execution (
        proposal_id TEXT PRIMARY KEY,
        approval_id TEXT UNIQUE NOT NULL,
        started TEXT NOT NULL,
        state TEXT NOT NULL
      ) STRICT;
    `)
  }

  list(): Connector[] {
    return this.#db
      .prepare('SELECT config FROM opendawn_connector ORDER BY rowid')
      .all()
      .map((row) => JSON.parse(row.config as string) as Connector)
  }

  get(id: string): Connector {
    check(typeof id === 'string', 'Choose a connection.')
    const row = this.#db.prepare('SELECT config FROM opendawn_connector WHERE id = ?').get(id)
    check(row, 'This connection is no longer available.', 'missing')
    return JSON.parse(row.config as string) as Connector
  }

  #seal(config: string, secret: Secret): string {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv)
    cipher.setAAD(Buffer.from(config))
    const body = Buffer.concat([cipher.update(JSON.stringify(secret), 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
  }

  secret<K extends Secret['kind']>(connector: Connector, kind: K): Extract<Secret, { kind: K }> {
    const row = this.#db.prepare('SELECT * FROM opendawn_connector WHERE id = ?').get(connector.id) as Row | undefined
    check(row && row.config === JSON.stringify(connector), 'Connection changed. Refresh and try again.', 'missing')
    try {
      const data = Buffer.from(row.protected, 'base64')
      const decipher = createDecipheriv('aes-256-gcm', this.#key, data.subarray(0, 12))
      decipher.setAuthTag(data.subarray(12, 28))
      decipher.setAAD(Buffer.from(row.config))
      const result = JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString())
      if (result.kind === kind) return result
    } catch {
      /* never include ciphertext, tokens or provider responses in errors */
    }
    throw new ConnectorError('Cannot unlock this connection. Check your connector key or reconnect.', 'denied')
  }

  insert(connector: Connector, secret: Secret, replaceId?: string): Connector {
    check(replaceId || this.list().length < 32, 'Disconnect an unused source before adding another (32 max).')
    const config = JSON.stringify(connector)
    const encrypted = this.#seal(config, secret)
    if (replaceId) {
      const result = this.#db
        .prepare('UPDATE opendawn_connector SET id = ?, config = ?, protected = ? WHERE id = ?')
        .run(connector.id, config, encrypted, replaceId)
      check(result.changes === 1, 'This connection is no longer available.', 'missing')
    } else {
      this.#db
        .prepare('INSERT INTO opendawn_connector(id, config, protected) VALUES (?, ?, ?)')
        .run(connector.id, config, encrypted)
    }
    return connector
  }

  updateSecret(connector: Connector, secret: Secret): void {
    const config = JSON.stringify(connector)
    const result = this.#db
      .prepare('UPDATE opendawn_connector SET protected = ? WHERE id = ? AND config = ?')
      .run(this.#seal(config, secret), connector.id, config)
    check(result.changes === 1, 'Connection changed. Refresh and try again.', 'missing')
  }

  remove(id: string): void {
    this.#db.prepare('DELETE FROM opendawn_connector WHERE id = ?').run(id)
  }

  reset(): void {
    check(this.#db.isTransaction, 'Connector data must be reset with the workspace.')
    this.#db.exec('DELETE FROM opendawn_connector; DELETE FROM opendawn_connector_execution')
  }

  #sign(domain: string, value: string): string {
    return createHmac('sha256', this.#key)
      .update(domain + '\0')
      .update(value)
      .digest('base64url')
  }

  #verify(expected: string, signature: string): boolean {
    return (
      typeof signature === 'string' &&
      /^[A-Za-z0-9_-]{43}$/.test(signature) &&
      timingSafeEqual(Buffer.from(expected), Buffer.from(signature))
    )
  }

  itemId(item: SourceItem): string {
    const key = Buffer.from(JSON.stringify([item.connectorId, item.kind, item.id])).toString('base64url')
    return key + '.' + this.#sign('source', key)
  }

  parseId(id: string): [string, SourceKind, string] {
    check(typeof id === 'string' && id.length <= 16_384, 'Invalid source id.')
    const [key, signature, extra] = id.split('.')
    check(
      key && signature && extra === undefined && this.#verify(this.#sign('source', key), signature),
      'Invalid source id.',
    )
    return JSON.parse(Buffer.from(key, 'base64url').toString())
  }

  sign(proposal: Omit<ConnectorProposal, 'signature'>): string {
    const { id, title, preview, action, createdAt } = proposal
    // Preserve existing signatures on non-Apple actions. Apple creation grants never survive a Mac session.
    return this.#sign(
      'approval',
      JSON.stringify([
        id,
        title,
        preview,
        action,
        createdAt,
        ...(proposal.appleGrant ? [proposal.appleGrant] : []),
      ]),
    )
  }

  verify(proposal: ConnectorProposal): void {
    check(
      proposal && this.#verify(this.sign(proposal), proposal.signature),
      'The proposed action changed. Review a fresh proposal before approving.',
      'denied',
    )
  }

  /** These signatures are deliberately not interchangeable with model-generated action cards. */
  signInbox(proposal: Omit<GmailInboxProposal, 'signature'>): string {
    const { id, title, preview, action, createdAt } = proposal
    return this.#sign('gmail-inbox-review', JSON.stringify([id, title, preview, action, createdAt]))
  }

  verifyInbox(proposal: GmailInboxProposal): void {
    check(
      proposal && this.#verify(this.signInbox(proposal), proposal.signature),
      'The Gmail review changed. Review this message again.',
      'denied',
    )
  }

  restoreReceipt(sourceId: string, historyId: string): string {
    return historyId + '.' + this.#sign('gmail-archive', JSON.stringify([sourceId, historyId]))
  }

  archivedRevision(sourceId: string, receipt: string): string {
    const [revision, signature, extra] = receipt.split('.')
    check(
      extra === undefined &&
        /^\d{1,24}$/.test(revision) &&
        this.#verify(this.#sign('gmail-archive', JSON.stringify([sourceId, revision])), signature),
      'Only a confirmed archive of this Gmail message can be restored.',
      'denied',
    )
    return revision
  }

  /** Duplicate dialogs for a single message revision must share a durable reservation. */
  inboxClaimKey(action: GmailInboxProposal['action']): string {
    const operation =
      'gmail:' +
      this.#sign(
        'gmail-inbox-change',
        JSON.stringify([action.connectorId, action.sourceId, action.historyId, action.operation]),
      )
    const used = this.#db.prepare('SELECT 1 FROM opendawn_connector_execution WHERE proposal_id=?').get(operation)
    check(!used, 'This Gmail change was already attempted. Check Gmail before trying again.', 'duplicate')
    return operation
  }

  /** Reserve both identifiers durably before any side effect. An interrupted send is never replayed. */
  claim(id: string, approvalId: string): void {
    const result = this.#db
      .prepare(
        `
      INSERT INTO opendawn_connector_execution (proposal_id, approval_id, started, state)
      VALUES (?, ?, ?, 'started') ON CONFLICT DO NOTHING
    `,
      )
      .run(id, approvalId, new Date().toISOString())
    check(
      result.changes === 1,
      'This approval has already been used. Check the destination before trying again.',
      'duplicate',
    )
  }

  settle(id: string, state: 'succeeded' | 'failed'): void {
    this.#db.prepare('UPDATE opendawn_connector_execution SET state = ? WHERE proposal_id = ?').run(state, id)
  }
}
