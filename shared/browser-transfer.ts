import { normalizeBrowserUrl, type BrowserSource } from './browser.ts'

export const tabFormat = 'opendawn-tab-v1'
export const tabTextLimit = 2600
export const tabLabelLimit = 6
export const tabFileLimit = 24 * 1024

export interface TabSelection extends BrowserSource {
  format: typeof tabFormat
  labels: string[]
}
export interface TabReview {
  group: string
  source: BrowserSource
  labels: { key: string; label: string }[]
  expiresAt: number
}

const unsafeHost =
  /(?:^|\.)(?:localhost|local|private|intranet|corp|corpnet|localdomain|lan|internal|home|onion|arpa|invalid|nip\.io|sslip\.io|localtest\.me|lvh\.me)(?:\.|$)/
const hidden = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/
const sensitive =
  /(?:https?:\/\/|file:\/|(?:chrome|edge|chrome-extension):|www\.|(?:^|\s)\S+@\S+\.\S+|[?&#][^\s=&?#]{1,100}=|:~:text|(?:password|passcode|secret|token|api[ _-]?key|authorization|cookie|session(?:id)?|otp)\s*[:=]|\b(?:bearer|basic)\s+[\w+/.-]{6,}|-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:sk-|ghp_|github_pat_|AKIA|xox[baprs]-)[\w-]{8,}|[\da-f]{32,}|[a-z\d+/_=-]{48,}|(?:\d[ -]?){13,})/i

/** Never preserve a path, user info, search, fragment or text selector. This
 * is a display reference only. Import never resolves or visits this origin. */
export function tabSite(input: string) {
  if (typeof input !== 'string' || !/^https?:\/\//i.test(input) || input.length > 4096 || /[\s\\]/.test(input))
    return ''
  try {
    const url = new URL(normalizeBrowserUrl(input))
    if (unsafeHost.test(url.hostname) || /[\da-f]{24,}|[a-z\d]{40,}/i.test(url.hostname)) return ''
    return url.origin + '/'
  } catch {
    return ''
  }
}

const safeString = (v: unknown, limit: number, multi = false): v is string =>
  typeof v === 'string' &&
  v.length > 0 &&
  v.length <= limit &&
  v.trim() === v &&
  v.isWellFormed() &&
  (multi || !/\s{2}|[\r\n\t]/.test(v)) &&
  !hidden.test(v) &&
  !sensitive.test(v)

export function tabProblem(value: unknown): string {
  const invalid = 'Choose a OpenDawn tab selection or use Paste text.'
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid
  const selection = value as Partial<TabSelection>
  if (selection.format !== tabFormat || Object.keys(selection).sort().join(',') !== 'format,labels,text,title,url')
    return invalid
  if (!selection.url || tabSite(selection.url) !== selection.url)
    return 'Use only a public HTTP or HTTPS site address, without a path, query or fragment.'
  if (!safeString(selection.title, 100))
    return 'Check the title. Use up to 100 characters without addresses or private details.'
  if (!safeString(selection.text, tabTextLimit, true))
    return 'Use up to 2,600 characters. Remove links, private identifiers, credentials and hidden characters.'
  if (
    !Array.isArray(selection.labels) ||
    selection.labels.length > tabLabelLimit ||
    selection.labels.some((label) => !safeString(label, 70)) ||
    new Set(selection.labels).size !== selection.labels.length
  )
    return 'Choose up to six distinct public labels without links or private details.'
  return ''
}

export function parseTabFile(raw: string): TabSelection {
  if (!raw || raw.length > tabFileLimit || new TextEncoder().encode(raw).length > tabFileLimit)
    throw new Error('Choose a tab selection smaller than 24 KB.')
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new Error('This is not a OpenDawn selection. Choose a selection file or use Paste text.')
  }
  const problem = tabProblem(value)
  if (problem) throw new Error(problem)
  return value as TabSelection
}

export function tabEvidence(source: BrowserSource, labels: string[]) {
  return (
    source.text +
    (labels.length ? '\n\nVisible link labels\n' + labels.map((label) => '• ' + label).join('\n') : '')
  )
}
