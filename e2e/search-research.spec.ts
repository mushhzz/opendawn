import dns from 'node:dns/promises'
import { EventEmitter } from 'node:events'
import https, { type RequestOptions } from 'node:https'
import type { IncomingMessage } from 'node:http'
import { Readable } from 'node:stream'
import { mock } from 'node:test'
import { test, expect, button, field, sendMessage } from './fixture.ts'

test('a research question shares only checked page text with chat and attaches citations', async ({
  page,
  opendawn,
}) => {
  const visits: string[] = []
  const articles: Record<string, string> = {
    Acacia: 'There are many different species of acacia across Australia.',
    Wattle: 'The golden wattle is a national floral emblem of Australia.',
    Gum: 'This unselected article should never enter the model prompt.',
  }
  const response = (contentType: string, raw: string) =>
    Object.assign(Readable.from([Buffer.from(raw)]), {
      statusCode: 200,
      headers: { 'content-type': contentType },
    }) as unknown as IncomingMessage
  mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8' }])
  mock.method(https, 'request', (_options: RequestOptions, deliver: (r: IncomingMessage) => void) => {
    const pages = Object.keys(articles).map((key) => ({ title: key, key, excerpt: 'Search-index only' }))
    return Object.assign(new EventEmitter(), {
      end: () => deliver(response('application/json', JSON.stringify({ pages }))),
    })
  })
  mock.method(https, 'get', (options: RequestOptions, deliver: (r: IncomingMessage) => void) => {
    const article = options.path!.split('/').at(-1)!
    visits.push(article)
    deliver(response('text/html', '<title>' + article + '</title><p>' + articles[article] + '</p>'))
    return new EventEmitter()
  })
  try {
    const prompt = 'Please research Acacia trees and write a short report.'
    await sendMessage(page, prompt)
    await page.locator('.message-card').filter({ hasText: 'Search the web' }).click()
    const panel = page.getByRole('dialog', { name: 'Search the web' })
    await expect(field(panel, 'Search terms')).toHaveValue('Acacia trees')
    await button(panel, 'Search').click()
    await button(panel, 'Select pages').click()
    for (const title of Object.keys(articles))
      await panel.getByRole('checkbox', { name: 'Select ' + title }).check()
    await button(panel, 'Review pages').click()
    expect(visits).toEqual([])
    await button(panel, 'Read pages').click()
    await expect(field(panel, 'Your request')).toHaveValue(prompt)
    expect(visits).toEqual(Object.keys(articles))
    expect(opendawn.log).toHaveLength(0)
    await panel.getByRole('combobox', { name: 'Output' }).selectOption('chat')
    await panel.getByRole('checkbox', { name: 'Share Acacia' }).check()
    await panel.getByRole('checkbox', { name: 'Share Wattle' }).check()
    await button(panel, 'Send 2 excerpts').click()
    await expect(panel).toHaveCount(0)
    await expect(page.locator('.db-citations summary')).toHaveText('2 sources')
    await page.locator('.db-citations summary').click()
    await expect(page.locator('.db-citations')).toContainText('https://en.wikipedia.org/wiki/Wattle')
    await expect.poll(() => opendawn.log.length).toBe(1)
    const request = JSON.stringify(opendawn.log[0].messages)
    expect(request).toContain(articles.Acacia)
    expect(request).toContain(articles.Wattle)
    expect(request).not.toContain(articles.Gum)
    expect(request).not.toContain('Search-index only')
    const state = await opendawn.api()
    expect(state.messages.find((m) => m.searchReading)?.webSources).toHaveLength(2)
    expect(opendawn.instance.worker.browser.status().mode).toBe('closed')
    expect(state.approvals).toHaveLength(0)
    expect(state.artifacts).toHaveLength(0)
  } finally {
    mock.restoreAll()
  }
})
