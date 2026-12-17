import { test, expect, button, sendMessage } from './fixture.ts'
import type { Connector } from '../shared/connectors.ts'

for (const width of [1280, 375])
  test('Apple Reminders setup and a read check stay in chat at ' + width, async ({ page, opendawn }) => {
    const { worker, store } = opendawn.instance
    const requests: unknown[] = []
    let apple: Connector | undefined
    let denied = false
    let reads = 0
    worker.kit.list = () => (apple ? [apple] : [])
    worker.kit.recent = async (options) => {
      expect(options?.connectorId).toBe('reminders-test')
      expect(options?.kind).toBe('reminder')
      reads++
      return { items: [], errors: [], truncated: false }
    }
    await page.setViewportSize({ width, height: 840 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.exposeFunction('fakeApple', (req: { action: string; service: string; connectorId?: string }) => {
      requests.push(req)
      if (req.action === 'connect') {
        if (denied) return { status: 'denied' }
        apple = {
          kind: 'apple',
          apple: 'reminders',
          id: 'reminders-test',
          name: 'Apple Reminders',
          appleStatus: 'connected',
          createdAt: '2026-01-01',
          actions: [],
          sources: ['reminder'],
        }
      } else if (apple && req.action === 'allowCreation' && req.connectorId === apple.id) {
        apple = { ...apple, appleDestination: 'Fixture list', actions: ['create_reminder'] }
      } else throw new Error('Unexpected native request')
      return { status: 'connected', connectorId: apple.id }
    })
    await page.evaluate(() => {
      const host = window as Window & { fakeApple?: unknown }
      Object.defineProperty(window, 'webkit', {
        configurable: true,
        value: { messageHandlers: { opendawnApple: { postMessage: host.fakeApple } } },
      })
    })
    await sendMessage(page, 'Check my emails every 15 minutes')
    await expect(page.locator('.chat')).toContainText('Every 15 minutes')
    const before = store.all('routines')
    await sendMessage(page, 'setup apple reminders for me')
    const connect = button(page, 'Connect Apple Reminders')
    await expect(connect).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(requests).toEqual([])
    await connect.click()
    await expect(button(page, 'Test connection')).toBeVisible()
    expect(reads).toBe(0)
    await sendMessage(page, 'i have apple reminders plugin connected test it pls')
    await expect(page.locator('.chat')).toContainText('no incomplete reminders')
    await expect(page.locator('.chat')).toContainText('Access is read-only')
    expect(requests).toEqual([{ action: 'connect', service: 'reminders' }])
    expect(reads).toBe(1)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await button(page, 'Allow reminder creation').last().click()
    await expect(button(page, 'Allow reminder creation')).toHaveCount(0)
    await button(page, 'Test connection').last().click()
    await expect(page.locator('.chat')).toContainText('for your approval on this Mac')
    expect(reads).toBe(2)
    expect(requests[1]).toEqual({ action: 'allowCreation', service: 'reminders', connectorId: 'reminders-test' })
    expect(requests).toHaveLength(2)
    // A saved plugin can lose permission after a native build or a Settings change.
    apple = { ...apple!, appleStatus: 'denied', actions: [], appleDestination: undefined }
    denied = true
    await sendMessage(page, 'Test my Apple Reminders connection')
    await expect(page.locator('.chat')).toContainText('Privacy & Security → Reminders')
    const reconnect = button(page, 'Reconnect Apple Reminders').last()
    await expect(reconnect).toBeVisible()
    await expect(button(page, 'Allow reminder creation')).toHaveCount(0)
    expect(requests).toHaveLength(2)
    await reconnect.click()
    await expect(page.getByText('Allow OpenDawn in System Settings', { exact: false })).toBeVisible()
    denied = false
    await reconnect.click()
    await expect(button(page, 'Test connection').last()).toBeVisible()
    await expect(button(page, 'Allow reminder creation').last()).toBeVisible()
    expect(reads).toBe(2)
    expect(requests.slice(2)).toEqual(Array(2).fill({ action: 'connect', service: 'reminders' }))
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(store.all('approvals')).toHaveLength(0)
    expect(store.all('routines')).toEqual(before)
    expect(await page.locator('.chat').evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBeTruthy()
  })
