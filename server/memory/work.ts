/** Integration surface for the desktop worker and local prioritization. */
export { workAttention, workPriorities, workBriefPolicy, type WorkEvidence } from './work-match.ts'
export { workMemoryTurn } from './work-turn.ts'
export { changeWorkMemory, workMemoryState } from './work-store.ts'
export { isWorkInstruction } from './work-commands.ts'
export { isWorkReminderQuestion } from './work-submission.ts'
