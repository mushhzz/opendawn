import type { DatabaseSync } from 'node:sqlite'
import type { Preferences } from '../../shared/app.ts'
import { defaultWorkOptions, workMemoryAvailable, type WorkMemoryOptions } from '../../shared/memory.ts'
import { localEndpoint } from '../providers/local.ts'
import type { Store } from '../store.ts'

type Options = WorkMemoryOptions & { token: string }
type Grant = Pick<Options, 'briefs' | 'recall' | 'token'> & { target: string }

export function workTarget(prefs: Partial<Preferences>) {
  if (prefs.model?.provider !== 'openai') return
  const model = prefs.model.model
  try {
    return { ...localEndpoint('openai', model), model }
  } catch {
    // Never echo an invalid URL or private path into Settings or errors.
    return
  }
}

/** Check on startup, on settings changes and at use. A different model or
 * endpoint permanently drops the grant, even if the old one is later restored. */
export function checkWorkGrant(db: DatabaseSync, prefs: Partial<Preferences>, target = workTarget(prefs)) {
  const row = db.prepare("SELECT value FROM app_meta WHERE key='workMemoryLocal'").get()
  if (!row) return
  const grant = JSON.parse(String(row.value)) as Grant
  if (prefs.history && prefs.memory && target && grant.target === target.fingerprint) return grant
  db.exec("DELETE FROM app_meta WHERE key='workMemoryLocal'")
}

export function workAccess(s: Store) {
  const prefs = s.settings
  const target = workTarget(prefs)
  const grant = prefs.model.provider === 'openai' && checkWorkGrant(s.db, prefs, target)
  const local = target && { ...target, trusted: !!grant }
  const options: Options =
    prefs.model.provider !== 'openai'
      ? s.getMeta('workMemoryOptions', { ...defaultWorkOptions, token: '' })
      : {
          recall: !!grant && grant.recall === true,
          briefs: !!grant && grant.briefs === true,
          suggest: false,
          token: grant ? grant.token : '',
        }
  return { prefs, local, options, available: workMemoryAvailable(prefs, local) }
}

export function workOptions(s: Store) {
  return workAccess(s).options
}
