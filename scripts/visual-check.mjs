// Capture the production client without touching the user's workspace, desktop, or model history.
import { chromium } from 'playwright'
import { AxeBuilder } from '@axe-core/playwright'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { application, listen } from '../server/app.ts'
import { mainId } from '../shared/app.ts'
import { dashboard } from '../server/dashboard.ts'
import { writeArtifact } from '../server/files.ts'
import { enqueue } from '../server/intent.ts'
import { validateRecording } from '../server/voice-messages.ts'
import { voiceFile } from '../src/voice/wav.ts'
import { inboxExamples } from '../server/workspace.ts'
import { setTimeout as wait } from 'node:timers/promises'

if (!existsSync('dist/client/index.html')) throw Error('Build the production client before taking screenshots.')
process.env.OPENDAWN_NAME = 'Alex'
process.env.OPENDAWN_LOCAL_ONLY = '1'
const dir = mkdtempSync(join(tmpdir(), 'opendawn-visual-'))
const output = join('.local', 'qa', process.env.OPENDAWN_CHECK_LABEL || 'current')
mkdirSync(output, { recursive: true })
const metrics = {},
  errors = []
const only = process.argv.slice(2).filter((arg) => !arg.startsWith('--'))
const axe = process.argv.includes('--axe')
const { server, store, close, worker } = await application({
  dir,
  worker: false,
  stream: async function* (request) {
    if (request.system.includes('personal morning brief')) yield '{"picks":[1,4,2]}'
    else if (request.responseFormat === 'json')
      yield JSON.stringify({
        title: 'Workshop arrangements',
        to: ['priya@example.com'],
        subject: 'Workshop catering',
        body: 'Hi Priya, could you send the final catering options for 48 people? Thanks, Alex.',
      })
    else yield '# Workshop agenda\n\n## Thursday\n\nReview the venue quote and confirm the seating plan.'
  },
})
const send = async (text) => {
  const id = enqueue(store, { text, channel: mainId }, { projects: worker.projects }).id
  worker.kick()
  for (let i = 0; i < 300; i++) {
    const message = store.need('messages', id)
    if (message.status === 'done') return message
    if (message.status === 'error') throw Error(message.error)
    await wait(20)
  }
  throw Error('The visual fixture did not finish.')
}
const host = await listen(server)
const browser = await chromium.launch({ headless: true })
const selectors = [
  '.sidebar',
  '.brand img',
  '.nav-top button',
  '.side-subhead',
  '.side-bottom',
  '.chat-header .opendawn-face',
  '.bubble.intro',
  '.message:has(.bubble:not(.intro)) .bubble',
  '.timestamp',
  '.suggestion-card',
  '.composer',
  '.composer-caption',
  '.mobile-nav',
  '.panel-wrap',
  '.task-entry',
  '.modal',
  '.dp-browse',
  '.dp-carousel',
  '.dp-directory',
  '.pref-nav',
  '.pref-content',
  '.make-hero',
  '.make-hero h1',
  '.make-entry',
  '.make-controls',
  '.gallery .file-preview',
  '.attachments',
  '.composer.expanded',
  '.brief-list',
  '.brief-actions',
  '.approval-card',
  '.file-panel',
  '.paper-content',
  '.file-heading',
  '.make-thumb',
  '.dv-dialog',
  '.vm-dialog',
  '.message-recording',
  '.di-modal',
  '.dp-card',
  '.task-row',
  '.slide-page',
  '.deck-tools',
  '.sheet-view',
  '.file-chart',
  '.board',
  '.dp-stage',
]
const click = (root, name) => root.getByRole('button', { name, exact: true }).click({ timeout: 3000 })
async function render(name, width, height, path = '/', action = null, colorScheme = 'light', scale = 1) {
  if (only.length && !only.includes(name)) return
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: scale,
    hasTouch: width <= 760,
    isMobile: width <= 760,
    locale: 'en-US',
    timezoneId: 'Australia/Melbourne',
    colorScheme,
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  try {
    page.on('pageerror', (err) => errors.push(name + ' · ' + err.message))
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(name + ' · ' + m.text().slice(0, 180))
    })
    await page.route('**/*', (route) => {
      const target = new URL(route.request().url())
      if (!['http:', 'https:'].includes(target.protocol)) return route.continue()
      if (target.origin !== host) {
        errors.push(name + ' · Unexpected origin ' + target.origin)
        return route.abort()
      }
      if (target.pathname === '/api/models')
        return route.fulfill({
          json: [
            {
              id: 'ollama',
              name: 'Ollama',
              available: true,
              local: true,
              models: ['qwen3.5:4b'],
              defaultModel: 'qwen3.5:4b',
              supportsImages: true,
              detail: 'Local',
            },
          ],
        })
      return route.continue()
    })
    await page.goto(host + path)
    await page.waitForSelector('.workspace')
    if (action) await action(page)
    const ready =
      path === '/tasks'
        ? '.tasks-panel'
        : path === '/make'
          ? '.make-hero'
          : path.startsWith('/make/')
            ? '.paper-content h1, .slide-page, .sheet-scroll, .file-chart canvas, .board, .dp-stage iframe'
            : /^(?:new-channel|search|web-search|voice|phone-voice|record|phone-record|invoices|phone-invoices|past)$/.test(
                  name,
                )
              ? '[role=dialog]'
              : name === 'phone-nav'
                ? '.sidebar'
                : name.endsWith('brief')
                  ? '.brief-list'
                  : name === 'approval'
                    ? '.approval-card'
                    : '.bubble.intro'
    await page.waitForSelector(ready, { timeout: 5000 })
    await page.locator('[aria-label="Formatting reply"]').first().waitFor({ state: 'hidden', timeout: 5000 })
    await page.evaluate(() =>
      Promise.all([document.fonts.ready, ...Array.from(document.images, (img) => img.decode().catch(() => {}))]),
    )
    await page.waitForTimeout(210)
    await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
    const result = await page.evaluate((list) => {
      const boxes = {}
      for (const selector of list) {
        const el = document.querySelector(selector)
        if (!el) continue
        const { x, y, width, height } = el.getBoundingClientRect()
        if (!width || !height) continue
        const css = getComputedStyle(el)
        boxes[selector] = {
          rect: [x, y, width, height].map(Math.round),
          color: css.color,
          fill: css.backgroundColor,
          font: css.fontSize,
          weight: css.fontWeight,
          lineHeight: css.lineHeight,
        }
      }
      return {
        boxes,
        overflow: document.documentElement.scrollWidth - innerWidth,
        fonts: document.fonts.status,
        screen: [innerWidth, innerHeight, devicePixelRatio],
      }
    }, selectors)
    if (axe) {
      // The app's opaque static preview intentionally forbids script execution.
      // Audit its trusted dashboard template separately in dashboard.test.ts.
      const report = await new AxeBuilder({ page })
        .options(name.endsWith('dashboard') ? { iframes: false } : {})
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
      result.violations = report.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes
          .slice(0, 10)
          .map((n) => ({ target: n.target, html: n.html.slice(0, 160), issue: n.failureSummary })),
      }))
    }
    if (result.overflow > 0) errors.push(name + ' · Horizontal overflow ' + result.overflow)
    if (result.violations?.length)
      errors.push(name + ' · Accessibility ' + result.violations.map((v) => v.id).join(', '))
    metrics[name] = result
    console.log(
      name,
      width + '×' + height + ' @' + scale,
      result.overflow ? 'overflow ' + result.overflow : '',
      result.violations?.map((v) => v.id + '(' + v.nodes.length + ')').join(', ') || '',
    )
  } finally {
    await context.close()
  }
}
const settings = (section) => async (page) => {
  await page.keyboard.press('Control+,')
  await page.getByRole('dialog', { name: 'Settings' }).waitFor()
  if (section)
    await page
      .locator('.pref-nav')
      .getByRole('button', { name: new RegExp('^' + section + '(?: |$)') })
      .click({ timeout: 4000 })
}
try {
  await render('home', 1440, 754)
  await render('home-retina', 1440, 754, '/', null, 'light', 2)
  await render('home-dark', 1344, 820, '/', null, 'dark')
  await render('compact', 1152, 720)
  await render('tablet', 820, 1024)
  await render('tasks', 1440, 820, '/tasks')
  await render('make', 1000, 783, '/make')
  await render('make-dark', 1280, 816, '/make', null, 'dark')
  await render('settings', 1440, 810, '/', settings())
  await render('notifications', 1440, 810, '/', settings('Notifications'))
  await render('rules', 1440, 810, '/', settings('Rules'))
  await render('settings-plugins', 1440, 810, '/', settings('Plugins'))
  await render('plugins', 1440, 810, '/', async (p) => {
    await click(p.locator('.chat-header'), 'Plugins')
    await p.locator('.dp-browse').waitFor()
  })
  const oauth = async (page) => {
    await settings('Plugins')(page)
    await page.getByRole('button', { name: /^Connect with OAuth/ }).click()
    await page.getByRole('heading', { name: 'Connect with OAuth' }).waitFor()
  }
  await render('oauth', 1280, 840, '/', oauth)
  await render('phone-oauth', 320, 720, '/', oauth, 'dark')
  await render('oauth-provider', 1200, 800, '/', async (page) => {
    await oauth(page)
    await page
      .locator('.dp-grid')
      .getByRole('button', { name: /Linear/ })
      .click()
    await page.getByRole('link', { name: 'Continue with Linear' }).waitFor()
  })
  await render('models', 1440, 810, '/', settings('Models'))
  await render('past', 1200, 800, '/', async (p) => {
    await settings('Memory')(p)
    await click(p, 'Import chats')
  })
  await render('routine', 1200, 800, '/', async (p) => {
    await click(p, 'Add to chat')
    await p.getByRole('menuitem', { name: 'Schedule a task' }).click()
    await p.waitForFunction(() => document.querySelector('.chat .composer textarea')?.value === 'Schedule ')
    if (await p.getByRole('dialog').count()) throw Error('Scheduling should start in chat.')
  })
  await render('web-search', 1200, 800, '/', async (p) => {
    await click(p, 'Add to chat')
    await p.getByRole('menuitem', { name: 'Search the web' }).click()
  })
  await render('voice', 1200, 800, '/', (p) => click(p, 'Talk with OpenDawn'))
  await render('phone-voice', 393, 852, '/', (p) => click(p, 'Talk with OpenDawn'))
  const record = async (p) => {
    await click(p, 'Add to chat')
    await p.getByRole('menuitem', { name: 'Record voice message' }).click()
  }
  await render('record', 1200, 800, '/', record)
  await render('phone-record', 320, 640, '/', record)
  const invoice = async (p) => {
    await click(p.locator('.chat-header'), 'Plugins')
    await p.getByText('Unpaid invoices', { exact: true }).first().click({ timeout: 5000 })
    await click(p, 'Try sample data')
    await p.locator('.di-money').first().waitFor()
  }
  await render('invoices', 1200, 840, '/', invoice)
  await render('import', 1200, 800, '/make', async (p) => {
    await click(p, 'Import a file')
    await p.locator('.import-file input[type=file]').setInputFiles({
      name: 'Workshop.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Item,Planned,Actual\nVenue,650,645\nMaterials,435,415\nCatering,800,750'),
    })
    await p.locator('.import-preview').waitFor()
  })
  await render('new-channel', 1376, 826, '/', (p) => click(p, 'New channel'))
  await render('search', 1440, 810, '/', (p) => p.keyboard.press('Control+k'))
  await render('attachments', 1440, 810, '/', async (p) => {
    const content = Buffer.from('A simple text document')
    await p
      .locator('.chat input[type=file]')
      .first()
      .setInputFiles(
        ['Next steps.txt', 'Notes from the meeting.txt', 'November sales.txt'].map((name) => ({
          name,
          mimeType: 'text/plain',
          buffer: content,
        })),
      )
    await p.locator('.file-block').nth(2).waitFor()
    await p
      .locator('.chat textarea')
      .fill(
        'Use only the three files I attached. Bring together open tasks and decisions, flag differences between the records, and include a short list of questions for the team.',
      )
  })
  await render('phone', 393, 852)
  await render('phone-reference', 393, 813)
  await render('phone-dark', 393, 852, '/', null, 'dark')
  await render('phone-small', 320, 640)
  await render('phone-tasks', 393, 852, '/tasks')
  await render('phone-make', 393, 852, '/make')
  await render('phone-make-small', 320, 640, '/make')
  await render('phone-settings', 393, 852, '/', settings())
  await render('phone-nav', 393, 852, '/', (p) => click(p, 'Open sidebar'))
  if (
    !only.length ||
    only.some((name) =>
      [
        'brief',
        'phone-brief',
        'reference-brief',
        'active-tasks',
        'approval',
        'document',
        'phone-invoices',
        'small-brief',
        'dark-brief',
        'small-invoices',
        'dark-invoices',
        'inbox',
        'phone-inbox',
        'dark-inbox',
      ].includes(name),
    )
  ) {
    inboxExamples(worker)
    const triage = async (p) => {
      await click(p, 'Add to chat')
      await p.getByRole('menuitem', { name: 'Review inbox' }).click()
      await p.locator('article.inbox-line .inbox-row button').first().click()
      await p.locator('.inbox-detail').waitFor()
    }
    await render('inbox', 1200, 830, '/', triage)
    await render('phone-inbox', 320, 640, '/', triage)
    await render('dark-inbox', 393, 852, '/', triage, 'dark')
    const doc = await send('Create a document with an agenda for the workshop.')
    await render('document', 1440, 864, '/make/' + doc.artifact)
    await send('Draft an email to priya@example.com asking about workshop catering.')
    await render('approval', 1440, 820)
    await send('Give me my morning brief.')
    await render('brief', 1440, 754)
    await render('phone-brief', 393, 852)
    await render('reference-brief', 393, 813)
    await render('small-brief', 320, 640)
    await render('dark-brief', 393, 852, '/', null, 'dark')
    await render('active-tasks', 1440, 820, '/tasks')
    await send('Review unpaid invoices')
    const invoicePrompt = async (p) => {
      await click(p.locator('.message').last(), 'Review invoices')
      await click(p, 'Try sample data')
      await p.locator('.di-money').first().waitFor()
    }
    await render('phone-invoices', 393, 852, '/', invoicePrompt)
    await render('small-invoices', 320, 640, '/', invoicePrompt)
    await render('dark-invoices', 393, 852, '/', invoicePrompt, 'dark')
  }
  const files = ['sheet', 'chart', 'deck', 'board', 'dashboard', 'recent', 'edit-sheet', 'edit-deck', 'edit-board']
  if (!only.length || only.some((k) => files.includes(k.replace(/^(?:phone-|dark-)/, '')))) {
    const table = readFileSync('examples/market-sales.csv', 'utf8').trimEnd()
    const page = dashboard('Sales by market, filter by Region', 'Market sales', table)
    const create = (kind, title, source) => writeArtifact(store, { title, kind, channel: mainId }, source, 'you')
    const items = {
      sheet: create(
        'sheet',
        'Workshop budget',
        'Category,Plan,Actual,Variance\nVenue,430,430,=C2-B2\nMaterials,250,295,=C3-B3\nRefreshments,180,140,=C4-B4\nSignage,40,55,=C5-B5\nTotal,=SUM(B2:B5),=SUM(C2:C5),=C6-B6',
      ),
      chart: create('data', 'Market sales', table),
      deck: create(
        'slides',
        'Print night briefing',
        '# Print night\nA guide for the River Room volunteers.\n\n<!-- speaker notes: Welcome the volunteers and thank them for their time. -->\n\n---\n\n# On the night\n- 5:30 pm · Doors open\n- 6 pm · Printing begins\n- 7:30 pm · Clean up together',
      ),
      board: create(
        'whiteboard',
        'Launch board',
        '# Zine launch\n\n## Ready\n\n- Cover proof (Bo)\n- Venue confirmed (Eli)\n\n## Next\n\n- Order paper (Rui)\n- Send invitations (Kai)\n\n## Blocked\n\n- Final print quote (Ana)\n- Sponsor logo (Uma)',
      ),
      dashboard: create('page', page.title, page.body),
    }
    store.patch('artifacts', items.chart.id, { chart: { style: 'Bar', series: 'Sales' } })
    for (const [name, item] of Object.entries(items)) {
      const path = '/make/' + item.id
      const show = name === 'deck' ? (p) => p.locator('.slide-notes').waitFor() : null
      await render(name, 1440, 860, path, show)
      await render('phone-' + name, 375, 790, path, show)
      if (['sheet', 'deck', 'board'].includes(name)) {
        await render('edit-' + name, 1440, 860, path, (p) => click(p.locator('.file-panel'), 'Edit'))
        await render('phone-edit-' + name, 320, 658, path, (p) => click(p.locator('.file-panel'), 'Edit'))
      }
    }
    await render('recent', 1000, 783, '/make')
    await render('phone-recent', 393, 852, '/make')
  }
  if (!only.length || only.some((k) => k.endsWith('recording'))) {
    const samples = new Int16Array(16000 * 4)
    for (let i = 0; i < samples.length; i++)
      samples[i] = Math.round(Math.sin(i * 0.052) * 8500 * (1 + Math.sin(i * 0.00053)))
    const { file } = voiceFile(samples.buffer)
    const recording = validateRecording(Buffer.from(await file.arrayBuffer()))
    enqueue(store, { channel: mainId, text: 'Remember that I prefer morning workshops.' }, { recording })
    await render('recording', 1200, 800)
    await render('phone-recording', 320, 658)
    await render('dark-recording', 393, 852, '/', null, 'dark')
  }
} finally {
  writeFileSync(join(output, 'metrics.json'), JSON.stringify({ metrics, errors }, null, 2))
  await browser.close()
  await close()
  rmSync(dir, { recursive: true, force: true })
}
if (errors.length) throw Error(errors.join('\n'))
