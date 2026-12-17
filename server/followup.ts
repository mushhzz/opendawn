import { mainId, type Artifact, type ArtifactKind, type Compose, type Task } from '../shared/app.ts'
import { AppError, type Store, type Job } from './store.ts'
import { targetInGoal } from './goals/followup.ts'

function allowed(s: Store, from: string, to: string) {
  return from === to || (to === mainId && s.need('channels', from).kind === 'channel')
}

/** Everything displays messages from normal channels. Project sessions and
 * the conversation inside a task are only visible in their own context. */
export function validateSelection(s: Store, c: Compose) {
  if (c.quote) {
    const q = s.need('messages', c.quote)
    if (!allowed(s, q.channel, c.channel) || (q.internal && q.task !== c.task))
      throw new AppError('Reply to this message in its original conversation.')
  }
  if (c.artifact && !allowed(s, s.need('artifacts', c.artifact).channel, c.channel))
    throw new AppError('Open this file in its original channel.')
}

const refers =
  /\b(?:that|this|the last|the previous|the above|our|your|the) (?:file|document|doc|draft|proposal|report|memo|sheet|spreadsheet|deck|slides?|presentation|page|web ?site|whiteboard|design|poster|table|data|checklist|plan|brief|version|board)\b|\b(?:it|its|above)\b|\b(?:rewrite|improve|summari[sz]e|review|expand|edit|in|on|using|of|from|for|with|turn|convert|use|make|about|to|like|update|change|shorten|adapt|explain|read)\s+(?:this|that|those|these)(?=[,?.!\s]*$| (?:into|as|to|[a-z]+er|more|less|very|a bit|again)\b)/i
const newRequest =
  /^(?:draft|compose|prepare|create|build|write|design|make|generate|send|produce|compile|develop|give me|put together)\s+(?:me\s+)?(?:an? |some |my |our |new |another |[\d-]+|(?:an? )?e-?mail\b)/i
const useRecent =
  /\b(?:(?:using|of|from|based on|about|like|explaining|summari[sz]ing|attach(?:ing)?|include|including|reference|referencing|mentions?|on|for|with)\s+(?:it|this|that|these|those)|(?:this|that|the last|the previous|the above) (?:file|document|doc|draft|proposal|report|memo|sheet|spreadsheet|deck|slides?|presentation|page|web ?site|whiteboard|design|poster|table|data|checklist|plan|brief|version|board)|(?:its|the above) (?:contents?|data|rows|points|findings|details|numbers|values|text|theme|style|title|summary|conclusions?|recommendations?))\b/i
const slideOperation =
  /^(?:insert|add|append)\s+(?:(?:a|an|one|another|1)\s+)?(?:(?:new|extra|additional|more|final)\s+)?slide\b|^(?:duplicate|move|delete|drop|remove|rename) (?:the )?(?:first|last|final|second|third) slide\b/i
const cellOperation =
  /^(?:set|edit|update|change|clear) (?:the )?(?:cell )?\$?[a-z]{1,3}\$?\d+\b|^(?:insert|remove|delete|drop) (?:a |one )?(?:new )?(?:row|column) (?:before|after|above|below|\d+|[a-z]{1,3})\b/i
const change =
  /^(?:set|clear|duplicate|edit|revise|rework|rewrite|update|change|add|delete|remove|shorten|simplify|improve|expand|extend|trim|replace|append|prepend|translate|reformat|fix|rearrange|polish|cut|drop|rename|reorder|correct|modify|adjust|reduce|include|insert|reword|swap|combine|move|rephrase|bold|highlight|make (?:it|this|that|the|slide|row|column)|put .{1,80} (?:into|in|on|at) (?:it|this|that|the))\b/i
const specific =
  /\b(?:slide\s*\d+|row\s*\d+|cell\s*[a-z]{1,3}\d+|last slide|first slide|column [a-z]|subtitle|headline|summary section|conclusion|subheading|cover page|final paragraph|first paragraph|second paragraph|closing paragraph)\b/i
const request =
  /\b(?:chart|plot|visuali[sz]e|turn|convert|transform|adapt|repurpose|format|render|rewrite|make|export|present|use|build|create|generate|give me)\b/i
const question =
  /^(?:(?:could|would|can) (?:i|we)|how|what|which|are|is|do|does|why|when|where|who|explain|describe|can you explain|summari[sz]e|review|critique|read|tell me|suggest|give me feedback)\b/i
const deny =
  /\b(?:do not|don['’]t|never|without|avoid|no need to)\s+(?:edit|updat|chang|rewrit|modify|touch|revis|us(?:e|ing)|alter)/i

// A conversion names two different roles. Use the normal file classifier
// for each, so "that proposal" cannot silently bind a recent spreadsheet.
function conversionKinds(text: string, kindOf: (text: string) => ArtifactKind | undefined) {
  if (/[\n:]/.test(text)) return // The request may supply its own content.
  const forward = text.match(
    /^(?:turn|convert|transform|adapt|repurpose|export)\s+([^.!?;]{1,100}?)\s+(?:into|as|to)\s+(.+)/i,
  )
  const parts =
    forward ??
    text.match(/^(?:create|make|write|draft|prepare|build)\s+([^.!?;]{1,100}?)\s+(?:from|using|based on)\s+(.+)/i)
  if (!parts) return
  const [, left, right] = parts
  const source = (forward ? left : right).split(/[.!?,;]/, 1)[0].trim()
  if (
    !/^(?:this|that|these|those|the) (?:(?:revised|updated|last|previous|above|attached|original|current) )?\p{L}+(?: \p{L}+)?$/iu.test(
      source,
    )
  )
    return
  const input = kindOf('Create ' + source)
  const output = kindOf('Create ' + (forward ? right : left))
  if (input && output) return { input, output }
}

/** Only resolve an implicit file against the immediately preceding visible
 * assistant turn in the same channel. A quoted message overrides recency. */
export function followUp(
  s: Store,
  c: Compose,
  task: Task | undefined,
  kindOf: (text: string) => ArtifactKind | undefined,
  action: boolean,
  desktopChat = false,
): Job['reference'] | 'missingFile' {
  if (
    c.browser ||
    c.intent === 'brief' ||
    c.intent === 'browser' ||
    s.need('channels', c.channel).kind === 'session'
  )
    return
  const text = c.text
    .trim()
    .replace(/^(?:(?:could|can|would|will) you |please |now |also |then |and |instead,? )+/i, '')
  const convert =
    request.test(text) && !question.test(text) && !deny.test(text)
      ? text.match(/\b(?:into|as|to (?:make|create|build|prepare|generate))\s+(?:an? |the )?(.{2,120})/i)?.[1]
      : undefined
  const chart =
    /\b(?:chart|graph|plot|visuali[sz]e)\b/i.test(text) &&
    !question.test(text) &&
    !deny.test(text) &&
    kindOf(text) === 'data'
  const dashboard =
    /\bdashboard\b/i.test(text) && !question.test(text) && !deny.test(text) && kindOf(text) === 'page'
  const conversion = desktopChat && !action && !deny.test(text) ? conversionKinds(text, kindOf) : undefined
  const target =
    c.kind ||
    conversion?.output ||
    (chart ? 'data' : dashboard ? 'page' : convert ? kindOf('Create ' + convert) : undefined)
  const explicit = !!(c.artifact || c.quote || task?.artifact || task?.goal)
  // In "Write a new proposal and make it short", "it" is the new file.
  // Do not silently include the contents of a previous, unrelated file.
  if (
    !conversion &&
    (!explicit || (task?.goal && !c.artifact && !c.quote)) &&
    newRequest.test(text) &&
    !useRecent.test(text)
  )
    return
  if (
    !explicit &&
    /^(?:is it|will it|what(?:'s| is) it|how (?:late|early|long) is it)\s+(?:going to (?:rain|snow)|raining|snowing|sunny|cold|hot|today|outside|like outside|until|in \w+)/i.test(
      text,
    )
  )
    return
  const slideEdit = slideOperation.test(text)
  const cellEdit = cellOperation.test(text)
  const quotedSwap =
    /^(?:replace|change) (?:all (?:occurrences of )?)?["“][^"”]+["”] (?:with|to) ["“][^"”]*["”][.!?]?$/i.test(text)
  const ref = !!conversion || refers.test(text) || specific.test(text) || slideEdit || cellEdit || quotedSwap
  if (!explicit && (c.attachments?.length || c.sourceId || !ref)) return
  let file: Artifact | undefined
  if (c.artifact) file = s.need('artifacts', c.artifact)
  else if (c.quote) {
    const m = s.need('messages', c.quote)
    if (m.artifact) file = s.get('artifacts', m.artifact)
  } else if (task?.goal) {
    const editRequested =
      !action &&
      !target &&
      !question.test(text) &&
      !deny.test(text) &&
      (change.test(text) ||
        /^(?:more|less|shorter|tighter|longer|fewer|larger|smaller|bigger|another)\b/i.test(text))
    file = targetInGoal(s, task, text, editRequested)
  } else if (task?.artifact) file = s.get('artifacts', task.artifact)
  else if (!task && !c.kind) {
    const last = s
      .all('messages')
      .findLast((m) => m.channel === c.channel && m.role === 'assistant' && !m.internal && !m.suggestion)
    if (last?.status === 'done' && last.updatedAt > Date.now() - 90 * 60000) {
      const id = last.artifact || s.jobForMessage(last.id)?.reference?.id
      if (id) file = s.get('artifacts', id)
    }
  }
  if (
    conversion &&
    (!file || (file.kind !== conversion.input && !(conversion.input === 'sheet' && file.kind === 'data')))
  )
    return 'missingFile'
  if (!file || !allowed(s, file.channel, c.channel)) return
  if (
    !explicit &&
    ((slideEdit && file.kind !== 'slides') ||
      (cellEdit && !['sheet', 'data'].includes(file.kind)) ||
      (quotedSwap && !['document', 'whiteboard'].includes(file.kind)))
  )
    return
  const readOnly = { id: file.id, version: file.version }
  if (!action && target && (target !== file.kind || convert || !c.artifact)) {
    c.kind = target
    c.artifact = undefined
    return readOnly
  }
  const newKind = kindOf(text)
  const edit =
    !action &&
    !question.test(text) &&
    !deny.test(text) &&
    (c.artifact ||
      (change.test(text) && (explicit || ref)) ||
      (task?.artifact &&
        !newKind &&
        /^(?:more|less|shorter|tighter|longer|fewer|larger|smaller|bigger|another)\b/i.test(text)))
  if (edit) {
    c.artifact = file.id
    c.kind = file.kind
    return
  }
  c.artifact = undefined
  if (explicit || (ref && (question.test(text) || action || request.test(text) || deny.test(text))))
    return readOnly
}

/** Reuse a visible upload for a clear same-channel follow-up. Keep the
 * attachment chip on the new turn and never carry bytes across model changes. */
export function reuseUploads(s: Store, c: Compose) {
  if (
    c.attachments?.length ||
    c.sourceId ||
    c.past ||
    c.task ||
    c.artifact ||
    c.browser ||
    (c.intent && c.intent !== 'chat') ||
    s.need('channels', c.channel).kind === 'session'
  )
    return
  const q = c.text.trim()
  if (
    !q ||
    /\b(?:do not|don['’]t|without|never|ignore|forget|disregard|instead of|do something else|new conversation|remember that)\b|https?:\/\//i.test(
      q,
    )
  )
    return
  const attachment =
    /\b(?:the|that|these|those|this|same|my|earlier|previous|original|attached|uploaded) (?:(?:same|original|attached|uploaded) )?(?:csv|tsv|pdf|docx?|xlsx|pptx|sheet|spreadsheet|workbook|table|document|slides?|image|screenshot|photo|picture|files?|attachments?|uploads?|roster|dataset|data|table)\b|\b(?:this|that|the) (?:second|first|third|last) (?:row|column|page|slide)\b/i.test(
      q,
    )
  const transform =
    /^(?:(?:can|would|could) you |please |now )*(?:plot|graph|chart|visuali[sz]e|read|summari[sz]e|turn|convert|describe|translate|compare|transcribe|explain|analy[zs]e)\s+(?:it|that|this|these|those|them)(?:$|[.!?,]| (?:in|again|to|into|as|for|using|with|from)\b)/i.test(
      q,
    )
  if (!c.quote && (!s.settings.history || (!attachment && !transform))) return
  const last = c.quote
    ? s.get('messages', c.quote)
    : s
        .all('messages')
        .findLast((m) => m.channel === c.channel && m.role === 'assistant' && !m.internal && !m.suggestion)
  if (
    !last ||
    last.channel !== c.channel ||
    last.artifact ||
    last.internal ||
    last.status !== 'done' ||
    (!c.quote && last.updatedAt < Date.now() - 90 * 60000)
  )
    return
  const job =
    last.role === 'assistant' ? s.jobForMessage(last.id) : s.all('jobs').findLast((j) => j.input === last.id)
  // A ready plan is a finished planning job. Its attachments are reserved
  // for explicitly approved work, even if the user quotes the original turn.
  if (!job || job.mode === 'goal' || job.goalThread || job.threadOnly || job.state !== 'finished') return
  const ids = job.compose.attachments
  if (!ids?.length || job.compose.channel !== c.channel) return
  const current = s.settings.model
  if (job.model.provider !== current.provider || job.model.model !== current.model)
    throw new AppError('The model changed. Attach the file again to share it with your current model.')
  if (
    !c.quote &&
    newRequest.test(q) &&
    !useRecent.test(q) &&
    !/\b(?:using|from|with|based on|about|of|for) (?:my |this |that |the )?(?:attached|uploaded|file|data|spreadsheet|csv|pdf|dataset|roster|table)\b/i.test(
      q,
    )
  )
    return
  c.attachments = [...ids]
}
