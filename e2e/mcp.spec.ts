import { test, expect, button } from './fixture.ts'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

for (const width of [1280, 375])
  test('MCP preview, local consent and tool discovery at ' + width, async ({ page, opendawn }) => {
    const { dir } = opendawn
    const old = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CODEX_HOME: process.env.CODEX_HOME }
    const definition = {
      command: process.execPath,
      args: [join(import.meta.dirname, '..', 'tests', 'fixtures', 'mcp-stdio.mjs'), 'private-argument'],
      cwd: dir,
      env: { MY_KEY: 'private-env' },
    }
    const source = { mcpServers: { Example: definition, Disabled: { ...definition, disabled: true } } }
    writeFileSync(join(dir, '.claude.json'), JSON.stringify(source))
    writeFileSync(
      join(dir, 'config.toml'),
      `[mcp_servers.Example]\ncommand = ${JSON.stringify(definition.command)}\nargs = ${JSON.stringify(definition.args)}\ncwd = ${JSON.stringify(dir)}\nenabled_tools = ["sample"]`,
    )
    process.env.CLAUDE_CONFIG_DIR = dir
    process.env.CODEX_HOME = dir
    try {
      await page.setViewportSize({ width, height: 840 })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      if (width < 760) {
        await button(page, 'Account and settings').click()
        await page.getByRole('menuitem', { name: 'Plugins', exact: true }).click()
      } else await button(page, 'Plugins').click()
      await page.getByRole('button', { name: /1 connected.*My plugins/ }).click()
      await button(page, 'Add custom connector').click()
      const dialog = page.getByRole('dialog')
      await expect(dialog.getByRole('heading', { name: 'MCP server' })).toBeVisible()
      const fit = async () =>
        expect(
          await dialog.evaluate((el) =>
            [el, ...el.querySelectorAll('.dp-pane,.dp-details,.dp-mcp-item,.dp-mcp-tabs,.dp-connect')].every(
              (e) => e.clientWidth + 1 >= e.scrollWidth,
            ),
          ),
        ).toBe(true)
      await dialog.getByLabel('Name', { exact: true }).fill('Cloud tools')
      const address = dialog.getByLabel('Server URL', { exact: false })
      await address.fill('https://tools.example/mcp')
      await expect(button(dialog, 'Connect server')).toBeDisabled()
      await dialog.getByRole('checkbox', { name: /Trust https/ }).check()
      await expect(button(dialog, 'Connect server')).toBeEnabled()
      await address.fill('https://new.example/mcp')
      await expect(button(dialog, 'Connect server')).toBeDisabled()
      await fit()
      await button(dialog, 'Local command').click()
      await dialog.getByLabel('Name', { exact: true }).fill('Local tools')
      await dialog.getByLabel('Executable').fill(process.execPath)
      await dialog.getByLabel('Arguments').fill(definition.args.join('\n'))
      await button(dialog, 'Preview command').click()
      await expect(button(dialog, 'Launch and connect')).toBeDisabled()
      await fit()
      await button(dialog, 'Import').click()
      if (process.env.OPENDAWN_MCP_SHOTS)
        await page.screenshot({ path: join(process.env.OPENDAWN_MCP_SHOTS, 'import-' + width + '.png') })
      await dialog.getByRole('button', { name: /Claude Code/ }).click()
      await expect(dialog).toContainText('Disabled in the source configuration')
      await expect(dialog).not.toContainText('private-')
      await expect(dialog.getByLabel('Import Disabled')).toBeDisabled()
      await dialog.getByLabel('Import Example').check()
      const go = button(dialog, 'Launch and connect')
      await expect(go).toBeDisabled()
      await dialog.getByLabel(/I’ve checked/).check()
      await expect(go).toBeEnabled()
      await fit()
      if (process.env.OPENDAWN_MCP_SHOTS)
        await page.screenshot({ path: join(process.env.OPENDAWN_MCP_SHOTS, 'check-' + width + '.png') })
      expect(existsSync(join(dir, 'calls'))).toBe(false)
      await go.click()
      await button(dialog, 'View tools').click()
      await expect(dialog).toContainText('Tools (3)')
      if (width < 760) await button(page, 'All plugins').click()
      await button(page, 'Add custom connector').click()
      await button(dialog, 'Import').click()
      await dialog.getByRole('button', { name: /^Codex/ }).click()
      await expect(dialog).toContainText('That name is already in use')
      await dialog.getByLabel('Connection name').fill('Codex sample')
      await dialog.getByLabel(/I’ve checked/).check()
      await go.click()
      await expect(dialog.getByRole('heading', { name: 'Codex sample' })).toBeVisible()
      await expect(dialog).toContainText('Tools (1)')
      expect(readFileSync(join(dir, 'calls'), 'utf8')).toBe(
        'launched\ninitialize\nnotifications/initialized\ntools/list\n'.repeat(2),
      )
      expect(opendawn.log).toEqual([])
    } finally {
      for (const [key, value] of Object.entries(old))
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
    }
  })
