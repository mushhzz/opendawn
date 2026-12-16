import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { exportPdf } from '../server/files/pdf-export.ts'

test(
  'Make offers PDFs only for printable kinds, pins the selected revision and reports print errors',
  {
    skip: process.getuid?.() === 0,
    timeout: 45_000,
  },
  async (t) => {
    const { build } = await import('vite')
    const entry = 'virtual:pdf-download-test'
    const result = await build({
      configFile: false,
      publicDir: false,
      logLevel: 'silent',
      build: { write: false, rolldownOptions: { input: entry, output: { codeSplitting: false } } },
      plugins: [
        {
          name: 'pdf-download-test',
          enforce: 'pre',
          resolveId(id) {
            if (id === entry) return entry
          },
          load(id) {
            if (id.endsWith('/src/Navigation.tsx')) return 'export const AccountMenu=()=>null'
            if (id.endsWith('/src/workspace.tsx'))
              return [
                'export const useApp=()=>({notice(message){document.getElementById("status").textContent=message}})',
                'export const request=()=>{},useLocal=()=>{},useSmall=()=>false',
              ].join('\n')
            if (id === entry)
              return [
                "import {createRoot} from 'react-dom/client'",
                "import {createElement as h} from 'react'",
                "import {FileDownloads} from '/src/Make.tsx'",
                "import {Menu} from '/src/ui.tsx'",
                'const kinds=["document","slides","whiteboard","sheet","page"]',
                'createRoot(document.getElementById("root")).render(kinds.map(kind=>h(Menu,{key:kind,trigger:h("button",{},kind)},',
                'h(FileDownloads,{file:{kind,title:"Brief",id:kind,version:3},version:kind==="slides"?1:undefined}))))',
              ].join('\n')
          },
        },
      ],
    })
    assert.ok('output' in result)
    const script = result.output.find((item) => item.type === 'chunk' && item.isEntry)
    assert.ok(script?.type === 'chunk')
    const content = await exportPdf('document', 'Brief', '# Saved revision')
    const browser = await chromium.launch({ headless: true, chromiumSandbox: true })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true, serviceWorkers: 'block', acceptDownloads: true })
    page.setDefaultTimeout(4500)
    const origin = 'https://opendawn-download.invalid'
    const calls: string[] = []
    const downloads: string[] = []
    page.on('download', (d) => downloads.push(d.suggestedFilename()))
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname === '/')
        return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div><p id="status"></p>' })
      calls.push(url.pathname + url.search)
      if (url.pathname.includes('/whiteboard/'))
        return route.fulfill({ status: 400, json: { error: 'Print engine unavailable.' } })
      return route.fulfill({
        contentType: 'application/pdf',
        headers: { 'content-disposition': "attachment; filename*=UTF-8''Brief%20edition.pdf" },
        body: content,
      })
    })
    await page.goto(origin)
    await page.addScriptTag({ type: 'module', content: script.code })
    const menu = async (kind: string) => {
      await page.getByRole('button', { name: kind, exact: true }).click()
      await page.getByRole('menu').waitFor()
    }
    const pdf = page.getByRole('menuitem', { name: /^PDF/i })
    for (const kind of ['sheet', 'page']) {
      await menu(kind)
      assert.equal(await pdf.count(), 0)
      await page.keyboard.press('Escape')
    }
    for (const kind of ['slides', 'document']) {
      await menu(kind)
      const event = page.waitForEvent('download')
      await pdf.click()
      const download = await event
      assert.equal(download.suggestedFilename(), 'Brief edition.pdf')
      assert.deepEqual(await readFile(await download.path()), content)
    }
    await menu('whiteboard')
    await pdf.click()
    await page.getByText('Print engine unavailable.').waitFor()
    assert.deepEqual(calls, [
      '/api/artifacts/slides/download?format=pdf&version=1',
      '/api/artifacts/document/download?format=pdf&version=3',
      '/api/artifacts/whiteboard/download?format=pdf&version=3',
    ])
    assert.equal(downloads.length, 2)
  },
)
