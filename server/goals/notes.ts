import { type GoalNote, goalNoteChars, goalNoteLimit } from '../../shared/goals.ts'
import { AppError, type Store } from '../store.ts'

/** Never substitute a changed note into an already approved request. */
export function selectedNotes(store: Store, selected: GoalNote[] = []) {
  if (!selected.length) return []
  if (selected.length > goalNoteLimit || new Set(selected.map((n) => n.id)).size !== selected.length)
    throw new AppError('Select up to ' + goalNoteLimit + ' distinct items for this goal.')
  const memory = store.settings.memory
  let size = 0
  const notes = selected.map(({ id, updatedAt }) => {
    const note = store.get('notes', id)
    if (!note?.enabled || note.updatedAt !== updatedAt || (!memory && note.kind === 'memory'))
      throw new AppError(
        'A selected rule, memory or skill changed. Review it again or continue without saved guidance.',
        409,
      )
    size += note.body.length
    return note
  })
  if (size > goalNoteChars)
    throw new AppError('Choose up to ' + goalNoteChars.toLocaleString('en-US') + ' characters of saved guidance.')
  return notes
}
