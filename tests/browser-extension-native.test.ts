import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { parseTabFile } from '../shared/browser-transfer.ts'

test(
  'Chrome for Testing grants activeTab to a reviewed selection in an unpacked MV3 popup',
  {
    timeout: 150_000,
    skip:
      process.env.OPENDAWN_TEST_TAB_EXTENSION !== '1'
        ? 'Opt in with OPENDAWN_TEST_TAB_EXTENSION=1 and Playwright full Chromium.'
        : false,
  },
  async (t) => {
    // The popup starts as a Chromium “other” target before it becomes a page.
    // Restrict this Playwright switch to the opt-in test process.
    const attachOther = process.env.PW_CHROMIUM_ATTACH_TO_OTHER
    process.env.PW_CHROMIUM_ATTACH_TO_OTHER = '1'
    t.after(() => {
      if (attachOther === undefined) delete process.env.PW_CHROMIUM_ATTACH_TO_OTHER
      else process.env.PW_CHROMIUM_ATTACH_TO_OTHER = attachOther
    })
    const sandbox = await mkdtemp(join(tmpdir(), 'opendawn-tab-handoff-'))
    const folder = resolve('browser-extension')
    const profile = join(sandbox, 'profile')
    const origin = 'https://studio.example.org/'
    const url = origin + 'internal/private?token=redacted#hidden'
    const unexpected: string[] = []
    try {
      const context = await chromium.launchPersistentContext(profile, {
        channel: 'chromium',
        headless: true,
        chromiumSandbox: true,
        timeout: 70_000,
        viewport: { width: 1070, height: 720 },
        downloadsPath: join(sandbox, 'downloads'),
        ignoreDefaultArgs: ['--disable-extensions'],
        // Chrome's Extensions test commands use Playwright's private debug
        // pipe. There is no listener, live site or persistent personal profile.
        args: [
          '--enable-automation',
          '--enable-unsafe-extension-debugging',
          '--disable-extensions-except=' + folder,
          '--load-extension=' + folder,
          '--host-resolver-rules=MAP * ~NOTFOUND',
        ],
      })
      try {
        await context.route('**/*', (route) => {
          const req = route.request()
          if (req.url().split('#')[0] === url.split('#')[0] && req.isNavigationRequest())
            return route.fulfill({
              contentType: 'text/html',
              body: `<!doctype html><html lang="en"><title>Fictional desktop reference</title><body>
          <p id="passage">The studio opens every weekday.<span hidden>private draft</span></p>
          <input value="private form field"><a href="/hidden?token=redacted">Open hours</a>
        </body></html>`,
            })
          if (req.url().startsWith('chrome-extension:')) return route.continue()
          unexpected.push(req.url())
          return route.abort()
        })
        const tab = context.pages()[0]
        await tab.goto(url)
        await tab.locator('#passage').evaluate((node) => {
          const range = document.createRange()
          range.selectNodeContents(node)
          const selection = window.getSelection()!
          selection.removeAllRanges()
          selection.addRange(range)
        })
        const browser = context.browser()
        assert.ok(browser)
        const cdp = await browser.newBrowserCDPSession()
        const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] })
        assert.equal(targetInfos.length, 1)
        const { targetId } = targetInfos[0]
        const command = await cdp.send('Browser.getBrowserCommandLine')
        assert.ok(!command.arguments.includes('--no-sandbox'))
        assert.ok(command.arguments.includes('--remote-debugging-pipe'))
        assert.ok(!command.arguments.some((flag) => flag.startsWith('--remote-debugging-port')))
        const { extensions } = await cdp.send('Extensions.getExtensions')
        assert.equal(extensions.length, 1)
        const extension = extensions[0]
        assert.equal(extension.enabled, true)
        assert.equal(extension.path, folder)
        const popupUrl = 'chrome-extension://' + extension.id + '/popup.html'
        const opened = context.waitForEvent('page', { timeout: 20_000 }).catch(() => undefined)
        await cdp.send('Extensions.triggerAction', { id: extension.id, targetId })
        const popup = await opened
        assert.ok(popup, 'Chrome did not open the installed extension popup')
        popup.setDefaultTimeout(15_000)
        await popup.waitForURL(popupUrl)
        assert.equal(await popup.locator('#review').isHidden(), true)
        await popup.locator('#include').check()
        await popup.locator('#inspect').click()
        await popup.locator('#review').waitFor()
        assert.equal(await popup.locator('#site').textContent(), origin)
        assert.equal(await popup.locator('#selection').inputValue(), 'The studio opens every weekday.')
        await popup.getByLabel('Open hours').check()
        // Changes to the original tab after review must not alter the export.
        await tab.locator('#passage').evaluate((element) => {
          element.textContent = 'Unreviewed update.'
        })
        const [file] = await Promise.all([popup.waitForEvent('download'), popup.locator('#save').click()])
        assert.deepEqual(parseTabFile(await readFile(await file.path(), 'utf8')), {
          format: 'opendawn-tab-v1',
          title: 'Fictional desktop reference',
          url: origin,
          text: 'The studio opens every weekday.',
          labels: ['Open hours'],
        })
        assert.deepEqual(unexpected, [])
        assert.equal(tab.url(), url)
      } finally {
        await context.close()
      }
    } finally {
      await rm(sandbox, { recursive: true, force: true })
    }
  },
)
