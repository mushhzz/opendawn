import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Connector, SourceItem } from '../shared/connectors.ts'
import {
  availablePlugins,
  accessLabel,
  connected,
  iconFor,
  linkFor,
  sourceDate,
  toggleService,
  visibleConnections,
} from '../src/plugins/registry.ts'

test('plugin choices reflect actual grants, distinct accounts and repeatable local connectors', () => {
  const account: Connector = {
    id: 'account',
    kind: 'google',
    name: 'sarah@example.com',
    createdAt: '2026-06-01T12:00:00Z',
    sources: ['file', 'mail'],
    google: { services: ['drive', 'gmail'] },
    actions: [],
  }
  const folder: Connector = {
    id: 'folder',
    kind: 'folder',
    name: 'Málaga notes',
    path: '/Docs/Málaga',
    createdAt: account.createdAt,
    sources: ['file', 'mail', 'event'],
    actions: ['create_file'],
  }
  const inbox: Connector = { ...folder, id: 'inbox', name: 'Local inbox', path: '/Docs/inbox', builtin: 'inbox' }
  const server: Connector = {
    id: 'mcp',
    kind: 'mcp',
    name: 'Calendar tools',
    origin: 'http://localhost:8080',
    createdAt: account.createdAt,
    sources: ['tool'],
    tools: [{ name: 'read_schedule', description: 'Look up a date', inputSchema: {} }],
    actions: ['call_tool'],
  }
  const list = [account, folder, inbox, server]
  assert.equal(iconFor(account), 'google')
  assert.equal(iconFor({ ...account, google: { services: ['drive'] } }), 'drive')
  assert.deepEqual(visibleConnections(list, 'sarah Drive'), [account])
  assert.deepEqual(visibleConnections(list, 'malaga'), [folder])
  assert.deepEqual(visibleConnections(list, 'read_schedule'), [server])
  assert.deepEqual(visibleConnections(list, '', 'mail'), [account, folder, inbox])
  assert.deepEqual(
    availablePlugins(list).map((p) => p.key),
    ['folder', 'calendar', 'github', 'slack', 'notion', 'hubspot', 'calendly', 'microsoft', 'mcp', 'examples'],
  )
  assert.deepEqual(
    availablePlugins(list, '', 'file').map((p) => p.key),
    ['folder', 'notion', 'examples'],
  )
  assert.deepEqual(
    availablePlugins([], 'Google').map((p) => p.key),
    ['drive', 'calendar'],
  )
})

test('switching a Google service off and back on never brings back its write scope', () => {
  const both = { services: ['gmail', 'calendar'] as ('gmail' | 'calendar')[], sendMail: true, createEvents: true }
  const withoutGmail = toggleService(both, 'gmail')
  assert.deepEqual(withoutGmail, { services: ['calendar'], sendMail: false, createEvents: true })
  assert.equal(toggleService(withoutGmail, 'gmail').sendMail, false)
  const withoutCalendar = toggleService(both, 'calendar')
  assert.equal(toggleService(withoutCalendar, 'calendar').createEvents, false)
  assert.deepEqual(toggleService(withoutCalendar, 'gmail'), { services: [], sendMail: false, createEvents: false })
  const archive = { ...both, modifyInbox: true }
  assert.equal(toggleService(archive, 'calendar').modifyInbox, true)
  assert.equal(!!toggleService(toggleService(archive, 'gmail'), 'gmail').modifyInbox, false)
})

const item: SourceItem = {
  id: 'opaque',
  connectorId: 'id',
  kind: 'event',
  source: 'calendar',
  title: 'Meeting',
  snippet: '',
  date: '2026-10-04T03:30:00.000Z',
}
test('source dates stay in the selected timezone and use exclusive all-day boundaries', () => {
  const event = { ...item, start: '2026-10-04', end: '2026-10-05', allDay: true }
  const rendered = sourceDate(event, 'America/Los_Angeles', true)
  assert.match(rendered, /Oct 4, 2026 · All day/)
  assert.equal(rendered, sourceDate(event, 'Australia/Melbourne', true))
  assert.match(sourceDate({ ...event, end: '2026-10-06' }, 'UTC', true), /Oct 4.*5, 2026 · All day/)
  assert.match(sourceDate(item, 'Australia/Melbourne'), /Oct 4.*2:30/)
  assert.match(sourceDate(item, 'America/Los_Angeles'), /Oct 3.*8:30/)
  assert.equal(sourceDate({ ...item, date: 'invalid' }, 'UTC'), '')
})

test('source links only accept HTTPS originals without embedded credentials', () => {
  for (const url of [
    'file:///tmp/a',
    'http://localhost',
    'javascript:alert(1)',
    '//example.org',
    'tampered',
    'https://name:password@example.com',
  ]) {
    assert.equal(linkFor({ ...item, url }), undefined)
  }
  const url = 'https://calendar.google.com/calendar/event?eid=sample'
  assert.equal(linkFor({ ...item, url }), url)
})

test('Apple plugins appear only on supported hosts and keep list, permission and date states distinct', () => {
  const reminder: Connector = {
    kind: 'apple',
    apple: 'reminders',
    appleStatus: 'connected',
    id: 'incomplete',
    name: 'Apple Reminders',
    createdAt: '2026-05-11T17:00:00Z',
    actions: [],
    sources: ['reminder'],
  }
  assert.deepEqual(availablePlugins([], 'Apple'), [])
  assert.deepEqual(
    availablePlugins([], 'Apple', undefined, true).map((p) => p.key),
    ['apple-calendar', 'apple-reminders'],
  )
  assert.deepEqual(
    availablePlugins([reminder], 'Apple', undefined, true).map((p) => p.key),
    ['apple-calendar'],
  )
  assert.equal(iconFor(reminder), 'apple-reminders')
  assert.equal(connected(reminder), true)
  assert.equal(connected({ ...reminder, appleStatus: 'offline' }), false)
  assert.match(accessLabel({ ...reminder, appleStatus: 'denied' }), /Permission/)
  const r: SourceItem = { ...item, kind: 'reminder', allDay: true, due: '2026-10-04' }
  assert.equal(sourceDate(r, 'America/Los_Angeles'), 'Due Oct 4')
  assert.equal(sourceDate(r, 'Australia/Melbourne', true), 'Oct 4, 2026')
  assert.equal(sourceDate({ ...r, due: undefined }, 'UTC'), 'No due date')
})
