import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { chromium, webkit } from 'playwright'
import { application, listen } from '../server/app.ts'
import { ConnectionStore } from '../server/connectors/storage.ts'
import type { Workspace } from '../shared/app.ts'
import { workCallback } from '../shared/connectors.ts'
import { github, slack, notion, hubspot, calendly, workFixture } from './work-fixture.ts'
import { microsoftFixture } from './microsoft-fixture.ts'
import { appFixture } from './harness.ts'
import { authorize, clearWorkRegistrations, hidden, workOAuthFixture } from './work-oauth-fixture.ts'

async function bundle() {
  const { build } = await import('vite')
  const entry = 'virtual:plugins-test'
  const result = await build({
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    build: { write: false, assetsInlineLimit: 1_000_000, rolldownOptions: { input: entry } },
    plugins: [
      {
        name: 'plugins-test-screen',
        resolveId(id) {
          if (id === entry) return entry
        },
        load(id) {
          if (id !== entry) return
          return `
          import {createRoot} from 'react-dom/client'
          import {createElement as h, StrictMode} from 'react'
          import {Provider} from '@radix-ui/react-tooltip'
          import {WorkspaceProvider,useApp} from '/src/workspace.tsx'
          import '/src/styles.css'
          import {Plugins,Sources,Source,Review} from '/src/plugins/index.tsx'
          function Screen(){
            const {overlay,open,addition,data}=useApp()
            const Active={plugins:Plugins,sources:Sources,source:Source,review:Review}[overlay?.name]
            return h('main',{},
              h('button',{onClick:()=>open({name:'plugins'})},'Show plugins'),
              h('button',{onClick:()=>open({name:'sources'})},'Show sources'),
              ...['send_email','create_file','create_event','open_browser'].map(type=>
                h('button',{key:type,onClick:()=>open({name:'review',type})},'New '+type)),
              ...data.approvals.map(a=>h('button',{key:a.id,onClick:()=>open({name:'review',id:a.id})},'Edit '+a.action.type)),
              addition&&h('button',{onClick:()=>open({name:'source',id:addition.sourceId})},'Open citation'),
              h('output',{},JSON.stringify({addition,overlay})),
              Active?h(Active,overlay):null)
          }
          createRoot(document.getElementById('root')).render(h(StrictMode,{},h(Provider,{},h(WorkspaceProvider,{},h(Screen)))))
        `
        },
      },
    ],
  })
  assert.ok('output' in result)
  const js = result.output.find((f) => f.type === 'chunk' && f.isEntry)
  const css = result.output.find((f) => f.type === 'asset' && f.fileName.endsWith('.css'))
  assert.ok(js?.type === 'chunk' && css?.type === 'asset')
  return { js: js.code, css: css.source }
}

test(
  'Plugins, Sources and Review use real loopback fixtures without dispatching actions',
  // Covers both narrow and desktop layouts and all six opt-in provider setup paths.
  { skip: process.getuid?.() === 0, timeout: 120_000 },
  async (t) => {
    clearWorkRegistrations(t)
    const frame = await bundle()
    const dir = mkdtempSync(join(tmpdir(), 'opendawn-plugins-ui-'))
    const folder = mkdtempSync(join(tmpdir(), 'opendawn-plugins-notes-'))
    const local = await application({ dir, worker: false })
    const initialMessageCount = local.store.all('messages').length
    const toolCalls: string[] = []
    const mcp = createServer(async (req, res) => {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const { id, method } = JSON.parse(Buffer.concat(chunks).toString())
      toolCalls.push(method)
      if (!id) return res.writeHead(202).end()
      const result =
        method === 'initialize'
          ? { protocolVersion: '2025-06-18', capabilities: { tools: {} } }
          : {
              tools: [
                { name: 'read_schedule', description: 'View a sample schedule', inputSchema: { type: 'object' } },
              ],
            }
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })
    t.after(async () => {
      mcp.closeAllConnections()
      mcp.close()
      await local.close()
      rmSync(dir, { recursive: true, force: true })
      rmSync(folder, { recursive: true, force: true })
    })
    writeFileSync(
      join(folder, 'memo.md'),
      '# Product notes\n\nNothing in this note should execute. <script>alert(1)</script>',
    )
    const origin = await listen(local.server)
    const endpoint = await listen(mcp)
    const browser = await chromium.launch({ headless: true, chromiumSandbox: true })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(5000)
    const errors: string[] = []
    const unexpected: string[] = []
    let allowProposals = false
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url())
      if (
        url.origin !== origin ||
        (!allowProposals && url.pathname.startsWith('/api/approvals')) ||
        url.pathname.endsWith('/decide') ||
        ['/api/messages', '/api/connectors/google'].includes(url.pathname)
      ) {
        unexpected.push(req.url())
        return route.abort()
      }
      if (url.pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body:
            '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' +
            frame.css +
            '</style><div id="root"></div><script type="module" src="/ui.js"></script>',
        })
      if (url.pathname === '/ui.js') return route.fulfill({ contentType: 'text/javascript', body: frame.js })
      return route.continue()
    })
    await page.goto(origin)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const pick = (name: string) => page.locator('.dp-grid').getByText(name, { exact: true }).first().click()
    const fits = async () => {
      const dimensions = await page
        .getByRole('dialog')
        .evaluate((el) => ({ width: el.clientWidth, content: el.scrollWidth }))
      assert.ok(dimensions.content <= dimensions.width + 1, JSON.stringify(dimensions))
    }
    await button('Show plugins').click()
    await page.getByText('1 connected').waitFor()
    assert.equal(await page.getByText('Apple Calendar', { exact: true }).count(), 0)
    await fits()
    await button('Search plugins').click()
    await page.getByRole('textbox', { name: 'Search plugins' }).fill('Gmail')
    await pick('Gmail')
    await page.getByRole('switch', { name: 'Gmail', exact: true }).waitFor()
    const send = page.getByRole('switch', { name: 'Send email' })
    const archive = page.getByRole('switch', { name: 'Archive and restore Gmail messages' })
    assert.equal(await send.getAttribute('aria-checked'), 'false')
    assert.equal(await archive.getAttribute('aria-checked'), 'false')
    await archive.click()
    await page.getByText(/also allows composing, sending and moving mail to Trash/).waitFor()
    assert.equal(await send.getAttribute('aria-checked'), 'false')
    await send.click()
    await page.getByRole('switch', { name: 'Gmail', exact: true }).click()
    await page.getByRole('switch', { name: 'Gmail', exact: true }).click()
    assert.equal(await send.getAttribute('aria-checked'), 'false')
    assert.equal(await archive.getAttribute('aria-checked'), 'false')
    await t.test(
      'work plugins are independently connected and can be disabled for background reads',
      async (inner) => {
        const provider = workFixture(inner)
        for (const [input, name, targetLabel, tokenLabel, search, result] of [
          [
            github,
            'GitHub',
            'Repository',
            'Fine-grained token (optional)',
            'Jacaranda',
            'PR #18 · Quokka follow-up',
          ],
          [
            slack,
            'Slack',
            'Channel ID',
            'Slack bot token',
            'Jacaranda',
            'Please review the Jacaranda release @U0030 & open checklist.',
          ],
          [notion, 'Notion', 'Page link or ID', 'Notion integration token', 'Friday', 'Quokka checklist'],
          [hubspot, 'HubSpot', 'Company or deal link', 'HubSpot service key', 'Melbourne', 'Jacaranda Studio'],
          [
            calendly,
            'Calendly',
            'Calendly account email',
            'Calendly personal access token',
            'Jacaranda',
            'Jacaranda Studio planning',
          ],
        ] as const) {
          await pick(name)
          if (input.service === 'calendly') await page.setViewportSize({ width: 390, height: 844 })
          const target = page.getByLabel(targetLabel, { exact: true })
          const token = page.getByLabel(tokenLabel, { exact: true })
          const toggle = page.getByRole('switch', { name: 'Use in briefings and routines', exact: true })
          await target.fill(input.target)
          assert.equal(await token.getAttribute('type'), 'password')
          assert.equal(await toggle.getAttribute('aria-checked'), 'false')
          await token.fill(input.token!)
          await toggle.click()
          await fits()
          if (input.service === 'slack') {
            provider.slackError = 'missing_scope'
            await button('Connect Slack').click()
            await page.getByRole('alert').filter({ hasText: 'read and history' }).waitFor()
            assert.equal(await token.inputValue(), input.token!)
            provider.slackError = ''
          }
          await button('Connect ' + name).click()
          await button('Browse sources').waitFor()
          assert.equal(await toggle.getAttribute('aria-checked'), 'true')
          const connected = local.worker.kit.list().find((c) => c.kind === input.service)!
          assert.ok(connected.work?.briefs)
          const updated = page.waitForResponse((r) => r.url().endsWith('/briefs'))
          await toggle.click()
          assert.equal((await updated).status(), 200)
          assert.equal(local.worker.kit.list().find((c) => c.id === connected.id)?.work?.briefs, false)
          await button('Browse sources').click()
          await page.getByRole('textbox', { name: 'Search sources' }).fill(search)
          await page.locator('.dp-result-title').filter({ hasText: result }).first().click()
          const original = await page
            .getByRole('link', { name: input.service === 'calendly' ? 'Open Calendly meetings' : 'Open original' })
            .getAttribute('href')
          const actions = {
            notion: 'Extract decisions',
            slack: 'Suggest response',
            github: 'Review next steps',
            hubspot: 'Prepare questions',
            calendly: 'Prepare agenda',
          }
          await button(actions[input.service]).waitFor()
          assert.match(
            original!,
            /^https:\/\/(?:github\.com|fixture\.slack\.com|www\.notion\.so|app-eu1\.hubspot\.com|calendly\.com)\//,
          )
          assert.doesNotMatch(
            (await page.locator('body').textContent())!,
            /hidden notes|private@example.com|secret amount/,
          )
          await fits()
          assert.ok(!(await page.locator('body').textContent())!.includes(input.token!))
          await button('Back to sources').click()
          await button('Manage plugins').click()
          await button('Disconnect').click()
          await button('Disconnect').click()
          await page.getByText('Disconnect ' + connected.name + '?', { exact: true }).waitFor({ state: 'hidden' })
          assert.ok(!local.worker.kit.list().some((c) => c.id === connected.id))
          if (input.service === 'calendly') await page.setViewportSize({ width: 1440, height: 900 })
        }
      },
    )
    await t.test(
      'Microsoft confirms the account before saving access or reading mail and calendar',
      async (inner) => {
        const provider = microsoftFixture(inner)
        local.store.touch()
        await pick('Microsoft 365')
        const begin = button('Continue with Microsoft')
        const mail = page.getByRole('switch', { name: 'Outlook Mail', exact: true })
        const calendar = page.getByRole('switch', { name: 'Outlook Calendar', exact: true })
        const toggle = page.getByRole('switch', { name: 'Use in briefings and routines', exact: true })
        await mail.waitFor()
        assert.equal(await mail.getAttribute('aria-checked'), 'false')
        assert.equal(await calendar.getAttribute('aria-checked'), 'false')
        assert.equal(await toggle.getAttribute('aria-checked'), 'false')
        assert.ok(await begin.isDisabled())
        await mail.click()
        await begin.click()
        await page.getByText('CODE-TEST', { exact: true }).waitFor()
        assert.equal(
          await page.getByRole('link', { name: 'Open Microsoft sign-in' }).getAttribute('href'),
          provider.verification,
        )
        const cancelled = page.waitForResponse((r) => r.url().endsWith('/microsoft/cancel'))
        await button('Cancel').click()
        assert.equal((await cancelled).status(), 204)
        assert.ok(!local.worker.kit.list().some((c) => c.kind === 'microsoft'))
        await calendar.click()
        await page.setViewportSize({ width: 390, height: 844 })
        await fits()
        await begin.click()
        await page.getByText('CODE-TEST', { exact: true }).waitFor()
        await fits()
        await page.getByText('Confirm your account', { exact: true }).waitFor()
        await page.getByText(provider.account, { exact: true }).waitFor()
        assert.equal(await page.getByText('CODE-TEST').count(), 0)
        assert.ok(!local.worker.kit.list().some((c) => c.kind === 'microsoft'))
        assert.ok(
          !provider.urls.some((u) => u.pathname.includes('/calendar/') || u.pathname.includes('/mailFolders/')),
        )
        await fits()
        await button('Connect this account').click()
        await button('Browse sources').waitFor()
        const connector = local.worker.kit.list().find((c) => c.kind === 'microsoft')!
        assert.deepEqual(connector.sources, ['mail', 'event'])
        assert.equal(connector.work?.briefs, false)
        assert.equal(await toggle.getAttribute('aria-checked'), 'false')
        await page.setViewportSize({ width: 1440, height: 900 })
        await button('Browse sources').click()
        await page.getByText('Jacaranda call', { exact: true }).waitFor()
        await page.getByText('Jacaranda launch update', { exact: true }).click()
        await page.getByText('Meet at the dock.', { exact: true }).waitFor()
        await button('Suggest response').waitFor()
        assert.equal(await button('Draft reply').count(), 0)
        assert.equal(
          await page.getByRole('link', { name: 'Open original' }).getAttribute('href'),
          provider.mailLink,
        )
        assert.doesNotMatch((await page.locator('body').textContent())!, /private-|CODE-TEST/)
        await button('Back to sources').click()
        await button('Manage plugins').click()
        await button('Disconnect').click()
        await button('Disconnect').click()
        await page.getByText('Disconnect ' + connector.name + '?', { exact: true }).waitFor({ state: 'hidden' })
        assert.ok(!local.worker.kit.list().some((c) => c.id === connector.id))
      },
    )
    await pick('Examples')
    await button('Add examples').click()
    await button('Browse sources').click()
    await page.getByText('Venue quote needs approval today', { exact: true }).waitFor()
    await button('Email').click()
    const search = page.getByRole('textbox', { name: 'Search sources' })
    await search.fill('catering')
    await page.getByText('Venue quote needs approval today', { exact: true }).click()
    await page
      .locator('.dp-text')
      .getByText(/optional catering/)
      .waitFor()
    await button('Back to sources').click()
    assert.equal(await search.inputValue(), 'catering')
    assert.equal(await button('Email').getAttribute('aria-pressed'), 'true')
    await page.getByText('Venue quote needs approval today', { exact: true }).click()
    await button('Draft reply').click()
    const addition = JSON.parse(await page.locator('output').innerText()).addition
    assert.match(addition.text, /reply to this email/i)
    const detail = await local.worker.kit.detail(addition.sourceId)
    assert.equal(detail.kind, 'mail')
    await button('Open citation').click()
    await button('Use in chat').click()
    assert.equal(JSON.parse(await page.locator('output').innerText()).addition.sourceId, addition.sourceId)
    await page.setViewportSize({ width: 390, height: 844 })
    await button('Show plugins').click()
    await pick('Local folder')
    await page.getByLabel('Folder path').fill(folder)
    await button('Connect folder').click()
    await button('Browse sources').click()
    await page.getByText('Product notes', { exact: true }).click()
    await page
      .locator('.dp-text')
      .getByText(/<script>alert/)
      .waitFor()
    await fits()
    await button('Back to sources').click()
    await button('Manage plugins').click()
    await button('Disconnect').click()
    await button('Cancel').click()
    await button('Disconnect').click()
    await button('Disconnect').click()
    await button('Add custom connector').click()
    await page.getByLabel('Name', { exact: true }).fill('Fixture tools')
    await page.getByLabel('Server URL', { exact: false }).fill(endpoint + '/mcp')
    await page.getByLabel('Bearer token (optional)').fill('test-only-token')
    await fits()
    await button('Connect server').click()
    await page.getByText('read_schedule', { exact: true }).click()
    const review = JSON.parse(await page.locator('output').innerText()).overlay
    assert.equal(review.type, 'call_tool')
    assert.equal(review.tool, 'read_schedule')
    assert.ok(local.worker.kit.list().some((c) => c.id === review.connector))
    assert.deepEqual(toolCalls, ['initialize', 'notifications/initialized', 'tools/list'])
    assert.deepEqual(errors, [])
    assert.deepEqual(unexpected, [])
    assert.equal(local.store.all('messages').length, initialMessageCount)
    assert.equal(local.store.all('approvals').length, 0)
    allowProposals = true
    const save = async (label = 'Review in chat') => {
      await button(label).click()
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
    }
    const form = (name: string) => page.getByLabel(name, { exact: true })
    await form('Arguments').fill('[]')
    await button('Review in chat').click()
    await page.getByText('Arguments must be a JSON object.').waitFor()
    await form('Arguments').fill('{"day":"today"}')
    await button('Format JSON').click()
    await fits()
    await save()
    await button('Edit call_tool').click()
    await form('Arguments').fill('{"day":"tomorrow"}')
    await save('Save changes')
    assert.deepEqual(local.store.all('approvals')[0].action, {
      type: 'call_tool',
      connectorId: review.connector,
      tool: 'read_schedule',
      args: { day: 'tomorrow' },
    })
    assert.ok(!toolCalls.includes('tools/call'))

    // A synthetic WebKit reply and local test records exercise the Mac-only UI with no EventKit access.
    const appleRequests: unknown[] = []
    const appleId = 'apple-reminder-fixture'
    let creation = false
    const appleSource = {
      id: 'signed-fixture',
      kind: 'reminder',
      source: 'Apple Reminders',
      connectorId: appleId,
      title: 'Collect paper',
      list: 'Fixture errands',
      due: '2031-08-03',
      allDay: true,
      date: '2031-08-03T00:00:00Z',
      snippet: 'Scan the receipt',
    }
    await page.route('**/api/state', async (route) => {
      const response = await route.fetch()
      const data: Workspace = await response.json()
      data.options.appleAvailable = true
      for (const c of data.connectors) {
        if (c.id !== appleId) continue
        c.appleStatus = 'connected'
        if (creation) {
          c.actions = ['create_reminder']
          c.appleDestination = 'Local · Test list'
        }
      }
      await route.fulfill({ response, json: data })
    })
    await page.route('**/api/sources', async (route) => {
      if (route.request().postDataJSON()?.connectorId !== appleId) return route.fallback()
      await route.fulfill({ json: { items: [appleSource], errors: [], truncated: false } })
    })
    await page.route('**/api/sources/detail', async (route) => {
      if (route.request().postDataJSON()?.id !== appleSource.id) return route.fallback()
      await route.fulfill({
        json: {
          ...appleSource,
          body: 'Keep the receipt for expenses.',
          ...(creation && {
            appleChange: { revision: 'v'.repeat(43), timeZone: 'Australia/Melbourne', due: appleSource.due },
          }),
        },
      })
    })
    const appleChanges: { route: string; input: Record<string, string> }[] = []
    await page.route('**/api/sources/apple/*', async (route) => {
      const request = route.request()
      const endpoint = request.url().split('/').at(-1)!
      const input = request.postDataJSON()
      appleChanges.push({ route: endpoint, input })
      if (endpoint === 'cancel') return route.fulfill({ status: 204 })
      if (endpoint === 'confirm')
        return route.fulfill({ status: 400, json: { error: 'Cancelled on your Mac. Nothing was changed.' } })
      if (endpoint !== 'review') return route.abort()
      return route.fulfill({
        json: {
          id: 'fixture-' + input.operation,
          service: 'reminders',
          operation: input.operation,
          expiresAt: Date.now() + 120_000,
          before:
            'Apple Reminders: Local · Test list\nTitle: Collect paper\nDue: 2031-08-03\nTime zone: Australia/Melbourne',
          after:
            input.operation === 'delete'
              ? 'Delete this reminder from the local list.'
              : 'Due: ' + input.next + '\nTime zone: Australia/Melbourne\nAll other details stay the same.',
        },
      })
    })
    await page.exposeFunction('fixtureApple', (args: { service: string; action: string }) => {
      appleRequests.push(args)
      if (args.service === 'calendar') return { status: 'denied' }
      if (args.action === 'allowCreation' || args.action === 'disableCreation') {
        creation = args.action === 'allowCreation'
        return { status: 'connected', connectorId: appleId }
      }
      new ConnectionStore(local.store.db, dir).insert(
        {
          id: appleId,
          kind: 'apple',
          apple: 'reminders',
          name: 'Apple Reminders',
          sources: ['reminder'],
          actions: [],
          createdAt: new Date().toISOString(),
        },
        { kind: 'apple' },
      )
      return { status: 'connected', connectorId: appleId }
    })
    await page.evaluate(() => {
      const host = window as Window & { fixtureApple?: unknown }
      Object.defineProperty(window, 'webkit', {
        configurable: true,
        value: { messageHandlers: { opendawnApple: { postMessage: host.fixtureApple } } },
      })
      window.dispatchEvent(new Event('focus'))
    })
    await button('Show plugins').click()
    await pick('Apple Calendar')
    await page.getByText(/macOS requires Full Access to read Calendar/).waitFor()
    assert.equal(appleRequests.length, 0)
    await button('Connect Apple Calendar').click()
    await page
      .getByRole('alert')
      .filter({ hasText: /Privacy & Security → Calendars/ })
      .waitFor()
    await button('All plugins').click()
    await pick('Apple Reminders')
    await button('Connect Apple Reminders').click()
    const allowReminder = page.getByRole('switch', { name: 'Allow reminder creation' })
    assert.equal(await allowReminder.getAttribute('aria-checked'), 'false')
    assert.equal(await button('Create reminder').count(), 0)
    await allowReminder.click()
    await page.getByText('Local · Test list', { exact: true }).first().waitFor()
    await button('Create reminder').click()
    await page.getByLabel('Reminder title').fill('Collect paper')
    assert.equal(await button('No date').getAttribute('aria-pressed'), 'true')
    await button('Date only').click()
    await page.locator('input[type="date"]').fill('2031-08-03')
    await button('Date and time').click()
    const due = page.locator('input[type="datetime-local"]')
    assert.equal(await due.inputValue(), '2031-08-03T09:00')
    await due.fill('2031-08-03T10:45')
    await button('Date and time').click()
    assert.equal(await due.inputValue(), '2031-08-03T10:45')
    await page.getByLabel('Notes').fill('Scan the receipt.')
    await fits()
    await button('Cancel').click()
    await button('Discard').click()
    await button('Show plugins').click()
    await pick('Apple Reminders')
    assert.equal(await allowReminder.getAttribute('aria-checked'), 'true')
    await button('Browse sources').click()
    await page.getByText('Collect paper', { exact: true }).click()
    await button('Reschedule').click()
    const newDue = page.getByLabel('New due date', { exact: true })
    assert.equal(await newDue.inputValue(), '2031-08-03')
    assert.ok(await button('Review change').isDisabled())
    await newDue.fill('2031-08-06')
    await button('Review change').click()
    await page.getByText(/Due: 2031-08-06/).waitFor()
    assert.equal(appleChanges.length, 1)
    await fits()
    const cancelled = page.waitForResponse((r) => r.url().endsWith('/sources/apple/cancel'))
    await button('Cancel').click()
    assert.equal((await cancelled).status(), 204)
    await button('Review deletion').click()
    await page.getByText('Delete this reminder from the local list.', { exact: true }).waitFor()
    assert.equal(appleChanges.length, 3)
    await fits()
    await button('Confirm deletion on Mac').click()
    await page.getByRole('alert').filter({ hasText: 'Nothing was changed' }).waitFor()
    assert.deepEqual(appleChanges, [
      {
        route: 'review',
        input: { sourceId: appleSource.id, revision: 'v'.repeat(43), operation: 'reschedule', next: '2031-08-06' },
      },
      { route: 'cancel', input: { id: 'fixture-reschedule' } },
      { route: 'review', input: { sourceId: appleSource.id, revision: 'v'.repeat(43), operation: 'delete' } },
      { route: 'confirm', input: { id: 'fixture-delete' } },
    ])
    await button('Back to sources').click()
    await button('Manage plugins').click()
    await allowReminder.click()
    await button('Create reminder').waitFor({ state: 'detached' })
    await button('Browse sources').click()
    await page.getByText('Collect paper', { exact: true }).click()
    await page.getByText('Fixture errands', { exact: true }).first().waitFor()
    await page.getByText('Aug 3, 2031', { exact: true }).waitFor()
    assert.equal(await button('Review deletion').count(), 0)
    assert.equal(await button('Reschedule').count(), 0)
    await fits()
    await button('Plan next steps').click()
    assert.equal(JSON.parse(await page.locator('output').innerText()).addition.sourceId, appleSource.id)
    assert.deepEqual(appleRequests, [
      { action: 'connect', service: 'calendar' },
      { action: 'connect', service: 'reminders' },
      { action: 'allowCreation', service: 'reminders', connectorId: appleId },
      { action: 'disableCreation', service: 'reminders', connectorId: appleId },
    ])
    await button('Show plugins').click()
    await pick('Apple Reminders')
    await button('Disconnect').click()
    await page.getByText(/revoke the macOS permission/).waitFor()
    await button('Disconnect').click()
    await button('Add custom connector').waitFor()
    await button('Close plugins').click()
    assert.equal(
      local.worker.kit.list().some((c) => c.id === appleId),
      false,
    )
    await page.unroute('**/api/state')
    await page.unroute('**/api/sources')
    await page.unroute('**/api/sources/detail')
    await page.evaluate(() => Reflect.deleteProperty(window, 'webkit'))

    // A synthetic Google grant exercises account selection without OAuth or provider access.
    new ConnectionStore(local.store.db, dir).insert(
      {
        id: 'fixture-google',
        kind: 'google',
        name: 'fixture@example.org',
        sources: ['mail', 'event'],
        actions: ['send_email', 'create_event'],
        createdAt: new Date().toISOString(),
        google: { services: ['gmail', 'calendar'], sendMail: true, createEvents: true },
      },
      { kind: 'google', sub: 'fixture', accessToken: 'synthetic', refreshToken: 'synthetic', expires: 0 },
    )
    local.store.touch()
    await button('New send_email').click()
    await page.locator('option[value="fixture-google"]').waitFor({ state: 'attached' })
    assert.equal(await form('From').inputValue(), '')
    await form('To').fill('team@example.org')
    await button('Cc').click()
    await form('Cc').fill('reviewer@example.org')
    await form('Subject').fill('Meeting recap')
    await form('Message').fill('Approved the next steps.')
    const downloading = page.waitForEvent('download')
    await button('Download draft (.eml)').click()
    const download = await downloading
    assert.equal(download.suggestedFilename(), 'Meeting recap.eml')
    assert.match(readFileSync(await download.path(), 'utf8'), /Cc: reviewer@example.org/)
    await download.delete()
    await fits()
    await save('Save draft')
    const proposal = (type: string) => {
      const found = local.store.all('approvals').find((a) => a.action.type === type)
      assert.ok(found)
      return found
    }
    const emailId = proposal('draft_email').id
    await button('Edit draft_email').click()
    assert.equal(await form('From').inputValue(), '')
    await page.getByText(/This draft stays in OpenDawn/).waitFor()
    await form('Message').fill('Updated the next steps.')
    await save('Save changes')
    assert.equal(proposal('draft_email').id, emailId)
    assert.throws(() => local.store.proposal(emailId), /no longer available/)
    await button('Edit draft_email').click()
    assert.equal(await form('From').inputValue(), '')
    await form('From').selectOption('fixture-google')
    await save('Save changes')
    assert.equal(proposal('send_email').id, emailId)
    assert.equal(proposal('send_email').state, 'pending')
    assert.match(proposal('send_email').preview, /Updated the next steps/)
    assert.match(proposal('send_email').preview, /From: fixture@example.org/)
    await button('Edit send_email').click()
    assert.equal(await form('From').inputValue(), 'fixture-google')
    await form('From').selectOption('')
    await save('Save changes')
    assert.equal(proposal('draft_email').id, emailId)
    assert.throws(() => local.store.proposal(emailId), /no longer available/)
    assert.match(proposal('draft_email').preview, /Cc: reviewer@example.org/)

    await button('New create_event').click()
    await form('Calendar').selectOption('fixture-google')
    await form('Event title').fill('Team event')
    await form('Time zone').selectOption('Australia/Melbourne')
    await page.getByRole('switch', { name: 'All day' }).click()
    await form('First day').fill('2027-10-02')
    await form('Last day').fill('2027-10-03')
    await fits()
    await save()
    const meeting = proposal('create_event').action
    assert.ok(meeting.type === 'create_event')
    assert.equal(meeting.end, '2027-10-04')
    assert.equal(meeting.timeZone, 'Australia/Melbourne')
    await page.setViewportSize({ width: 1440, height: 900 })
    await button('Edit create_event').click()
    assert.equal(await form('Last day').inputValue(), '2027-10-03')
    await page.getByRole('switch', { name: 'All day' }).click()
    await form('Starts').fill('2027-10-03T02:30')
    await button('Save changes').click()
    await page
      .getByRole('alert')
      .filter({ hasText: /doesn’t exist in the selected time zone/ })
      .waitFor()
    await form('Starts').fill('2027-10-03T03:30')
    await save('Save changes')
    const changed = proposal('create_event').action
    assert.ok(changed.type === 'create_event')
    assert.match(changed.start, /T03:30:00\+11:00/)

    await button('New create_file').click()
    const inbox = local.worker.kit.list().find((c) => c.builtin === 'inbox')!
    assert.equal(await form('Folder').inputValue(), '')
    await form('Folder').selectOption(inbox.id)
    await form('File name').fill('review.md')
    await form('Contents').fill('This must remain a proposal.')
    await save()
    const target = join(inbox.path!, 'review.md')
    assert.equal(existsSync(target), false)

    await button('New open_browser').click()
    await form('Website address').fill('http://localhost:4417/')
    await button('Review in chat').click()
    await page
      .getByRole('alert')
      .filter({ hasText: /public http/ })
      .waitFor()
    await form('Website address').fill('example.org/demo')
    await button('Cancel').click()
    await button('Keep editing').click()
    await save()
    assert.equal(proposal('open_browser').preview, 'https://example.org/demo')
    await button('Edit open_browser').click()
    await form('Website address').fill('example.org/new')
    await save('Save changes')
    assert.equal(proposal('open_browser').preview, 'https://example.org/new')
    assert.equal(local.worker.browser.status().mode, 'closed')

    await button('Edit create_file').click()
    await form('Contents').fill('Stale edit')
    const previous = proposal('create_file')
    const edited = await fetch(origin + '/api/approvals/' + previous.id, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-OpenDawn': '1' },
      body: JSON.stringify({
        updatedAt: previous.updatedAt,
        action: { ...previous.action, content: 'Independent edit' },
      }),
    })
    assert.ok(edited.ok)
    await page
      .getByRole('alert')
      .filter({ hasText: /changed in another window/ })
      .waitFor()
    assert.ok(await button('Save changes').isDisabled())
    assert.match(proposal('create_file').preview, /Independent edit/)
    assert.equal(existsSync(target), false)
    assert.equal(local.store.all('approvals').length, 5)
    assert.ok(local.store.all('approvals').every((a) => a.state === 'pending'))
    assert.deepEqual(toolCalls, ['initialize', 'notifications/initialized', 'tools/list'])
    assert.deepEqual(errors, [])
    assert.deepEqual(unexpected, [])
  },
)

test(
  'work OAuth in Plugins uses real links, scoped pickers and the existing Slack review editor',
  { skip: process.getuid?.() === 0, timeout: 90_000 },
  async (t) => {
    const frame = await bundle()
    const browser =
      process.env.OPENDAWN_BROWSER === 'webkit'
        ? await webkit.launch({ headless: true })
        : await chromium.launch({ headless: true, chromiumSandbox: true })
    t.after(() => browser.close())
    for (const [service, title, target] of [
      ['slack', 'Slack', 'Channel'],
      ['github', 'GitHub', 'Repository'],
      ['notion', 'Notion', 'Page'],
      ['hubspot', 'HubSpot', 'Record'],
      ['calendly', 'Calendly', 'Account'],
    ] as const) {
      await t.test(title, async (inner) => {
        const local = await appFixture(inner)
        const origin = await listen(local.server)
        const provider = workOAuthFixture(inner, service, origin)
        const callback = workCallback(service, Number(new URL(origin).port))
        const context = await browser.newContext({
          viewport: { width: 1440, height: 900 },
          reducedMotion: 'reduce',
        })
        inner.after(() => context.close())
        const errors: string[] = []
        const page = await context.newPage()
        if (service === 'slack') await page.clock.install()
        page.on('pageerror', (error) => errors.push(error.message))
        page.setDefaultTimeout(5000)
        await context.route('**/*', async (route) => {
          const url = new URL(route.request().url())
          if (url.origin + url.pathname === authorize[service]) {
            provider.url = url
            assert.equal(url.searchParams.get('redirect_uri'), callback)
            const redirect = new URL(callback)
            redirect.searchParams.set('state', url.searchParams.get('state')!)
            redirect.searchParams.set('code', provider.code)
            return route.fulfill({
              contentType: 'text/html',
              body: '<a href="' + redirect.href.replaceAll('&', '&amp;') + '">Simulated provider consent</a>',
            })
          }
          if (url.origin + url.pathname === callback) return route.continue()
          if (url.origin !== origin || url.pathname.endsWith('/decide')) {
            errors.push('Unexpected request to ' + url.origin)
            return route.abort()
          }
          if (url.pathname === '/')
            return route.fulfill({
              contentType: 'text/html',
              body:
                '<!doctype html><meta charset="utf-8"><style>' +
                frame.css +
                '</style><div id="root"></div><script type="module" src="/ui.js"></script>',
            })
          if (url.pathname === '/ui.js') return route.fulfill({ contentType: 'text/javascript', body: frame.js })
          return route.continue()
        })
        const button = (name: string) => page.getByRole('button', { name, exact: true })
        const link = page.getByRole('link', { name: 'Continue with ' + title })
        const toggle = page.getByRole('switch', { name: 'Use in briefings and routines' })
        const send = page.getByRole('switch', { name: 'Send as me' })
        async function openConsent() {
          const [popup] = await Promise.all([context.waitForEvent('page', { timeout: 6000 }), link.click()])
          await popup.waitForLoadState()
          assert.equal(await popup.locator('body').textContent(), 'Simulated provider consent')
          assert.doesNotMatch(provider.url.href, hidden)
          return async () => {
            await popup.getByRole('link', { name: 'Simulated provider consent' }).click()
            await popup.waitForURL(callback, { timeout: 6000 })
            assert.match((await popup.locator('body').textContent())!, /Return to OpenDawn/)
            assert.doesNotMatch(popup.url(), hidden)
            await popup.close()
          }
        }
        await page.goto(origin)
        await button('Show plugins').click()
        await page.locator('.dp-grid').getByText(title, { exact: true }).first().click()
        await link.waitFor()
        assert.equal(await page.locator('input[type=password]').count(), 0)
        assert.equal(provider.calls.length, 0)
        if (service === 'slack') {
          await button('Use manual setup').click()
          await page.getByLabel('Slack bot token').waitFor()
          await button('Back to Slack sign-in').click()
          assert.equal(await send.getAttribute('aria-checked'), 'false')
          const stale = await openConsent()
          const cancelled = page.waitForResponse((r) => r.url().endsWith('/oauth/cancel'))
          await button('Cancel').click()
          assert.equal((await cancelled).status(), 204)
          await stale()
          assert.equal(provider.calls.length, 0)
          await send.click()
          await page.locator('a[href*="chat%3Awrite"]').waitFor()
          await send.click()
          assert.ok(!(await link.getAttribute('href'))?.includes('chat%3Awrite'))
          const expiring = await openConsent()
          await expiring()
          await toggle.click()
          await page.getByRole('combobox', { name: target }).selectOption({ index: 1 })
          await page.clock.fastForward(601_000)
          await page.getByText('This sign-in expired. Start again.').waitFor()
          await page.clock.setSystemTime(new Date())
          await button('Try again').click()
          provider.access = 'private'
          provider.send = true
          await button('Private channels').click()
          await send.click()
          await page.locator('a[href*="chat%3Awrite"]').waitFor()
          await page.setViewportSize({ width: 390, height: 844 })
        }
        if (service === 'hubspot') {
          provider.access = 'deal'
          await button('Deals').click()
          await page.locator('a[href*="crm.objects.deals.read"]').waitFor()
        }
        const approve = await openConsent()
        await approve()
        await toggle.waitFor()
        assert.equal(await toggle.getAttribute('aria-checked'), 'false')
        assert.ok(!local.worker.kit.list().some((item) => item.work))
        const confirm = button('Connect ' + title)
        if (service !== 'calendly') {
          assert.ok(await confirm.isDisabled())
          await page.getByRole('combobox', { name: target }).selectOption({ index: 1 })
        } else await page.getByText('alex@example.com').waitFor()
        const fits = await page.getByRole('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
        assert.ok(fits)
        await confirm.click()
        await button('Browse sources').waitFor()
        const saved = local.worker.kit.list().find((c) => c.kind === service)!
        assert.equal(saved.work?.briefs, false)
        assert.doesNotMatch((await page.locator('body').textContent())!, hidden)
        if (service === 'slack') {
          await button('Draft Slack message').click()
          await page.getByLabel('Slack message', { exact: true }).fill('An unsent fixture message')
          await button('Review in chat').click()
          await button('Edit send_slack_message').waitFor()
          const draft = local.store.all('approvals')[0]
          assert.equal(draft.state, 'pending')
          assert.match(draft.preview, /#project/)
          assert.match(draft.preview, /An unsent fixture message/)
          assert.deepEqual(provider.messages, [])
        }
        assert.deepEqual(errors, [])
      })
    }
  },
)
