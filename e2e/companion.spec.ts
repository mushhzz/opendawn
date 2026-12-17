import { test, expect, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { mkdtempSync, rmSync } from 'node:fs'
import { createECDH, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { sampleDraft, sampleGoal, sampleMail, sampleReport } from '../tests/companion-fixture.ts'
import { writeArtifact } from '../server/files.ts'
import { mainId } from '../shared/app.ts'
import { addChannel } from '../tests/harness.ts'
import { ownerLogin, privateOrigin, startPhone, throughProxy } from '../tests/companion-fixture.ts'

async function inspect(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  // The WebKit screenshot hook injects a stylesheet blocked by our CSP.
  if (process.env.OPENDAWN_COMPANION_SHOTS && page.context().browser()?.browserType().name() === 'chromium')
    await page.screenshot({
      path: join(process.env.OPENDAWN_COMPANION_SHOTS, 'phone-' + name + '.png'),
      caret: 'initial',
    })
  if (process.env.OPENDAWN_COMPANION_AXE) {
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    expect(results.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
  }
}

type PhoneServer = Awaited<ReturnType<typeof startPhone>>
async function setupDesktop(page: Page, app: PhoneServer, issues: string[]) {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== app.host) {
      issues.push('Unexpected desktop origin')
      return route.abort()
    }
    if (url.pathname === '/api/models') return route.fulfill({ json: [] })
    return route.continue()
  })
  await page.goto(app.host)
  await page.locator('.workspace').waitFor()
  await page.keyboard.press('Control+,')
  const desktop = page.getByRole('dialog', { name: 'Settings' })
  await desktop.locator('.pref-nav').getByRole('button', { name: 'General', exact: true }).click()
  await desktop
    .locator('.pref-row')
    .filter({ hasText: 'Computers' })
    .first()
    .getByRole('button', { name: 'Open' })
    .click()
  const owner = desktop.getByRole('region', { name: 'Phone access' })
  await owner.getByRole('button', { name: 'Set up' }).click()
  await owner.getByLabel('Private HTTPS address').fill(privateOrigin)
  await owner.getByLabel('Your Tailscale login').fill(ownerLogin)
  return owner
}
async function routePhone(phone: Page, app: PhoneServer, issues: string[]) {
  await phone.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url())
    if (url.origin !== privateOrigin || url.search) {
      issues.push('Unexpected phone destination')
      return route.abort()
    }
    const incoming = await req.allHeaders()
    const response = await throughProxy(
      app.port,
      url.pathname,
      req.postData() ?? undefined,
      {
        origin: incoming.origin,
        'x-opendawn-phone': incoming['x-opendawn-phone'],
        'content-type': incoming['content-type'],
        'sec-fetch-site': incoming['sec-fetch-site'],
      },
      req.method(),
    )
    const headers = { ...response.headers }
    for (const header of ['connection', 'content-length', 'transfer-encoding', 'keep-alive'])
      delete headers[header]
    return route.fulfill({ status: response.status, body: response.bytes, headers })
  })
}

test('pair from the desktop, continue on the signed mobile client, add a saved task, switch channels and revoke', async ({
  page,
  browser,
}) => {
  test.setTimeout(process.env.OPENDAWN_COMPANION_AXE ? 120_000 : 60_000)
  const dir = mkdtempSync(join(tmpdir(), 'opendawn-phone-e2e-'))
  const app = await startPhone(dir, { clientRoot: process.env.OPENDAWN_COMPANION_BUILD || 'dist/client' })
  const mobile = await browser.newContext({
    viewport: { width: 393, height: 813 },
    locale: 'en-AU',
    colorScheme: 'light',
    serviceWorkers: 'block',
  })
  const issues: string[] = []
  const capture = (target: Page) => {
    target.on('pageerror', (error) => issues.push(error.message))
    target.on('console', (msg) => {
      if (msg.type() === 'error' && !msg.text().includes('Failed to load resource'))
        issues.push(msg.text().slice(0, 180))
    })
  }
  try {
    capture(page)
    const s = app.store,
      shared = addChannel(s, 'channel', 'Community garden')
    addChannel(s, 'session', 'Private project')
    s.addMessage({ role: 'user', text: 'Give me my morning brief.', channel: mainId })
    s.addMessage({
      role: 'assistant',
      text: 'Your morning brief',
      channel: mainId,
      brief: {
        calendar: '2:00 PM – 2:30 PM · Workshop planning with Priya · Studio 2',
        items: [
          { title: 'Workshop catering', detail: 'Email draft ready for review.' },
          { title: 'Workshop agenda', detail: 'Ready for review.' },
          { title: 'Venue quote', detail: 'Confirm the optional catering today.' },
          { title: 'Launch checklist', detail: 'Four email drafts are due by Friday.' },
        ],
      },
    })
    s.addMessage({
      role: 'assistant',
      channel: shared.id,
      text: 'Bring a watering can. <img src="https://example.org/a">',
    })
    const owner = await setupDesktop(page, app, issues)
    await expect(owner.getByText('Private project')).toHaveCount(0)
    const enable = owner.getByRole('button', { name: 'Enable phone access' })
    await expect(enable).toBeDisabled()
    for (const name of ['Everything', 'Community garden', /Allow chat/, /Allow saving/, /I trust this computer/]) {
      await owner.getByRole('checkbox', { name }).check()
    }
    await inspect(page, 'setup')
    await enable.click()
    await expect(owner).toContainText('tailscale serve --https=8443 http://127.0.0.1:' + app.port)
    await owner.getByRole('button', { name: 'Pair a phone' }).click()
    const code = await owner.locator('.phone-grant strong').innerText()
    expect(code).toMatch(/^\d{4} \d{4}$/)
    const phone = await mobile.newPage()
    capture(phone)
    await routePhone(phone, app, issues)
    await phone.goto(privateOrigin)
    const pair = phone.getByRole('button', { name: 'Pair this phone' })
    await expect(pair).toBeVisible()
    await inspect(phone, 'pair')
    await phone.getByLabel('Phone name').fill('Travel phone')
    await phone.getByLabel('Pairing code').fill(code)
    await pair.click()
    await expect(phone.locator('#stream')).toContainText('Workshop catering')
    await expect(phone.locator('#stream')).toContainText('Launch checklist')
    await expect(phone.getByRole('button', { name: 'Work', exact: true })).toHaveCount(0)
    await inspect(phone, 'chat')
    await phone.getByRole('button', { name: 'Brief', exact: true }).click()
    await expect(phone.locator('#stream')).toContainText('Studio 2')
    await inspect(phone, 'brief')
    await phone.reload()
    await expect(phone.locator('#stream')).toContainText('Workshop catering')
    const input = phone.getByRole('textbox', { name: 'Ask OpenDawn' })
    await input.fill('Which checklist should I take?')
    await phone.getByRole('button', { name: 'Ask OpenDawn' }).click()
    await expect(phone.locator('#stream')).toContainText('Paired local reply.')
    await expect(phone.locator('#stream')).toContainText('Which checklist')
    await phone.getByRole('button', { name: 'Tasks', exact: true }).click()
    await phone.getByRole('textbox', { name: 'Save a task for later' }).fill('Bring reusable cups')
    await phone.getByRole('button', { name: 'Save a task for later' }).click()
    await expect(phone.locator('#stream')).toContainText('Bring reusable cups')
    await expect(phone.locator('#stream')).toContainText('Saved for later')
    await inspect(phone, 'tasks')
    expect(s.all('tasks').find((t) => t.prompt === 'Bring reusable cups')?.status).toBe('later')
    await phone.getByRole('button', { name: 'Chat', exact: true }).click()
    await input.fill('This draft stays in Everything')
    await phone.getByRole('button', { name: 'Choose channel' }).click()
    await phone.getByRole('button', { name: 'Community garden' }).click()
    await expect(phone.locator('#stream')).toContainText('<img')
    await expect(phone.locator('#stream img')).toHaveCount(0)
    await expect(input).toHaveValue('')
    await phone.setViewportSize({ width: 320, height: 640 })
    await phone.emulateMedia({ colorScheme: 'dark' })
    await inspect(phone, 'narrow')
    await phone.getByRole('button', { name: 'Choose channel' }).click()
    await phone.getByRole('button', { name: 'Everything' }).click()
    await expect(input).toHaveValue('This draft stays in Everything')
    await phone.getByRole('button', { name: 'Phone settings' }).click()
    await expect(phone.getByRole('dialog')).toContainText('Travel phone')
    await inspect(phone, 'account')
    await phone.getByRole('button', { name: 'Done' }).click()
    await page.bringToFront()
    await expect(owner.getByRole('button', { name: 'Revoke Travel phone' })).toBeVisible({ timeout: 9000 })
    await owner.getByRole('button', { name: 'Revoke Travel phone' }).click()
    await owner.getByRole('button', { name: 'Revoke now' }).click()
    await expect(owner.getByText('Travel phone')).toHaveCount(0)
    await phone.bringToFront()
    if (await phone.locator('#refresh').isVisible()) await phone.locator('#refresh').click()
    await expect(pair).toBeVisible()
    await expect(phone.locator('body')).not.toContainText('Launch checklist')
    await expect(phone.locator('#draft')).toHaveValue('')
    await owner.getByRole('button', { name: 'Turn off phone access' }).click()
    await owner.getByRole('button', { name: 'Turn off and revoke all' }).click()
    await expect(owner.getByRole('button', { name: 'Set up' })).toBeVisible()
    expect(issues).toEqual([])
  } finally {
    await mobile.close()
    await page.close()
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('review two results on desktop, monitor a goal and read current previews on a narrow phone, then withdraw both permissions', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000)
  const dir = mkdtempSync(join(tmpdir(), 'opendawn-phone-work-'))
  const app = await startPhone(dir, { clientRoot: process.env.OPENDAWN_COMPANION_BUILD || 'dist/client' })
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 814 },
    locale: 'en-AU',
    colorScheme: 'light',
    serviceWorkers: 'block',
  })
  const issues: string[] = []
  try {
    const s = app.store
    const goal = sampleGoal(s, mainId)
    const { file } = sampleReport(s, mainId)
    const table = writeArtifact(
      s,
      { kind: 'data', title: 'Garden budget', channel: mainId },
      'Item,Count,Unit price,Total,Section\nSeedling trays,8,7,=B2*C2,East\nTrowels,5,9,=B3*C3,West\nGloves,12,4,=B4*C4,West',
      'you',
    )
    writeArtifact(
      s,
      { kind: 'page', title: 'PRIVATE application', channel: mainId },
      '<script>document.body.innerHTML="PRIVATE"</script>',
      'you',
    )
    const session = addChannel(s, 'session', 'PRIVATE session')
    writeArtifact(
      s,
      { kind: 'document', title: 'PRIVATE document', channel: session.id },
      'Stay on the desktop',
      'you',
    )
    const room = addChannel(s, 'channel', 'Supplies')
    const owner = await setupDesktop(page, app, issues)
    const checkbox = (name: string | RegExp) => owner.getByRole('checkbox', { name })
    await checkbox('Everything').check()
    await checkbox('Supplies').check()
    await checkbox(/I trust this computer/).check()
    await expect(checkbox('Share goal progress')).not.toBeChecked()
    await checkbox('Share goal progress').check()
    await expect(checkbox(/I trust this computer/)).not.toBeChecked()
    await checkbox('Choose Make previews to share').check()
    const picker = owner.getByRole('combobox', { name: 'Make result' })
    await expect(picker).not.toContainText('PRIVATE')
    for (const result of [file, table]) {
      await picker.selectOption(result.id)
      await owner.getByRole('button', { name: 'Review phone preview' }).click()
      const review = owner.getByRole('region', { name: 'Phone preview' })
      await expect(review).toContainText(result.title)
      await expect(review).not.toContainText(/PRIVATE|B2\*C2|https:/)
      if (result === table) {
        await expect(review.getByRole('table')).toContainText('56')
        await review.scrollIntoViewIfNeeded()
        await inspect(page, 'owner-table')
      } else await expect(review).toContainText('Bring seedlings')
      await owner.getByRole('button', { name: 'Share this preview' }).click()
      await expect(review).toHaveCount(0)
    }
    await checkbox(/I trust this computer/).check()
    await owner.getByRole('button', { name: 'Enable phone access' }).click()
    await expect(owner).toContainText('Read-only work')
    await owner.getByRole('button', { name: 'Pair a phone' }).click()
    const code = await owner.locator('.phone-grant strong').innerText()
    const phone = await mobile.newPage()
    phone.on('pageerror', (error) => issues.push(error.message))
    await routePhone(phone, app, issues)
    await phone.goto(privateOrigin)
    await phone.getByLabel('Pairing code').fill(code)
    await phone.getByRole('button', { name: 'Pair this phone' }).click()
    const work = phone.getByRole('button', { name: 'Work', exact: true })
    const stream = phone.locator('#stream')
    const refresh = phone.getByRole('button', { name: 'Refresh from computer' })
    await expect(work).toBeVisible()
    await expect(stream).not.toContainText(/PRIVATE|Workshop plan|Garden budget|seedlings|Trowels/)
    await work.click()
    await expect(stream).toContainText(goal.card.title)
    await expect(stream).toContainText('1 of 3 steps')
    await expect(stream).toContainText('Write a document')
    await expect(stream).not.toContainText(/PRIVATE|seedlings|Trowels/)
    await expect(stream.getByRole('progressbar')).toHaveAttribute('value', '1')
    await expect(phone.getByRole('textbox')).toHaveCount(0)
    await inspect(phone, 'work')
    s.patch('messages', goal.id, { goal: { ...goal.card, phase: 'paused' } })
    await refresh.click()
    await expect(stream).toContainText('Paused')
    await stream.getByRole('button', { name: /Workshop plan/ }).click()
    await expect(stream).toContainText('Bring seedlings')
    await expect(stream).not.toContainText(/PRIVATE|https:/)
    await expect(stream.locator('a,img,iframe,script,form')).toHaveCount(0)
    await inspect(phone, 'document')
    await stream.getByRole('button', { name: /All work/ }).click()
    await stream.getByRole('button', { name: /Garden budget/ }).click()
    await expect(stream.getByRole('table')).toContainText('56')
    await expect(stream.getByRole('table')).not.toContainText('=B2')
    await phone.setViewportSize({ width: 320, height: 640 })
    await phone.emulateMedia({ colorScheme: 'dark' })
    await expect(stream).toContainText('Swipe across to see all 5 columns.')
    await inspect(phone, 'sheet')
    const grid = stream.getByRole('region', { name: 'Table preview' })
    await grid.evaluate((el) => {
      el.scrollLeft = el.scrollWidth
    })
    await expect.poll(() => grid.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
    await expect(stream.getByRole('cell', { name: '56' })).toBeInViewport()
    await expect(stream.getByRole('cell', { name: 'Seedling trays' })).toBeInViewport()
    await inspect(phone, 'sheet-end')
    expect(await stream.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await phone.getByRole('button', { name: 'Chat', exact: true }).click()
    await expect(phone.locator('body')).not.toContainText(/Garden budget|Trowels|seedlings/)
    await work.click()
    await stream.getByRole('button', { name: /Garden budget/ }).click()
    await expect(stream.getByRole('table')).toBeVisible()
    writeArtifact(s, table, 'PRIVATE revised spreadsheet', 'you')
    await refresh.click()
    await expect(stream).toContainText('Preview unavailable')
    await expect(stream).not.toContainText(/PRIVATE|Trowels/)
    await stream.getByRole('button', { name: /All work/ }).click()
    await expect(stream).not.toContainText('Garden budget')
    await stream.getByRole('button', { name: /Workshop plan/ }).click()
    await expect(stream).toContainText('Bring seedlings')
    await phone.getByRole('button', { name: 'Choose channel' }).click()
    await phone.getByRole('button', { name: 'Supplies' }).click()
    await expect(stream).toContainText('No recent goals')
    await expect(stream).not.toContainText(/Workshop plan|Bring seedlings|Trowels/)
    await page.bringToFront()
    await owner.getByText('Manage shared channels').click()
    await owner.getByRole('button', { name: 'Stop sharing Supplies' }).click()
    await owner.getByRole('button', { name: 'Stop sharing now' }).click()
    await expect(owner.getByText('Manage shared channels')).toHaveCount(0)
    s.patch('channels', room.id, { archived: true })
    s.patch('channels', room.id, { archived: false })
    await phone.bringToFront()
    await refresh.click()
    await expect(stream.getByRole('button', { name: /Workshop plan/ })).toBeVisible({ timeout: 13000 })
    await stream.getByRole('button', { name: /Workshop plan/ }).click()
    await expect(stream).toContainText('Bring seedlings')
    await page.bringToFront()
    await owner.getByRole('button', { name: 'Remove preview of Workshop plan' }).click()
    await expect(owner.getByRole('button', { name: 'Remove preview of Workshop plan' })).toHaveCount(0)
    await phone.bringToFront()
    await refresh.click()
    await expect(phone.locator('body')).not.toContainText(/seedlings|Workshop plan/)
    await page.bringToFront()
    await owner.getByRole('button', { name: /Remove preview/ }).click()
    await owner.getByRole('button', { name: 'Stop sharing goals' }).click()
    await expect(owner).not.toContainText('Read-only work')
    await phone.bringToFront()
    await refresh.click()
    await expect(work).toHaveCount(0)
    await expect(phone.locator('body')).not.toContainText(/seedlings|PRIVATE|workshop|Trowels/)
    await expect(phone.getByRole('button', { name: 'Chat', exact: true })).toHaveAttribute('aria-current', 'page')
    expect(issues).toEqual([])
  } finally {
    await mobile.close()
    await page.close()
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('individual notification consent, a closed phone, and an explicit one-use Gmail decision', async ({
  page,
  browser,
}) => {
  test.setTimeout(110_000)
  const dir = mkdtempSync(join(tmpdir(), 'opendawn-phone-permissions-'))
  const app = await startPhone(dir, { clientRoot: process.env.OPENDAWN_COMPANION_BUILD || 'dist/client' })
  const mobile = await browser.newContext({
    viewport: { width: 320, height: 654 },
    locale: 'en-AU',
    colorScheme: 'dark',
    serviceWorkers: 'block',
  })
  const issues: string[] = []
  const endpoint = 'https://web.push.apple.com/' + 'synthetic-fixture'.repeat(3)
  const gmail = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send'
  const deliveries: string[] = []
  const fetchLocal = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input)
    if (new URL(url).origin === app.host) return fetchLocal(input, init)
    deliveries.push(url)
    if (url === endpoint) return new Response(null, { status: 201 })
    if (url === gmail) return Response.json({ id: 'sent1', threadId: 'fixtureThread1' })
    throw new Error('Unexpected destination')
  }
  const keys = { p256dh: [...createECDH('prime256v1').generateKeys()], auth: [...randomBytes(16)] }
  async function openPhone(alreadyGranted = false) {
    const phone = await mobile.newPage()
    phone.on('pageerror', (error) => issues.push(error.message))
    await routePhone(phone, app, issues)
    // Native push stays blocked. Exercise application code with a synthetic
    // browser grant and subscription, including the explicit permission tap.
    await phone.addInitScript(
      ({ endpoint, keys, alreadyGranted }) => {
        const fixture = { prompts: 0, installs: 0, subscriptions: 0, removals: 0 }
        Object.assign(window, { phoneFixture: fixture })
        const notification = {
          permission: alreadyGranted ? 'granted' : 'default',
          async requestPermission() {
            fixture.prompts++
            return (notification.permission = 'granted')
          },
        }
        Object.defineProperty(window, 'Notification', { configurable: true, value: notification })
        Object.defineProperty(window, 'PushManager', { configurable: true, value: class {} })
        const subscription = {
          endpoint,
          getKey: (key: keyof typeof keys) => Uint8Array.from(keys[key]).buffer,
          async unsubscribe() {
            fixture.removals++
            return true
          },
        }
        let installed = alreadyGranted
        const registration = {
          active: { scriptURL: location.origin + '/notify.js' },
          pushManager: {
            async getSubscription() {
              return fixture.subscriptions || alreadyGranted ? subscription : null
            },
            async subscribe(options: { applicationServerKey: Uint8Array; userVisibleOnly: boolean }) {
              if (!options.userVisibleOnly || options.applicationServerKey.length !== 65)
                throw Error('Invalid browser key')
              fixture.subscriptions++
              return subscription
            },
          },
          async unregister() {
            installed = false
          },
        }
        Object.defineProperty(navigator, 'serviceWorker', {
          configurable: true,
          value: {
            async register(url: string) {
              if (url !== '/notify.js') throw Error('Unknown worker')
              installed = true
              fixture.installs++
              return registration
            },
            get ready() {
              return Promise.resolve(registration)
            },
            async getRegistration() {
              return installed ? registration : undefined
            },
          },
        })
      },
      { endpoint, keys, alreadyGranted },
    )
    await phone.goto(privateOrigin)
    return phone
  }
  try {
    const s = app.store
    s.meta('preferences', { ...s.settings, quietStart: '00:00', quietEnd: '00:00' })
    const { draft } = sampleMail(app.worker, mainId)
    const owner = await setupDesktop(page, app, issues)
    await owner.getByRole('checkbox', { name: 'Everything' }).check()
    await owner.getByRole('checkbox', { name: /I trust this computer/ }).check()
    await owner.getByRole('button', { name: 'Enable phone access' }).click()
    await owner.getByRole('button', { name: 'Pair a phone' }).click()
    const code = await owner.locator('.phone-grant strong').innerText()
    let phone = await openPhone()
    await phone.getByLabel('Phone name').fill('Fixture phone')
    await phone.getByLabel('Pairing code').fill(code)
    await phone.getByRole('button', { name: 'Pair this phone' }).click()
    await expect(phone.locator('#space')).toBeVisible()
    await expect(phone.locator('#review-mail')).toBeHidden()
    await expect(phone.locator('body')).not.toContainText(sampleDraft.subject)
    await page.bringToFront()
    await owner.getByText('Notifications · Off', { exact: true }).click({ timeout: 10_000 })
    await owner.getByRole('checkbox', { name: 'Email reviews allowed on this phone' }).check()
    await owner.getByRole('checkbox', { name: 'Everything' }).check()
    await owner.getByLabel('Push service contact email').fill('contact@example.test')
    const allow = owner.getByRole('button', { name: 'Allow notifications' })
    await expect(allow).toBeDisabled()
    await owner.getByRole('checkbox', { name: /I agree to use/ }).check()
    await inspect(page, 'notifications-setup')
    await allow.click()
    await expect(owner).toContainText('Waiting for phone')
    await phone.bringToFront()
    await phone.locator('#refresh').click()
    await phone.getByRole('button', { name: 'Phone settings' }).click()
    const enable = phone.getByRole('button', { name: 'Enable notifications' })
    await expect(enable).toBeVisible()
    await inspect(phone, 'notifications')
    expect(await phone.evaluate(() => Reflect.get(window, 'phoneFixture'))).toEqual({
      prompts: 0,
      installs: 0,
      subscriptions: 0,
      removals: 0,
    })
    await enable.click()
    await expect(phone.locator('#alerts-state')).toContainText('On.')
    expect(await phone.evaluate(() => Reflect.get(window, 'phoneFixture'))).toEqual({
      prompts: 1,
      installs: 1,
      subscriptions: 1,
      removals: 0,
    })
    expect(deliveries).toEqual([])
    await phone.close()
    await page.bringToFront()
    await owner.getByText('Email review · Off', { exact: true }).click()
    await owner.getByLabel('Pending Gmail draft').selectOption(draft.id)
    await owner.getByRole('button', { name: 'Review email for phone' }).click()
    const review = owner.getByRole('region', { name: 'Email to share' })
    await expect(review).toContainText(sampleDraft.subject)
    await expect(review).toContainText(sampleDraft.body)
    await expect(review.locator('img')).toHaveCount(0)
    const authorize = review.getByRole('button', { name: 'Allow one decision' })
    await expect(authorize).toBeDisabled()
    await review.getByRole('checkbox').check()
    await review.scrollIntoViewIfNeeded()
    await inspect(page, 'authorize')
    await authorize.click()
    await expect(owner.getByRole('button', { name: 'Revoke email review' })).toBeVisible()
    await expect.poll(() => deliveries, { timeout: 12_000 }).toEqual([endpoint])
    phone = await openPhone(true)
    const open = phone.getByRole('button', { name: /Review email/ })
    await expect(open).toBeVisible()
    await expect(phone.locator('body')).not.toContainText(sampleDraft.subject)
    await open.click()
    const draftView = phone.getByRole('dialog', { name: 'Review email' })
    await expect(draftView).toContainText(sampleDraft.subject)
    await expect(draftView).toContainText(sampleDraft.body)
    await expect(draftView).toContainText(sampleDraft.cc[0])
    await expect(draftView.locator('img')).toHaveCount(0)
    await inspect(phone, 'mail')
    await phone.evaluate(() => window.dispatchEvent(new Event('pagehide')))
    await expect(phone.locator('#mail-body')).toBeEmpty()
    await phone.evaluate(() => window.dispatchEvent(new Event('pageshow')))
    await open.click()
    await draftView.getByRole('button', { name: 'Send with Gmail' }).click()
    await draftView.getByRole('button', { name: 'Cancel' }).click()
    expect(deliveries).toEqual([endpoint])
    await draftView.getByRole('button', { name: 'Send with Gmail' }).click()
    await inspect(phone, 'confirm-mail')
    await draftView.getByRole('button', { name: 'Confirm and send' }).click()
    await expect(phone.locator('#action-status')).toContainText('Gmail accepted')
    await expect(phone.locator('#mail-body')).toBeEmpty()
    await expect(open).toBeHidden()
    expect(deliveries).toEqual([endpoint, gmail])
    expect(s.need('approvals', draft.id).state).toBe('approved')
    await phone.locator('#profile').click()
    await phone.getByRole('button', { name: 'Turn off notifications' }).click()
    await expect(phone.locator('#alerts-state')).toContainText('Off.')
    expect(await phone.evaluate(() => Reflect.get(window, 'phoneFixture').removals)).toBe(1)
    expect(issues).toEqual([])
  } finally {
    await mobile.close()
    await page.close()
    await app.close()
    globalThis.fetch = fetchLocal
    rmSync(dir, { recursive: true, force: true })
  }
})
