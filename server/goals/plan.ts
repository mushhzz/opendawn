import { z } from 'zod'
import {
  deliverables,
  freshStep,
  stepDrafts,
  type Deliverable,
  type GoalStep,
  type StepDraft,
  goalStepLimit,
} from '../../shared/goals.ts'
import type { Compose } from '../../shared/app.ts'
import { readObject } from '../structured/validate.ts'
import { AppError, short } from '../store.ts'

const outputNames: Record<Deliverable, RegExp> = {
  analysis: /\b(?:comparison|compare|analyse|analyze|recommendation|findings|synthesi[sz]e|summary|evaluate)\b/i,
  document:
    /\b(?:document|briefing|report|write[- ]?up|one[- ]?pager|memo|research brief|proposal|paper|agenda|checklist|action plan)\b/i,
  slides: /\b(?:slides?|presentation|powerpoint|pptx|deck)\b/i,
  sheet: /\b(?:sheet|spreadsheet|csv|xlsx|excel|workbook|budget tracker)\b/i,
  email: /\b(?:e-?mail|reply|follow[- ]up (?:note|message))\b/i,
  whiteboard: /\b(?:whiteboard|kanban|mind map|brainstorm board)\b/i,
  page: /\b(?:web ?(?:page|site|app)|html|landing page|prototype|dashboard)\b/i,
  data: /\b(?:data ?set|data table|chart|graph|plot|visuali[sz]ation)\b/i,
  design: /\b(?:poster|flyer|flier|banner|graphic design|mockup|invitation design)\b/i,
  motion: /\b(?:motion graphic|animation|animated scene)\b/i,
}
const research =
  /\b(?:research|search the web|look up online|research online|check (?:their |the )?websites?|visit|web sources?|current prices|latest pricing)\b|https?:\/\//i
const connections =
  /\b(?:calendar|my files|local folder|inbox|my mail|drive|slack|github|notion|gmail|microsoft 365|outlook|hubspot|calendly|connected (?:apps?|sources?)|from my e-?mails?|check my e-?mails?)\b/i
const skipAuto =
  /^(?:how|which|what|why|where|when|is it|explain|tell me about|show me how|does|can i)\b|\b(?:do not|don['’]t|never|without|avoid|schedule|every|remind me|recurring|instead of)\b/i
const wantsDraft =
  /(?:\b(?:draft|write|prepare|compose|send)\b.{0,36}\b(?:e-?mail|reply|message)\b|\be-?mail\s+(?:a |the |it |them |me |to |[^\s]+@))/i
function requested(text: string) {
  // Count only outputs. Otherwise the local planner intercepts conversions
  // before followUp can bind the source file and its current version.
  const outputs = text
    .replace(
      /\b(?:turn|convert|transform|adapt|repurpose|export)\s+[^.!?;\n]{1,100}?\s+(?:into|as|to)\s+(?=\S)/gi,
      ' ',
    )
    .replace(
      /\b(?:(?:using|from|in|read|review|analyse|analyze|based on)\s+(?:my |the |our |this |that |these |those )?(?:attached |selected |existing |uploaded |revised |updated )?|(?:attached|selected|existing|uploaded)\s+)(?:csv|spreadsheet|xlsx|sheet|report|proposal|memo|document|slide deck|deck|slides?|presentation|workbook|web ?page|whiteboard)\b/gi,
      ' ',
    )
  return deliverables.filter(
    (kind) => outputNames[kind].test(outputs) && (kind !== 'email' || wantsDraft.test(text)),
  )
}
function positiveText(objective: string) {
  // Keep affirmative deliverables when the owner only excludes another
  // source or output, even if a small model missed an explicit request.
  return objective.replace(
    /\b(?:don['’]t|do not|never|avoid|without|no need(?: for| to)?|instead of|rather than|no)\b[^.;!\n]*?(?=[.;!\n]|(?:,\s*|\s+(?:but|and|then)\s+)(?:please\s+)?(?:write|make|prepare|research|compare|draft|create|check|build|read|give)\b|$)/gi,
    ' ',
  )
}

export function shouldPlan(c: Compose) {
  if (c.intent === 'goal' || /^\/goal(?:\s|$)/i.test(c.text.trim())) return true
  if (
    (c.intent && c.intent !== 'chat') ||
    c.task ||
    c.past ||
    c.artifact ||
    c.kind ||
    c.quote ||
    c.skill ||
    c.sourceId ||
    c.browser ||
    c.handoff ||
    c.research
  )
    return false
  const text = c.text.trim()
  if (skipAuto.test(text) || text.length > 4000) return false
  if (/^(?:please )?(?:work towards? (?:this|a|the) goal|start (?:a )?goal|my goal is)\b/i.test(text)) return true
  // Preserve direct single-file requests and the lightweight independent task splitter.
  const needs = requested(text).filter((k) => k !== 'analysis')
  const material = research.test(text) || connections.test(text)
  return needs.length >= 2 && material && /\b(?:and|also|then|finally|plus)\b|[,;\n]/i.test(text)
}

/** Additional route for a self-contained request that the independent task
 * splitter could not represent. The text bounds which files can be created.
 * The planner supplies their order and instructions, never extra permissions. */
export function localOutputs(input: string) {
  const text = input.trim()
  if (
    text.length > 4000 ||
    text.startsWith('/') ||
    positiveText(text) !== text ||
    skipAuto.test(text) ||
    connections.test(text) ||
    research.test(text) ||
    /\b(?:if|unless|hypothetical|example of|pretend|instead|maybe|might|should i|could i|can i|show me how|review (?:a |the )?plan|ask me first|permission|before (?:doing|starting)|wait for|previous|earlier|last chat|attached|uploaded|selected (?:file|page)|online|browse|latest|today['’]s|web search|use a tool|mcp|send|post|publish|upload|book|delete|unsubscribe|pay|sign in|run (?:a |this )?(?:command|script))\b/i.test(
      text,
    )
  )
    return
  const request = text.replace(/“[^”]*”|"[^"]*"|`[^`]*`|^>.*$/gim, ' ')
  if (
    !/\b(?:write|make|prepare|draft|produce|give me|create|compose|build|put together|generate|design|deliver|turn|need|want)\b/i.test(
      request,
    )
  )
    return
  const kinds = requested(request)
  const concrete = kinds.filter((kind) => kind !== 'analysis')
  if (concrete.length < 2 || concrete.length > 4) return
  return kinds
}

export const planGuide = [
  'Propose a short work plan, not the work itself. Reply with one JSON object only.',
  'Use {"title":"short topic","web":false,"sources":false,"query":"","steps":[{"kind":"document","instruction":"how to create the requested output"}]}.',
  'Set web true for public research. Set sources true for explicitly requested personal calendar, inbox, connected apps or local files. Query is a short keyword search only for those connected sources. Use an empty query to see recent items.',
  'Choose one to ' +
    goalStepLimit +
    ' ordered outputs. Kinds: ' +
    deliverables.join(', ') +
    '. Analysis is a written comparison or reasoning note. Include every requested deliverable once. Keep specific counts and formats. Each step builds on earlier results.',
  'Write each instruction as a short action, under 18 words. Do not add numbers, recipients, conclusions, calculations or recommendations to the plan. Leave all analysis for the actual work.',
  'Do not add deliverables or outside actions the user did not request. Email is always a draft. Do not propose running commands, signing in, payment, provisioning, deletion, sending or publishing.',
  'Never put credentials, URLs, email addresses or private text into search terms. No extra keys, Markdown or surrounding discussion.',
].join(' ')
const planSchema = z
  .object({
    title: z.string().trim().min(1).max(90),
    web: z.boolean(),
    sources: z.boolean(),
    query: z.string().trim().max(160),
    steps: z
      .array(z.object({ kind: z.enum(deliverables), instruction: z.string().trim().min(3).max(520) }).strict())
      .min(1)
      .max(goalStepLimit),
  })
  .strict()
export const draftSchema = z
  .object({ kind: z.enum(['web', 'sources', ...deliverables]), instruction: z.string().trim().max(520) })
  .strict()
export const planFormat = z.toJSONSchema(planSchema, { target: 'draft-7' })
delete planFormat.$schema
const chatPlan = planSchema.extend({ intent: z.enum(['create', 'review']) })
export const chatPlanFormat = z.toJSONSchema(chatPlan, { target: 'draft-7' })
delete chatPlanFormat.$schema
export const chatPlanGuide =
  planGuide +
  ' For ordinary chat also include "intent". Choose "create" only if the owner wants all of these outputs made now and the message provides sufficient instructions. Choose "review" for questions about the process, quotations, examples, possible future work, missing inputs, requests for a plan or permission, or any ambiguity.'

export function confirmSteps(drafts: StepDraft[]): GoalStep[] {
  if (drafts.length < 1 || drafts.length > goalStepLimit + 2)
    throw new AppError('Keep one to ' + goalStepLimit + ' work steps.')
  const kinds = new Set<string>()
  const steps: GoalStep[] = []
  for (const kind of ['web', 'sources'] as const) {
    const draft = drafts.find((d) => d.kind === kind)
    if (!draft) continue
    if (drafts.filter((d) => d.kind === kind).length > 1) throw new AppError('Choose this source once.')
    if (kind === 'sources' && (draft.instruction.length > 160 || /[\r\n\t]/.test(draft.instruction)))
      throw new AppError('Keep the connected search to a single short phrase.')
    steps.push(freshStep({ kind, instruction: kind === 'web' ? stepDrafts.web : draft.instruction.trim() }))
  }
  let outputs = 0
  for (const draft of drafts) {
    if (draft.kind === 'web' || draft.kind === 'sources') continue
    if (!deliverables.some((k) => k === draft.kind) || !draft.instruction.trim() || draft.instruction.length > 520)
      throw new AppError('Describe each output using a short instruction.')
    const key = draft.kind + '|' + draft.instruction.trim().toLowerCase()
    if (kinds.has(key)) throw new AppError('Remove duplicate work steps or give them different instructions.')
    kinds.add(key)
    steps.push(freshStep({ kind: draft.kind, instruction: draft.instruction.trim() }))
    outputs++
  }
  if (steps.filter((s) => s.kind === 'email').length > 1)
    throw new AppError('Create a separate goal for a second email draft.')
  if (outputs < 1 || outputs > goalStepLimit) throw new AppError('Choose one to ' + goalStepLimit + ' outputs.')
  steps.push(freshStep({ kind: 'check', instruction: stepDrafts.check }))
  return steps
}

export function preparePlan(objective: string, raw?: string, direct = false) {
  const model = raw ? (direct ? chatPlan : planSchema).parse(readObject(raw)) : undefined
  const affirmative = positiveText(objective)
  const needs = requested(affirmative)
  const outputs: StepDraft[] = []
  // A compact model may omit a named file, repeat a step or suggest capabilities
  // it does not have. The owner can change the proposal before any work runs.
  const literal = affirmative === objective
  for (const step of model?.steps || []) {
    if (!literal && !needs.includes(step.kind) && outputNames[step.kind].test(objective)) continue
    if (
      step.kind === 'document' &&
      needs.includes('analysis') &&
      !needs.includes('document') &&
      needs.length > 1
    ) {
      if (!outputs.some((o) => o.kind === 'analysis'))
        outputs.push({ kind: 'analysis', instruction: stepDrafts.analysis })
      continue
    }
    if (step.kind === 'email' && !wantsDraft.test(affirmative)) continue
    if (
      needs.length &&
      !needs.includes(step.kind) &&
      step.kind !== 'analysis' &&
      outputNames[step.kind].test(affirmative)
    )
      continue
    const presumesAnswer =
      /[\d$€£@]|https?:|\b(?:winner|cheaper|cheapest|better|best|recommend\s+(?!the\b|an?\b|which\b)|because|despite|savings?|incur|fees?|cheaper|more expensive|must choose|avoid choosing)\b/i
    const instruction =
      step.instruction.length > 165 || presumesAnswer.test(step.instruction)
        ? stepDrafts[step.kind]
        : step.instruction
    if (!outputs.some((o) => o.kind === step.kind && (o.instruction === instruction || step.kind === 'email')))
      outputs.push({ kind: step.kind, instruction })
  }
  for (const kind of needs) {
    if (outputs.some((s) => s.kind === kind) || outputs.length >= goalStepLimit) continue
    if (kind === 'analysis' && outputs.length) continue
    outputs.push({ kind, instruction: stepDrafts[kind] })
  }
  if (!outputs.length)
    outputs.push({
      kind: 'analysis',
      instruction: 'Answer the request with a clear outcome, including limitations and next steps.',
    })
  const inputs: StepDraft[] = []
  if (
    research.test(affirmative) ||
    (literal &&
      model?.web &&
      /\b(?:latest|current|browse|public sources?|search online|find online)\b/i.test(affirmative))
  )
    inputs.push({ kind: 'web', instruction: stepDrafts.web })
  if (connections.test(affirmative))
    inputs.push({ kind: 'sources', instruction: model?.query?.replace(/[\r\n\t]+/g, ' ').trim() || '' })
  const steps = confirmSteps([...inputs, ...outputs])
  const allowed = direct && localOutputs(objective)
  const automatic = !!(
    allowed &&
    model &&
    'intent' in model &&
    model.intent === 'create' &&
    !model.web &&
    !model.sources &&
    !model.query &&
    !inputs.length &&
    model.steps.length === outputs.length &&
    model.steps.every((step) => allowed.includes(step.kind)) &&
    outputs.every((step) => allowed.some((kind) => step.kind === kind)) &&
    new Set(outputs.map((step) => step.kind)).size === outputs.length &&
    allowed.every((kind) => kind === 'analysis' || model.steps.some((step) => step.kind === kind))
  )
  return { title: short(model?.title || objective, 80), steps, automatic }
}
