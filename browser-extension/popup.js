import { captureSelection } from './capture.js'

const byId = (id) => document.getElementById(id)
const start = byId('start'),
  review = byId('review'),
  inspect = byId('inspect')
const title = byId('name'),
  text = byId('selection'),
  links = byId('links'),
  choices = byId('choices')
const unsafe =
  /(?:[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]|https?:\/\/|file:\/|(?:chrome|edge|chrome-extension):|www\.|(?:^|\s)\S+@\S+\.\S+|[?&#][^\s=&?#]{1,100}=|:~:text|(?:password|passcode|secret|token|api[ _-]?key|authorization|cookie|session(?:id)?|otp)\s*[:=]|\b(?:bearer|basic)\s+[\w+/.-]{6,}|-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:sk-|ghp_|github_pat_|AKIA|xox[baprs]-)[\w-]{8,}|[\da-f]{32,}|[a-z\d+/_=-]{48,}|(?:\d[ -]?){13,})/i
let source = ''

function message(problem = '', status = '') {
  for (const [id, info] of [
    ['problem', problem],
    ['status', status],
  ]) {
    const node = byId(id)
    node.textContent = info
    node.hidden = !info
  }
}
function clear() {
  source = ''
  byId('site').textContent = ''
  text.value = title.value = ''
  choices.replaceChildren()
  review.hidden = true
  start.hidden = false
  byId('include').checked = false
  message()
}

function show(capture) {
  source = capture.url
  byId('site').textContent = source
  title.value = unsafe.test(capture.title) ? new URL(source).hostname : capture.title
  text.value = capture.text
  choices.replaceChildren()
  for (const item of capture.labels) {
    if (unsafe.test(item)) continue
    const label = document.createElement('label'),
      box = document.createElement('input')
    label.className = 'check'
    box.type = 'checkbox'
    box.value = item
    label.append(box, document.createTextNode(item))
    choices.append(label)
  }
  links.hidden = !choices.childElementCount
  start.hidden = true
  review.hidden = false
  byId('heading').focus()
  validate()
}

function validate() {
  const name = title.value.trim(),
    excerpt = text.value.trim()
  const error =
    !name || !excerpt
      ? 'Include a title and selected text.'
      : unsafe.test(name) || unsafe.test(excerpt)
        ? 'Remove links, keys, credentials and private identifiers before copying or saving.'
        : ''
  byId('save').disabled = byId('copy').disabled = !!error
  message(error)
  return !error
}

inspect.addEventListener('click', async (event) => {
  if (!event.isTrusted || inspect.disabled) return
  inspect.disabled = true
  message()
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (!Number.isInteger(tab?.id) || tab.incognito) throw new Error()
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] },
      world: 'ISOLATED',
      func: captureSelection,
      args: [byId('include').checked],
    })
    if (result?.frameId !== 0 || !result.result) throw new Error()
    if (result.result.error) message(result.result.error)
    else show(result.result)
  } catch {
    message('This tab is unavailable. Select visible text on a public website and try again.')
  } finally {
    inspect.disabled = false
  }
})

review.addEventListener('input', validate)
byId('back').addEventListener('click', () => {
  clear()
  inspect.focus()
})
function serialize() {
  return JSON.stringify({
    format: 'opendawn-tab-v1',
    url: source,
    title: title.value.trim().replace(/\s+/gu, ' '),
    text: text.value.trim(),
    labels: Array.from(choices.querySelectorAll('input:checked'), (box) => box.value),
  })
}
byId('copy').addEventListener('click', async (event) => {
  if (!event.isTrusted || !source || !validate()) return
  try {
    await navigator.clipboard.writeText(serialize())
    message('', 'Copied. Paste into Share a tab in OpenDawn. Clear the clipboard when finished.')
  } catch {
    message('Clipboard access is unavailable. Use Save file instead.')
  }
})
byId('save').addEventListener('click', (event) => {
  if (!event.isTrusted || !source || !validate()) return
  const url = URL.createObjectURL(new Blob([serialize()], { type: 'application/json' }))
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = 'opendawn-selection.json'
    link.click()
    message('', 'Choose the file in OpenDawn. Delete the copy when you’re through.')
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1500)
  }
})
window.addEventListener('pagehide', clear)
