import { test, expect, button, item } from './fixture.ts'
import { chooseComparison, mockComparison } from './comparison-fixture.ts'

test('compare five public sites and send just their selected pricing pages to chat', async ({ page, opendawn }) => {
  const { sites, visits, restore } = mockComparison()
  try {
    await button(page, 'Add to chat').click()
    await item(page, 'Search the web').click()
    await chooseComparison(page, 'chat')
    expect(visits).toEqual(sites.flatMap((site) => [site, site + 'pricing']))
    await expect.poll(() => opendawn.log.length).toBe(1)
    const prompt = JSON.stringify(opendawn.log[0].messages)
    expect(prompt).not.toContain('Unselected landing page')
    for (const site of sites) expect(prompt).toContain(site + 'pricing')
    await expect(page.locator('.db-citations summary')).toHaveText('5 sources')
    const data = await opendawn.api()
    expect(data.messages.find((m) => m.searchReading)?.webSources?.map((s) => s.url)).toEqual(
      sites.map((s) => s + 'pricing'),
    )
    expect(opendawn.instance.worker.browser.status().mode).toBe('closed')
    expect(data.approvals).toHaveLength(0)
    expect(data.artifacts).toHaveLength(0)
  } finally {
    restore()
  }
})
