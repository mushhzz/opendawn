import { test, expect } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { application, listen } from '../server/app.ts'

type Fixture = {
  menu: boolean
  status: boolean
  awake: boolean
  login: 'off' | 'on' | 'pending' | 'developer' | 'temporary' | 'unavailable'
  next: 'ready' | 'cancelled' | 'login' | 'pending' | 'offline'
  changes: string[]
}
type TestWindow = Window & { macFixture: Fixture; opendawnTakeMacGesture: () => string }

test('Mac preferences use explicit gestures, handle login approvals and errors, and stay out of regular browsers', async ({
  page,
}) => {
  test.setTimeout(90_000)
  const dir = mkdtempSync(join(tmpdir(), 'opendawn-mac-preferences-'))
  const app = await application({
    dir,
    worker: false,
    clientRoot: process.env.OPENDAWN_TEXT_BUILD || 'dist/client',
  })
  const errors: string[] = []
  try {
    const host = await listen(app.server)
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== host || url.pathname.startsWith('/api/mac-tools/')) {
        errors.push('Unexpected browser request')
        return route.abort()
      }
      if (url.pathname === '/api/models') return route.fulfill({ json: [] })
      return route.continue()
    })
    async function open() {
      await page.goto(host)
      await page.locator('.workspace').waitFor()
      await page.keyboard.press('Control+,')
      const settings = page.getByRole('dialog', { name: 'Settings' })
      await settings.locator('.pref-nav').getByRole('button', { name: 'General', exact: true }).click()
      return settings.getByRole('region', { name: 'Mac app' })
    }
    await expect(await open()).toHaveCount(0)
    const swift = readFileSync('scripts/macos/MacPreferencePolicy.swift', 'utf8')
    const gesture = /static let gestureScript = #"""([\s\S]*?)"""#/.exec(swift)?.[1]
    if (!gesture) throw Error('Missing native gesture code')
    // Exercise exactly the click handler shipped in the isolated WebKit world.
    // The bridge and all OS state in this fixture are synthetic and in memory.
    await page.addInitScript({ content: gesture })
    await page.addInitScript(() => {
      const win = window as unknown as TestWindow
      const fixture: Fixture = {
        menu: true,
        status: false,
        awake: false,
        login: 'off',
        next: 'ready',
        changes: [],
      }
      win.macFixture = fixture
      Object.defineProperty(window, 'webkit', {
        value: {
          messageHandlers: {
            opendawnMacPreferences: {
              async postMessage({ action }: { action: string }) {
                if (fixture.next === 'offline') throw Error('Offline')
                if (action === 'read') return { ...fixture }
                const ticket = win.opendawnTakeMacGesture()
                if (ticket !== action || win.opendawnTakeMacGesture() !== '') throw Error('Missing gesture')
                fixture.changes.push(action)
                if (action === 'hideMenu') fixture.menu = fixture.status = false
                if (action === 'showMenu') fixture.menu = true
                if (action === 'showStatus' || action === 'hideStatus') fixture.status = action === 'showStatus'
                if (action === 'keepAwake' || action === 'allowSleep') fixture.awake = action === 'keepAwake'
                if (action === 'addLogin' || action === 'removeLogin') {
                  // Returning focus from an OS sheet must not erase its result.
                  window.dispatchEvent(new Event('focus'))
                  if (fixture.next === 'cancelled' || fixture.next === 'login')
                    return { ...fixture, issue: fixture.next }
                  fixture.login = action === 'removeLogin' ? 'off' : fixture.next === 'pending' ? 'pending' : 'on'
                }
                return { ...fixture }
              },
            },
          },
        },
      })
    })

    const area = await open()
    const menu = area.getByRole('switch', { name: /Show OpenDawn/ })
    const status = area.getByRole('switch', { name: /Show your status/ })
    const awake = area.getByRole('switch', { name: /awake/ })
    const login = area.getByRole('switch', { name: /login/ })
    const change = (value: Partial<Fixture>, refresh = false) =>
      page.evaluate(
        ({ value, refresh }) => {
          Object.assign((window as unknown as TestWindow).macFixture, value)
          if (refresh) window.dispatchEvent(new Event('focus'))
        },
        { value, refresh },
      )
    const actions = () => page.evaluate(() => (window as unknown as TestWindow).macFixture.changes)
    await expect(menu).toBeChecked()
    for (const option of [status, awake, login]) await expect(option).not.toBeChecked()
    await menu.evaluate((element: HTMLButtonElement) => element.click())
    expect(await actions()).toEqual([])
    await status.click()
    await expect(status).toBeChecked()
    await menu.click()
    await expect(status).toBeDisabled()
    await expect(status).not.toBeChecked()
    await menu.click()
    await expect(status).toBeEnabled()
    await expect(status).not.toBeChecked()
    await awake.press('Space')
    await expect(awake).toBeChecked()
    await awake.click()
    await expect(awake).not.toBeChecked()
    expect(await actions()).toEqual(['showStatus', 'hideMenu', 'showMenu', 'keepAwake', 'allowSleep'])
    await change({ next: 'cancelled' })
    await login.click()
    await expect(login).not.toBeChecked()
    await expect(area.getByRole('status')).toContainText('Cancelled')
    await change({ next: 'login' })
    await login.click()
    await expect(login).not.toBeChecked()
    await expect(area.getByRole('alert')).toContainText('Locally signed')
    await area.getByRole('button', { name: /Open Login Items/ }).click()
    expect((await actions()).at(-1)).toBe('manageLogin')
    await change({ next: 'pending' })
    await login.click()
    await expect(login).toBeDisabled()
    await expect(login).not.toBeChecked()
    await expect(area).toContainText('needs your approval')
    await page.setViewportSize({ width: 390, height: 790 })
    // The login controls exist at both widths. Wait for the mobile Settings
    // layout to replace the desktop sidebar before measuring the available space.
    await expect(page.getByRole('dialog', { name: 'Settings' }).locator('.pref-back')).toBeVisible()
    await expect(area.getByRole('button', { name: 'Remove login item' })).toBeVisible()
    expect(await area.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    if (process.env.OPENDAWN_TEXT_AXE) {
      const axe = await new AxeBuilder({ page })
        .include('[aria-label="Mac app"]')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
      expect(axe.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
    }
    await area.getByRole('button', { name: 'Remove login item' }).click()
    await expect(login).toBeEnabled()
    await change({ login: 'on', next: 'ready' }, true)
    await expect(login).toBeChecked()
    await login.click()
    await expect(login).not.toBeChecked()
    await change({ login: 'developer' }, true)
    await expect(login).toBeDisabled()
    await expect(area).toContainText('developer launcher')
    await change({ login: 'temporary' }, true)
    await expect(area).toContainText('permanent folder')
    await change({ next: 'offline' }, true)
    await expect(area.getByRole('alert')).toContainText('try again')
    await expect(menu).toBeDisabled()
    await change({ next: 'ready', login: 'off' })
    await area.getByRole('button', { name: 'Try again' }).click()
    await expect(login).toBeEnabled()
    expect(errors).toEqual([])
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
