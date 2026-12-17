import { phonePermissions } from './permissions.js'

// A separate, same-origin client. Never cache a feed or a review. Push
// subscriptions belong to the browser and require individual enrollment.
if ('virtualKeyboard' in navigator) {
  const viewport = document.querySelector('meta[name="viewport"]')
  if (viewport && !viewport.content.includes('interactive-widget='))
    viewport.content += ',interactive-widget=resizes-content'
}
const $ = (id) => document.getElementById(id)
const text = (id, value) => {
  $(id).textContent = value
}
const element = (tag, content = '', className = '') => {
  const node = document.createElement(tag)
  node.textContent = content
  if (className) node.className = className
  return node
}
const labels = {
  later: 'Saved for later',
  queued: 'Queued',
  working: 'Working',
  input: 'Needs your input',
  review: 'Ready for review',
  done: 'Resolved',
  failed: 'Failed',
  stopped: 'Stopped',
}
const b64 = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
let device
let transient = false
let feed
let channel
let view = 'chat'
let previewKey
let generation = 0
let timer
let sending = false
let lastWrite
let localForget = false
let parked = false
let fingerprint = ''
const drafts = new Map()
const permissions = phonePermissions({ call, refresh, getFeed: () => feed, getDevice: () => device, b64, clock })

async function keyRecord(method, record) {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open('opendawn-phone-v1', 1)
    opening.onupgradeneeded = () => opening.result.createObjectStore('device')
    opening.onerror = opening.onblocked = () => reject(new Error('Storage is unavailable.'))
    opening.onsuccess = () => {
      const db = opening.result
      try {
        const tx = db.transaction('device', method === 'read' ? 'readonly' : 'readwrite')
        const keys = tx.objectStore('device')
        const existing = keys.get('current')
        existing.onsuccess = () => {
          if (method === 'forget' && existing.result?.id === record.id) keys.delete('current')
          if (method === 'store') keys.put(record, 'current')
        }
        tx.oncomplete = () => resolve(existing.result)
        tx.onerror = tx.onabort = () => reject(new Error('Storage is unavailable.'))
      } catch (error) {
        reject(error)
      } finally {
        db.close()
      }
    }
  })
}

async function api(path, data, timeout = 15000) {
  const response = await fetch('/api/' + path, {
    body: JSON.stringify(data),
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-OpenDawn-Phone': '1' },
    credentials: 'omit',
    mode: 'same-origin',
    // WebKit otherwise replaces the Origin on same-origin POSTs with
    // "null" under the shell's default no-referrer policy.
    referrerPolicy: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  })
  const body = await response.json()
  if (!response.ok) {
    const error = new Error(typeof body.error === 'string' ? body.error : 'Check the private connection.')
    error.status = response.status
    throw error
  }
  return body
}

async function call(command) {
  const key = device
  const { nonce } = await api('challenge', { device: key.id })
  const payload = JSON.stringify(command)
  const raw = JSON.stringify(['opendawn-phone-v1', location.origin, key.id, nonce, payload])
  const proof = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key.key,
    new TextEncoder().encode(raw),
  )
  if (key !== device) throw new Error('The phone has disconnected.')
  return api(
    'request',
    { device: key.id, nonce, payload, proof: b64(proof) },
    command.type === 'decideMail' ? 70000 : 15000,
  )
}

function cancelPoll() {
  generation++
  clearTimeout(timer)
}
function conceal() {
  cancelPoll()
  permissions.conceal()
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close()
  $('space').hidden = true
  $('work').hidden = true
  $('stream').replaceChildren()
  $('channel-list').replaceChildren()
  $('draft').value = ''
  for (const id of [
    'channel-name',
    'problem',
    'action-status',
    'device-name',
    'device-status',
    'chat-mode',
    'task-mode',
    'work-mode',
  ])
    text(id, '')
  feed = undefined
  previewKey = undefined
  fingerprint = ''
}
function welcome(note, showForm = false, offline = false) {
  conceal()
  $('start').hidden = false
  $('pair').hidden = !showForm
  $('offline').hidden = !offline
  text('welcome-status', note)
}
function pairScreen(note = 'Enter the code in OpenDawn on your computer.') {
  welcome(note, true)
  $('code').value = ''
  text('pair-error', '')
}
async function forget(note) {
  const previous = device
  device = undefined
  channel = undefined
  lastWrite = undefined
  transient = false
  view = 'chat'
  drafts.clear()
  pairScreen(note)
  if (previous) {
    const stored = await keyRecord('forget', previous).catch(() => previous)
    if (!stored || stored.id === previous.id) await permissions.forget()
  }
}
$('pair').addEventListener('submit', async (e) => {
  e.preventDefault()
  const submit = $('pair').querySelector('button')
  if (submit.disabled) return
  const name = $('name').value.trim(),
    code = $('code').value.replaceAll(' ', '')
  if (!name || !/^\d{8}$/.test(code)) {
    text('pair-error', 'Enter a phone name and the eight digits from your computer.')
    return
  }
  submit.disabled = true
  text('pair-error', '')
  try {
    const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])
    const key = b64(await crypto.subtle.exportKey('spki', keys.publicKey))
    const paired = await api('pair', { code, name, key })
    $('code').value = ''
    $('name').value = 'My phone'
    device = { id: paired.id, key: keys.privateKey }
    try {
      await keyRecord('store', device)
    } catch {
      transient = true
    }
    welcome('Reading your shared channels…')
    await refresh()
  } catch (error) {
    text(
      'pair-error',
      error.status ? error.message : 'Check Tailscale, the private address and the computer, then try again.',
    )
  } finally {
    submit.disabled = false
  }
})

function date(at) {
  return new Date(at).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    weekday: 'short',
    timeZone: feed.timezone,
  })
}
function clock(at) {
  return new Date(at).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: feed.timezone,
  })
}
function bubble(m) {
  const block = element('div')
  const card = element('div', '', m.role === 'user' ? 'turn mine' : 'turn')
  if (m.brief) {
    block.append(element('p', 'Brief · ' + clock(m.at), 'brief-label'))
    card.classList.add('briefing')
    if (m.brief.calendar) card.append(element('p', m.brief.calendar, 'calendar'))
    if (m.brief.items.length) {
      const list = element('ul')
      for (const item of m.brief.items) {
        const row = element('li')
        row.append(element('strong', item.title), document.createTextNode(' · ' + item.detail))
        list.append(row)
      }
      card.append(list)
    }
  } else {
    const value = m.text || (m.status === 'queued' ? 'Waiting to start…' : 'Writing…')
    card.append(element('p', value))
  }
  if (m.warning) card.append(element('p', m.warning, 'hint'))
  card.setAttribute('aria-label', (m.role === 'user' ? 'You' : 'OpenDawn') + ' at ' + clock(m.at))
  block.append(card)
  return block
}
function empty(title, hint) {
  const block = element('div', '', 'empty')
  block.append(element('h2', title), element('p', hint, 'hint'))
  return block
}

const phases = {
  planning: 'Making a plan',
  ready: 'Review the plan',
  running: 'Working',
  paused: 'Paused',
  blocked: 'Needs your input',
  complete: 'Ready for review',
  cancelled: 'Cancelled',
}
const types = { document: 'Document', slides: 'Presentation', sheet: 'Sheet', data: 'Data' }

function changeView(next, key) {
  const work = view === 'work' || next === 'work'
  text('problem', '')
  text('action-status', '')
  if (work) {
    cancelPoll()
    previewKey = key
    // Revalidate with the desktop on every open. Never keep a preview
    // mounted or in the cached feed after the reader closes.
    delete feed.work
    delete feed.digest
  }
  view = next
  draw(true)
  if (work) {
    $('stream').focus({ preventScroll: true })
    void refresh()
  }
}

function goalRow(item) {
  const card = element('article', '', 'goal-row ' + item.phase)
  const state = element('div', '', 'goal-state')
  state.append(element('strong', phases[item.phase]), element('span', date(item.at) + ' · ' + clock(item.at)))
  card.append(state, element('h3', item.title || 'Private goal'))
  if (item.total) {
    const meter = element('progress')
    meter.max = item.total
    meter.value = item.completed
    meter.setAttribute('aria-label', 'Steps completed')
    const description = item.completed + ' of ' + item.total + (item.total === 1 ? ' step' : ' steps')
    card.append(meter, element('p', description + (item.step ? ' · ' + item.step : ''), 'hint'))
  }
  return card
}

function resultRow(item) {
  const button = element('button', '', 'result-row')
  button.type = 'button'
  const copy = element('span')
  const label = types[item.kind] + ' · Version ' + item.version + ' · ' + date(item.at)
  copy.append(element('strong', item.title), element('span', label, 'hint'))
  const chevron = element('span', '›')
  chevron.setAttribute('aria-hidden', 'true')
  button.append(copy, chevron)
  button.addEventListener('click', () => changeView('work', item.key))
  return button
}

function spreadsheet(item) {
  const container = element('div', '', 'table-scroll')
  container.setAttribute('role', 'region')
  container.setAttribute('aria-label', 'Table preview')
  container.tabIndex = 0
  const table = element('table')
  table.setAttribute('aria-label', item.title)
  const head = table.createTHead().insertRow()
  for (const cell of item.cells[0]) {
    const th = element('th', cell || '—')
    th.scope = 'col'
    head.append(th)
  }
  const body = table.createTBody()
  for (const cells of item.cells.slice(1)) {
    const row = body.insertRow()
    for (const cell of cells) {
      const td = row.insertCell()
      td.textContent = cell
      if (/^[-+]?[$£€¥]?[\d,.]+%?$/.test(cell)) td.className = 'number'
    }
  }
  container.append(table)
  return container
}

function tableHint() {
  const table = $('stream').querySelector('.table-scroll')
  const hint = $('stream').querySelector('.swipe-note')
  if (table && hint) hint.hidden = table.scrollWidth <= table.clientWidth + 1
}
window.addEventListener('resize', tableHint)

function workView(content) {
  const work = feed.work
  if (previewKey) {
    const back = element('button', '‹  All work', 'work-back')
    back.type = 'button'
    back.addEventListener('click', () => changeView('work'))
    content.append(back)
  }
  if (!work) {
    const loading = element('p', 'Checking with your computer…', 'hint')
    loading.setAttribute('role', 'status')
    content.append(loading)
    return
  }
  if (previewKey) {
    const item = work.preview
    if (!item || item.key !== previewKey) {
      content.append(empty('Preview unavailable', 'This result changed or is no longer shared.'))
      return
    }
    const reader = element('article', '', 'work-reader')
    const label = types[item.kind] + ' · Version ' + item.version + ' · ' + date(item.at)
    reader.append(element('p', label, 'hint'), element('h2', item.title))
    if (item.cells) {
      reader.append(
        spreadsheet(item),
        element('p', 'Swipe across to see all ' + item.cells[0].length + ' columns.', 'hint swipe-note'),
      )
    } else reader.append(element('p', item.text, 'work-text'))
    if (item.truncated)
      reader.append(element('p', 'Shortened preview. Open the full result on your computer.', 'hint'))
    content.append(reader)
    return
  }
  if (work.goals) {
    content.append(element('h2', 'Goals'))
    if (work.goals.length) {
      content.append(element('p', 'Review or steer a goal on your computer.', 'hint'))
      for (const item of work.goals) content.append(goalRow(item))
    } else content.append(element('p', 'No recent goals in this channel.', 'hint'))
  }
  if (work.results) {
    content.append(element('h2', 'Make previews', 'results-heading'))
    if (work.results.length) {
      for (const item of work.results) content.append(resultRow(item))
    } else
      content.append(element('p', 'No current previews. Edited or removed results stop appearing here.', 'hint'))
  }
}

function draw(force = false) {
  const stream = $('stream')
  permissions.update(feed, transient)
  $('work').hidden = !feed.workAccess
  if (view === 'work' && !feed.workAccess) {
    view = 'chat'
    previewKey = undefined
    force = true
  }
  const scopes = [feed.workAccess?.goals && 'goal progress', feed.workAccess?.results && 'selected Make previews']
  text(
    'work-mode',
    feed.workAccess ? 'Read-only access to ' + scopes.filter(Boolean).join(' and ') + ' in this channel.' : '',
  )
  const mark = view + feed.digest
  if (!force && mark === fingerprint) return
  const first = !fingerprint || force
  fingerprint = mark
  const follow = first || stream.scrollHeight - stream.scrollTop - stream.clientHeight < 72
  const top = stream.scrollTop
  const left = stream.querySelector('.table-scroll')?.scrollLeft
  const current = feed.channels.find((c) => c.id === feed.selected)
  text('channel-name', current?.id === 'everything' ? '' : current?.title || 'No shared channels')
  text('storage', transient ? 'This connection lasts until you close the page.' : '')
  for (const button of document.querySelectorAll('nav button')) {
    if (button.id === view) button.setAttribute('aria-current', 'page')
    else button.removeAttribute('aria-current')
  }
  const content = document.createDocumentFragment()
  const tab = { chat: 'Chat', brief: 'Brief', tasks: 'Tasks', work: 'Work' }[view]
  stream.setAttribute('aria-label', tab)
  if (!current) {
    content.append(empty('No shared channels', 'Choose active channels under Computers on your computer.'))
  } else if (view === 'chat') {
    if (!feed.turns.length)
      content.append(
        empty(
          'Start here',
          feed.model
            ? 'Ask a question or continue on your computer.'
            : 'Messages from this channel will appear here.',
        ),
      )
    let previous = ''
    for (const m of feed.turns) {
      const day = date(m.at)
      if (day !== previous && (previous || day !== date(Date.now()))) content.append(element('p', day, 'day'))
      previous = day
      content.append(bubble(m))
    }
  } else if (view === 'work') {
    workView(content)
  } else if (view === 'tasks') {
    if (!feed.tasks.length)
      content.append(
        empty(
          'No tasks here',
          feed.saveTasks
            ? 'Save an idea for later or choose another channel.'
            : 'Add a task on your computer or choose another channel.',
        ),
      )
    else {
      content.append(
        element('h2', 'Tasks'),
        element('p', 'Open OpenDawn on your computer to start work or review an action.', 'hint'),
      )
      for (const item of feed.tasks) {
        const row = element('div', '', 'task ' + item.status)
        const body = element('div')
        body.append(
          element('p', item.title),
          element(
            'p',
            (item.priority ? 'Priority · ' : '') + (labels[item.status] || 'Task') + ' · ' + date(item.at),
            'hint',
          ),
        )
        row.append(body)
        content.append(row)
      }
    }
  } else {
    if (feed.brief) content.append(element('h2', date(feed.brief.at)), bubble(feed.brief))
    else content.append(empty('No brief yet', 'Your latest brief or check-in from this channel will appear here.'))
  }
  stream.replaceChildren(content)
  const table = stream.querySelector('.table-scroll')
  if (table) {
    if (!first && left) table.scrollLeft = left
    tableHint()
  }
  const compose = Boolean(current && (view === 'chat' ? feed.model : view === 'tasks' ? feed.saveTasks : false))
  $('write').hidden = !compose
  const choice = view === 'chat' ? 'Ask OpenDawn' : 'Save a task for later'
  $('draft').setAttribute('aria-label', choice)
  $('draft').placeholder = choice
  $('send').setAttribute('aria-label', choice)
  if (first) $('draft').value = drafts.get(draftId()) || ''
  updateActions()
  if (first || (view === 'chat' && follow)) stream.scrollTop = view === 'chat' ? stream.scrollHeight : 0
  else stream.scrollTop = top
}
function draftId() {
  return view + '@' + channel
}
function updateActions() {
  const stop = view === 'chat' && feed?.activity?.canStop
  $('send').hidden = Boolean(stop)
  $('stop').hidden = !stop
  $('draft').readOnly = sending
  $('send').disabled = sending || !$('draft').value.trim() || Boolean(view === 'chat' && feed?.activity)
  $('stop').disabled = sending
  $('pick').disabled = sending
  for (const button of document.querySelectorAll('nav button')) button.disabled = sending
  const draft = $('draft')
  draft.rows = 1
  if (draft.value && !$('write').hidden)
    draft.rows = Math.min(5, Math.max(1, Math.ceil((draft.scrollHeight - 10) / 22)))
}
async function refresh() {
  if (!device || document.hidden || parked) return
  cancelPoll()
  const step = generation
  try {
    const work = view === 'work' && channel ? { result: previewKey } : undefined
    const next = await call({ type: 'feed', channel, since: feed?.digest, work })
    if (generation !== step || !device || document.hidden || parked) return
    const changed = !next.unchanged && next.selected !== channel
    if (!next.unchanged) {
      if (changed) previewKey = undefined
      if (JSON.stringify(feed?.channels) !== JSON.stringify(next.channels)) {
        $('channels').close()
        $('channel-list').replaceChildren()
        if (lastWrite && !next.channels.some((c) => c.id === lastWrite.channel)) lastWrite = undefined
        for (const id of drafts.keys()) if (!next.channels.some((c) => id.endsWith('@' + c.id))) drafts.delete(id)
      }
      channel = next.selected
      feed = next
    }
    $('start').hidden = true
    $('space').hidden = false
    draw(changed)
    // If the selected room disappeared, the original request was not
    // permitted to include work from the new channel. Recheck that channel.
    if (view === 'work' && changed && !feed.work) return refresh()
    timer = setTimeout(
      refresh,
      feed.activity || feed.turns.some((m) => m.status === 'writing' || m.status === 'queued') ? 1400 : 8000,
    )
  } catch (error) {
    if (generation !== step || !device) return
    if (error.status === 401)
      return forget('This pairing has expired or was revoked. Pair again from your computer.')
    welcome('Check your Tailscale connection and make sure OpenDawn is running on your computer.', false, true)
  }
}

$('draft').addEventListener('input', () => {
  drafts.set(draftId(), $('draft').value)
  updateActions()
  text('problem', '')
  text('action-status', '')
})
async function perform(data) {
  if (sending || !device || !feed) return
  sending = true
  const operation = device
  const key = draftId()
  const before = generation
  updateActions()
  text('problem', '')
  text('action-status', '')
  try {
    await call(data)
    if (device !== operation) return
    if (data.type !== 'stop') {
      lastWrite = undefined
      drafts.delete(key)
      if (draftId() === key) $('draft').value = ''
    }
    if (!document.hidden && feed) {
      text(
        'action-status',
        data.type === 'save' ? 'Saved for later.' : data.type === 'stop' ? 'Reply stopped.' : '',
      )
      fingerprint = ''
      await refresh()
    }
  } catch (error) {
    if (device !== operation) return
    if (error.status === 401) return forget('Pair this phone again from your computer.')
    if (generation === before || feed)
      text('problem', error.status ? error.message : 'Connection interrupted. Check the channel before you retry.')
  } finally {
    sending = false
    updateActions()
  }
}
$('write').addEventListener('submit', (event) => {
  event.preventDefault()
  const value = $('draft').value.trim()
  if (!feed || $('write').hidden || !value || $('send').disabled || $('send').hidden) return
  const type = view === 'chat' ? 'ask' : 'save'
  if (!lastWrite || lastWrite.text !== value || lastWrite.type !== type || lastWrite.channel !== channel)
    lastWrite = { type, channel, text: value, request: crypto.randomUUID() }
  void perform(lastWrite)
})
$('stop').addEventListener('click', () => {
  if (feed?.activity?.canStop) void perform({ type: 'stop', output: feed.activity.id })
})
for (const button of document.querySelectorAll('nav button')) {
  button.addEventListener('click', () => {
    if (!feed || sending) return
    changeView(button.id)
  })
}
$('pick').addEventListener('click', () => {
  if (!feed) return
  const list = $('channel-list')
  list.replaceChildren()
  for (const item of feed.channels) {
    const button = element('button', item.title)
    if (item.id === channel) button.setAttribute('aria-current', 'true')
    button.addEventListener('click', () => {
      $('channels').close()
      if (channel !== item.id) {
        channel = item.id
        welcome('Reading this channel…')
        void refresh()
      }
    })
    list.append(button)
  }
  $('channels').showModal()
})
$('profile').addEventListener('click', () => {
  if (!feed) return
  text('device-name', feed.device.name)
  text(
    'device-status',
    'Device ' +
      feed.device.id.slice(-6) +
      ' · Paired until ' +
      date(feed.device.expires) +
      ' · Times in ' +
      feed.timezone,
  )
  text(
    'chat-mode',
    feed.model
      ? 'Chat uses ' +
          feed.model +
          ' on your computer. It can read recent text here but cannot use tools or perform actions.'
      : 'Chat is read-only on this phone.',
  )
  text(
    'task-mode',
    feed.saveTasks ? 'Save tasks here and start them on your computer.' : 'Tasks are read-only on this phone.',
  )
  permissions.update(feed, transient)
  $('about').showModal()
})
function confirmDisconnect(local) {
  localForget = local
  text('confirm-title', local ? 'Forget this phone?' : 'Disconnect this phone?')
  text(
    'confirm-text',
    local
      ? 'This removes the key from this browser. Also revoke this device in Computers when you are back at your computer.'
      : 'This stops pending phone questions and removes access. Your chat history and saved tasks stay on your computer.',
  )
  text('remove-now', local ? 'Forget this phone' : 'Disconnect')
  text('confirm-error', '')
  $('confirm').showModal()
}
$('forget').addEventListener('click', () => confirmDisconnect(true))
$('remove').addEventListener('click', () => {
  $('about').close()
  confirmDisconnect(false)
})
$('cancel').addEventListener('click', () => $('confirm').close())
$('remove-now').addEventListener('click', async () => {
  const button = $('remove-now')
  button.disabled = true
  try {
    if (!localForget) await call({ type: 'disconnect' })
    await forget('To reconnect, get a new code on your computer.')
  } catch (error) {
    if (error.status === 401) return forget('This phone is no longer paired.')
    text('confirm-error', 'Check your connection or revoke this phone on your computer.')
  } finally {
    button.disabled = false
  }
})
$('refresh').addEventListener('click', () => refresh())
$('retry').addEventListener('click', async () => {
  welcome('Reconnecting…')
  await refresh()
})
function pause() {
  parked = true
  if (device) welcome('Checking access…')
  $('code').value = ''
}
function resume() {
  if (!parked || document.hidden) return
  parked = false
  if (device) void refresh()
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pause()
  else resume()
})
window.addEventListener('pagehide', pause)
window.addEventListener('pageshow', resume)
async function start() {
  if (!window.isSecureContext || !crypto.subtle || !crypto.randomUUID || !AbortSignal.timeout) {
    welcome('Open the private HTTPS address in an up-to-date browser to pair this phone.')
    return
  }
  try {
    device = await keyRecord('read')
  } catch {
    transient = true
  }
  if (!device) pairScreen()
  else if (document.hidden) pause()
  else await refresh()
}
void start()
