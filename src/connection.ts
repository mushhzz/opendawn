// One workspace per loaded document. Different checkouts can legitimately
// serve the same origin at different times. Keep tabs and draft keys apart.
let workspace = globalThis.document?.querySelector<HTMLMetaElement>('meta[name="opendawn-workspace"]')?.content
let changed = false
export const workspaceChange = 'opendawn-workspace-changed'
export const workspaceChanged = () => changed
export const workspaceKey = (key: string) => 'opendawn.' + (workspace ? workspace + '.' : '') + key

export function acceptWorkspace(id?: string | null) {
  if (changed) return false
  if (!id) return !workspace
  if (!workspace) workspace = id
  if (workspace === id) return true
  changed = true
  window.dispatchEvent(new Event(workspaceChange))
  return false
}

export async function workspaceFetch(input: string, init?: RequestInit): Promise<Response> {
  const message = 'This window belongs to a different workspace. Reopen OpenDawn.'
  if (changed) throw new Error(message)
  const headers = new Headers(init?.headers)
  if (workspace) headers.set('X-OpenDawn-Workspace', workspace)
  const res = await fetch(input, { ...init, headers })
  const id = res.headers.get('X-OpenDawn-Workspace')
  if (changed || (id && !acceptWorkspace(id))) throw new Error(message)
  if (input === '/api/state' && workspace && res.ok && !id) {
    // An older or incompatible service cannot confirm the current workspace.
    changed = true
    window.dispatchEvent(new Event(workspaceChange))
    throw new Error(message)
  }
  return res
}
