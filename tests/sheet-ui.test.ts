import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'

// Mount only the editor and chart in memory. The synthetic document and all
// browser resources live inside this test, without a workspace or a dev server.
test(
  'sheet edits, formula actions, error feedback, mobile layout and chart safeguards',
  {
    skip: process.getuid?.() === 0,
    timeout: 45_000,
  },
  async (t) => {
    const { build } = await import('vite')
    const entry = 'virtual:sheet-test'
    const sheet =
      'Item,Budget,Actual,Variance\nVenue,100,85,=C2-B2\nTravel,50,75,\nMeals,40,32,\nTotal,=SUM(B2:B4),=SUM(C2:C4),=SUM(D2:D4)'
    const result = await build({
      configFile: false,
      publicDir: false,
      logLevel: 'silent',
      build: {
        write: false,
        assetsInlineLimit: 1_000_000,
        rolldownOptions: { input: entry, output: { codeSplitting: false } },
      },
      plugins: [
        {
          name: 'sheet-test',
          enforce: 'pre',
          resolveId(id) {
            if (id === entry) return entry
          },
          load(id) {
            if (id.endsWith('/src/workspace.tsx'))
              return 'export function useApp(){return {notice(message){throw Error(message)}}}'
            if (id === entry)
              return [
                "import {createRoot} from 'react-dom/client'",
                "import {createElement as h,useState} from 'react'",
                "import {Provider} from '@radix-ui/react-tooltip'",
                "import '/src/styles.css'",
                "import '/src/files.css'",
                "import {Sheet} from '/src/editors/Sheet.tsx'",
                'function Screen(){',
                ' const [body,set]=useState(' + JSON.stringify(sheet) + ')',
                ' const [editing,edit]=useState(true)',
                " return h(Provider,{},h('button',{onClick:()=>edit(!editing)},'Toggle edit'),h(Sheet,{body,onChange:set,editing,title:'Budget',begin:()=>edit(true)}))",
                '}',
                "createRoot(document.getElementById('root')).render(h(Screen))",
              ].join('\n')
          },
        },
      ],
    })
    assert.ok('output' in result)
    const js = result.output.find((item) => item.type === 'chunk' && item.isEntry)
    const css = result.output.find((item) => item.type === 'asset' && item.fileName.endsWith('.css'))
    assert.ok(js?.type === 'chunk' && css?.type === 'asset')
    const browser = await chromium.launch({ headless: true, chromiumSandbox: true })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 900, height: 700 }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(5000)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route('**/*', (route) => route.abort())
    await page.setContent('<div id="root" style="display:flex;flex-direction:column;height:100vh"></div>')
    await page.addStyleTag({ content: String(css.source) })
    await page.addScriptTag({ type: 'module', content: js.code })
    const field = (name: string) => page.getByRole('textbox', { name, exact: true })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const action = (name: string) => page.getByRole('menuitem', { name, exact: true })
    await field('D2').focus()
    assert.equal(await field('Cell value').inputValue(), '=C2-B2')
    assert.equal(await page.locator('.sheet-result').textContent(), '-15')
    await button('Formula actions').click()
    await action('Fill formula down').click()
    assert.equal(await field('D3').inputValue(), '25')
    assert.equal(await field('D4').inputValue(), '-8')
    assert.equal(await field('D5').inputValue(), '2')
    await button('Add row').click()
    await field('B5').fill('20')
    await field('C5').fill('40')
    await field('D5').focus()
    assert.equal(await field('Cell value').inputValue(), '=C5-B5')
    assert.equal(await field('D6').inputValue(), '22')
    await field('D5').fill('=1/0')
    assert.equal(await field('D5').getAttribute('aria-invalid'), 'true')
    assert.match(await page.locator('.sheet-error').innerText(), /#DIV\/0!.*divisor/i)
    await button('Undo').click()
    assert.equal(await field('D6').inputValue(), '22')
    await field('D6').focus()
    await field('D6').fill('')
    assert.equal(await field('Cell value').inputValue(), '')
    await button('Formula actions').click()
    await action('Sum above').click()
    assert.equal(await field('D6').inputValue(), '22')
    await button('Toggle edit').click()
    await button('Column D').click()
    await action('Sort ascending').click()
    const labels = await page.locator('tbody tr td:first-of-type').allTextContents()
    assert.deepEqual(labels, ['Item', 'Venue', 'Meals', '', 'Travel', 'Total'])
    await button('Chart').click()
    await page.locator('canvas').waitFor()
    assert.match(await page.locator('.file-chart').innerText(), /Total rows are excluded/)
    await page.getByLabel('Chart data').selectOption('3')
    await button('Donut').click()
    await page.getByText('This series includes negative values').waitFor()
    assert.equal(await button('Download chart as PNG').isDisabled(), true)
    await button('Bar').click()
    await page.locator('canvas').waitFor()
    await page.setViewportSize({ width: 360, height: 720 })
    await button('Table').click()
    await button('Toggle edit').click()
    await field('D2').focus()
    assert.equal(await page.locator('.sheet-view').evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
    assert.deepEqual(errors, [])
  },
)
