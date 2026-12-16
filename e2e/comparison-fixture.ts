import dns from 'node:dns/promises'
import { EventEmitter } from 'node:events'
import type { IncomingMessage } from 'node:http'
import https, { type RequestOptions } from 'node:https'
import { Readable } from 'node:stream'
import { mock } from 'node:test'
import type { Page } from '@playwright/test'
import { button, expect, field } from './fixture.ts'

const names = ['Cobalt', 'Indigo', 'Amber', 'Rose', 'Violet']
const sites = names.map((name) => 'https://' + name.toLowerCase() + '.example.org/')

/** Exercise the real reader, extraction, consent and routing, replacing only
 * outside destinations. Call restore in finally, including on a failed check. */
export function mockComparison() {
  const visits: string[] = []
  const lookup = mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8' }])
  const fetch = mock.method(https, 'get', (options: RequestOptions, deliver: (r: IncomingMessage) => void) => {
    const url = 'https://' + options.servername + options.path
    visits.push(url)
    const index = sites.findIndex((site) => url === site || url === site + 'pricing')
    const name = names[index]
    const child = options.path === '/pricing'
    const raw = child
      ? '<title>' +
        name +
        ' prices</title><main><p>' +
        name +
        ' Business costs AUD $' +
        (20 + index) +
        ' per month, billed annually.</p></main>'
      : '<title>' + name + ' home</title><nav><a href="/pricing">Pricing</a></nav><p>Unselected landing page.</p>'
    deliver(
      Object.assign(Readable.from([Buffer.from(raw)]), {
        statusCode: index === -1 ? 404 : 200,
        headers: { 'content-type': 'text/html' },
      }) as unknown as IncomingMessage,
    )
    return new EventEmitter()
  })
  return {
    sites: [...sites],
    visits,
    restore: () => {
      fetch.mock.restore()
      lookup.mock.restore()
    },
  }
}

/** Enter the five sites if the caller did not already supply them as seeds.
 * Only the five pricing excerpts can reach the approved destination. */
export async function chooseComparison(page: Page, target: 'goal' | 'chat' = 'goal') {
  const panel = page.getByRole('dialog', { name: 'Search the web' })
  await expect(panel).toBeVisible()
  const input = field(panel, 'Starting addresses')
  if (!(await input.isVisible())) await panel.getByRole('button', { name: /^Compare sites/ }).click()
  if (!(await input.inputValue()).trim()) await input.fill(sites.join('\n'))
  await expect(input).toHaveValue(sites.join('\n'))
  await panel.getByRole('combobox', { name: 'Navigation' }).selectOption('pricing')
  await button(panel, 'Review sites').click()
  await button(panel, 'Start reading').click()
  await expect(panel.getByRole('heading', { name: 'Review evidence' })).toBeVisible()
  await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(0)
  for (const name of names) {
    await panel.getByRole('checkbox', { name: 'Share ' + name + ' prices', exact: true }).check()
  }
  if (target === 'chat') await panel.getByRole('combobox', { name: 'Output' }).selectOption('chat')
  await button(panel, target === 'goal' ? 'Use 5 excerpts' : 'Send 5 excerpts').click()
  await expect(panel).toHaveCount(0)
}
