import { matchingRule, type RuleCheck } from '../shared/rules.ts'
import { AppError, type Store } from './store.ts'

/** Read the current rules at dispatch. An already visible, signed proposal
 * does not exempt an action from a rule the user added since drafting it. */
export function checkStandingRules(store: Store, action: RuleCheck) {
  const note = matchingRule(store.all('notes'), action, store.settings.timezone)
  if (note)
    throw new AppError('Your rule blocks this action. “' + note.body + '” Review it in Settings → Rules.', 409)
}
