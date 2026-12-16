/** Discovery returns only these labels and short-lived handles. Server definitions
 * and authentication stay on the server, outside the workspace snapshot. */
export type McpScan = { source: 'claude' | 'codex' } | { source: 'custom'; config: string; name?: string }

export interface McpCandidate {
  name: string
  scope: string
  transport?: 'http' | 'stdio'
  destination?: string
  /** Number of supplied private arguments, headers or environment entries. */
  arguments?: number
  variables?: number
  headers?: number
  /** This imported HTTPS server has no supplied credentials. */
  canSignIn?: boolean
  /** External environment variable names only. Never their values. */
  uses?: string[]
  problem?: string
  id?: string
}

export interface McpPreview {
  batch: string
  candidates: McpCandidate[]
}

export interface McpImport {
  batch: string
  id: string
  name: string
  /** Launching a local program requires a different, explicit consent. */
  consent: 'connect' | 'launch'
}

export interface McpSignIn {
  handle: string
  launch: string
  expiresAt: number
}
export type McpSignInRequest =
  | { source: 'catalog'; provider: string; name?: string }
  | { source: 'custom'; name: string; url: string; trustedOrigin?: string }
  | { source: 'import'; name: string; batch: string; id: string }

export type McpSignInStatus = { status: 'waiting' } | { status: 'connected'; id: string; name: string }
