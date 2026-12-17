import { test, expect, button } from './fixture.ts'
import { syntheticMcp } from '../tests/mcp-oauth-fixture.ts'
import type { Locator } from '@playwright/test'
import { hostedMcp } from '../shared/mcp-catalog.ts'
for (const width of [1280, 375])
  test('OAuth directory and hosted browser sign-in at ' + width, async ({ page, opendawn, browserName }) => {
    const activate = (el: Locator) => (browserName === 'webkit' ? el.press('Enter') : el.click())
    const provider = syntheticMcp()
    try {
      await page.setViewportSize({ width, height: 840 })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      if (width < 760) {
        await activate(button(page, 'Account and settings'))
        await activate(page.getByRole('menuitem', { name: 'Plugins', exact: true }))
      } else await activate(button(page, 'Plugins'))
      const dialog = page.getByRole('dialog')
      await expect(dialog.getByRole('heading', { name: 'Connect with OAuth' })).toBeVisible()
      await activate(button(dialog, 'OAuth'))
      await expect(button(dialog, 'OAuth')).toHaveAttribute('aria-pressed', 'true')
      await expect(dialog.getByRole('heading', { name: 'Requires app registration' })).toBeVisible()
      await expect(dialog.locator('.dp-grid .dp-hosted-mark')).toHaveCount(hostedMcp.length)
      await expect(dialog.locator('.dp-grid').getByText('Slack', { exact: true })).toBeVisible()
      const fits = async () =>
        expect(
          await dialog.evaluate((el) =>
            [el, ...el.querySelectorAll('.dp-pane,.dp-directory,.dp-grid,.dp-details,.dp-oauth-action')].every(
              (e) => e.clientWidth + 1 >= e.scrollWidth,
            ),
          ),
        ).toBe(true)
      await fits()
      if (process.env.OPENDAWN_OAUTH_SHOTS)
        await page.screenshot({
          path: process.env.OPENDAWN_OAUTH_SHOTS + '/catalog-' + width + '.png',
          animations: 'disabled',
        })
      await activate(dialog.getByRole('button', { name: /need app registration/ }))
      const unconfigured = dialog.getByRole('heading', { name: 'Requires app registration' }).locator('..')
      await expect(unconfigured.getByRole('button').first()).toBeFocused()
      await expect(unconfigured.getByRole('button').first()).toBeInViewport()
      await activate(button(dialog, 'Search plugins'))
      await dialog.getByRole('textbox', { name: 'Search plugins' }).fill('linear')
      await activate(dialog.locator('.dp-grid').getByRole('button', { name: /Linear/ }))
      const link = dialog.getByRole('link', { name: 'Continue with Linear' })
      await expect(link).toBeVisible()
      await fits()
      if (process.env.OPENDAWN_OAUTH_SHOTS)
        await page.screenshot({ path: process.env.OPENDAWN_OAUTH_SHOTS + '/authorize-' + width + '.png' })
      expect(provider.log).toEqual([])
      const ctx = page.context(),
        external: string[] = []
      // Catch the initial navigation. A browser redirect can bypass routing
      // for subsequent hops, so never let the synthetic consent URL escape.
      await ctx.route('**/api/connectors/mcp/oauth/launch/*', async (route) => {
        const result = await route.fetch({ maxRedirects: 0 })
        external.push(result.headers().location || 'status-' + result.status())
        await route.fulfill({ contentType: 'text/plain', body: 'Simulated provider' })
      })
      const tab = ctx.waitForEvent('page')
      await activate(link)
      const consent = await tab
      try {
        expect(external).toHaveLength(1)
        expect(external[0]).toMatch(/^https:/)
        const callback = provider.authorize(new URL(external[0]))
        await consent.goto(callback.href)
        await expect(consent.locator('body')).toContainText('Return to OpenDawn')
        expect(consent.url()).toBe(provider.config.redirect)
        await expect(dialog).toContainText('Tools (2)')
        await expect(dialog).not.toContainText('fixture-private')
        expect(provider.log.slice(2)).toEqual([
          'register',
          'authorization_code',
          'initialize',
          'notifications/initialized',
          'tools/list',
        ])
        expect(opendawn.log).toEqual([])
      } finally {
        await consent.close()
      }
      await activate(button(dialog, 'Close plugins'))
      await expect(dialog).toHaveCount(0)
      opendawn.instance.worker.stream = async function* (request) {
        const tool = request.tools?.find((t) => t.definition.name.endsWith('_find_issue'))
        if (tool) tool.call = {}
        else yield 'One issue in the approved result.'
      }
      const composer = page.locator('.chat .composer textarea')
      await composer.fill('Which of my Linear issues are open?')
      await activate(button(page.locator('.chat'), 'Send message'))
      const review = page.locator('.approval-card').filter({ hasText: 'Run find_issue' })
      await expect(review).toContainText('Server: Linear')
      await expect(dialog).toHaveCount(0)
      expect(provider.log).not.toContain('tools/call')
      await activate(button(review, 'Allow once'))
      await expect(page.locator('.chat')).toContainText('One issue in the approved result.')
      expect(provider.log.filter((v) => v === 'tools/call')).toHaveLength(1)
      await composer.fill('I dont see the OAuth connection list')
      await activate(button(page.locator('.chat'), 'Send message'))
      await activate(button(page, 'Open OAuth connections'))
      await expect(button(dialog, 'OAuth')).toHaveAttribute('aria-pressed', 'true')
      await expect(dialog.locator('.dp-grid')).not.toHaveCount(0)
    } finally {
      provider.restore()
    }
  })

for (const source of ['custom', 'import'])
  test(
    'Settings and My plugins reach OAuth and ' + source + ' sign-in',
    async ({ page, opendawn, browserName }) => {
      const activate = (el: Locator) => (browserName === 'webkit' ? el.press('Enter') : el.click())
      const provider = syntheticMcp()
      try {
        await page.keyboard.press('Control+,')
        const dialog = page.getByRole('dialog')
        await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
        await dialog.locator('.pref-nav input').fill('oauth')
        await activate(dialog.locator('.pref-nav').getByRole('button', { name: /^Plugins/ }))
        await activate(dialog.getByRole('button', { name: /Connect with OAuth/ }))
        await expect(button(dialog, 'OAuth')).toHaveAttribute('aria-pressed', 'true')
        await activate(dialog.locator('.dp-grid').getByRole('button', { name: /Linear/ }))
        await expect(dialog.getByRole('link', { name: 'Continue with Linear' })).toBeVisible()
        await activate(button(dialog, 'Browse'))
        await expect(button(dialog, 'OAuth')).toHaveAttribute('aria-pressed', 'true')
        const mine = dialog.getByRole('button', { name: /1 connected.*My plugins/ })
        await activate(mine)
        await activate(button(dialog, 'Connect with OAuth'))
        await expect(button(dialog, 'OAuth')).toHaveAttribute('aria-pressed', 'true')
        await activate(mine)
        await activate(button(dialog, 'Add custom connector'))
        const link = dialog.getByRole('link', { name: 'Sign in with OAuth' })
        if (source === 'custom') {
          await dialog.getByLabel('Name', { exact: true }).fill('Issue tracker')
          await dialog.getByLabel('Server URL').fill(provider.url)
          await expect(link).toHaveCount(0)
          await dialog.getByRole('checkbox', { name: /Trust https/ }).press('Space')
          await expect(link).toBeVisible()
          await dialog.getByLabel('Bearer token').fill('demo-token')
          await expect(link).toHaveCount(0)
          await dialog.getByLabel('Bearer token').fill('')
        } else {
          await activate(button(dialog, 'Import'))
          await activate(dialog.getByText('Paste configuration', { exact: true }))
          await dialog.getByLabel('JSON or TOML').fill(
            JSON.stringify({
              mcpServers: { 'Issue tracker': { url: provider.url, disabled_tools: ['get_team'] } },
            }),
          )
          await activate(button(dialog, 'Preview servers'))
        }
        await expect(link).toBeVisible()
        expect(provider.log).toEqual([])
        const ctx = page.context()
        const consentURL = Promise.withResolvers<string>()
        await ctx.route('**/api/connectors/mcp/oauth/launch/*', async (route) => {
          const response = await route.fetch({ maxRedirects: 0 })
          consentURL.resolve(response.headers().location)
          await route.fulfill({ contentType: 'text/plain', body: 'Simulated provider' })
        })
        const tab = ctx.waitForEvent('page')
        await activate(link)
        const consent = await tab
        try {
          await expect(button(dialog, source === 'custom' ? 'Connect server' : 'Connect selected')).toBeDisabled()
          await expect(button(dialog, 'Cancel sign-in')).toBeVisible()
          const callback = provider.authorize(new URL(await consentURL.promise))
          await consent.goto(callback.href)
          await expect(dialog.getByRole('heading', { name: 'Issue tracker' })).toBeVisible()
          await expect(dialog).toContainText(source === 'custom' ? 'Tools (2)' : 'Tools (1)')
          expect(opendawn.log).toEqual([])
          expect(provider.log).not.toContain('tools/call')
        } finally {
          await consent.close()
        }
      } finally {
        provider.restore()
      }
    },
  )
