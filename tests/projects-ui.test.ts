import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { application, listen } from '../server/app.ts'
import type { Channel } from '../shared/app.ts'
import type { ProjectInfo } from '../shared/projects.ts'

/** Render the panel in its production workspace context, without a dev server
 * or touching another developer's client bundle. */
async function bundle() {
  const { build } = await import('vite')
  const entry = 'virtual:projects-test'
  const result = await build({
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    build: { write: false, assetsInlineLimit: 1_000_000, rolldownOptions: { input: entry } },
    plugins: [
      {
        name: 'projects-test-screen',
        resolveId(id) {
          if (id === entry) return entry
        },
        load(id) {
          if (id !== entry) return
          return `
          import {createRoot} from 'react-dom/client'
          import {createElement as h, StrictMode} from 'react'
          import {Provider} from '@radix-ui/react-tooltip'
          import {WorkspaceProvider,useApp} from '/src/workspace.tsx'
          import '/src/styles.css'
          import '/src/layout.css'
          import {ProjectPanel} from '/src/projects/index.tsx'
          function Screen(){
            const {channel,route,small,go,overlay,open,data}=useApp()
            const review=data.messages.filter(m=>m.channel===channel.id&&m.projectReview).at(-1)
            return h('main',{className:'stage'},
              (!small||route.view==='chat')&&h('div',{className:'stage-content'},
                h('button',{onClick:()=>go({view:'project'})},'Open project'),
                review&&h('button',{onClick:()=>go({view:'project',id:review.projectReview})},'Open latest review')
              ),
              route.view==='project'&&h('aside',{className:'panel-wrap'},h(ProjectPanel,{key:channel.id})),
              overlay?.name==='confirm'&&h('button',{onClick:()=>{open(null);overlay.action()}},'Confirm rejection')
            )
          }
          createRoot(document.getElementById('root')).render(h(StrictMode,{},h(Provider,{},h(WorkspaceProvider,{},h(Screen)))))
        `
        },
      },
    ],
  })
  assert.ok('output' in result)
  const js = result.output.find((f) => f.type === 'chunk' && f.isEntry)
  const css = result.output.find((f) => f.type === 'asset' && f.fileName.endsWith('.css'))
  assert.ok(js?.type === 'chunk' && css?.type === 'asset')
  return { js: js.code, css: css.source }
}

test(
  'project panel uses explicit context, shows real diffs, applies selected files and rejects the rest',
  {
    skip: process.getuid?.() === 0,
    timeout: 45_000,
  },
  async (t) => {
    const frame = await bundle()
    const dir = mkdtempSync(join(tmpdir(), 'opendawn-project-panel-'))
    const folder = join(dir, 'garden-planner')
    mkdirSync(join(folder, 'src', 'components'), { recursive: true })
    const initial = 'export const hello = "original"\n'
    const changed = 'export const hello = "updated"\n'
    const source = 'src/greeting.ts'
    const destination = join(folder, source)
    writeFileSync(destination, initial)
    writeFileSync(join(folder, '.env'), 'hidden fixture')
    writeFileSync(join(folder, 'README.md'), '# Garden Planner\n')
    writeFileSync(join(folder, 'src', 'components', 'PlantList.tsx'), 'export function PlantList(){return null}\n')
    writeFileSync(join(folder, 'src', 'app.css'), 'html { margin: 0 }\n')
    const local = await application({
      dir: join(dir, 'workspace'),
      worker: false,
      stream: async function* (request) {
        assert.match(request.messages.at(-1)?.content || '', /original|updated/)
        assert.doesNotMatch(JSON.stringify(request.messages), /hidden fixture|Garden Planner|PlantList|html \{/)
        yield JSON.stringify({
          summary: 'Update the greeting and add a short setup guide',
          files: [
            { path: source, content: changed },
            {
              path: 'docs/start.md',
              content:
                '# Get started\n\nOpen the project folder and select the files to include in your session.\n<em>Plain text only.</em>\n',
            },
          ],
        })
      },
    })
    t.after(async () => {
      try {
        await local.close()
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
    const origin = await listen(local.server)
    async function api<T>(path: string, body?: unknown): Promise<T> {
      const response = await fetch(origin + '/api/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { Origin: origin, 'X-OpenDawn': '1', 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
      const value = await response.text()
      assert.ok(response.ok, value)
      return JSON.parse(value)
    }
    const channel = await api<Channel>('channels', { kind: 'session', title: 'Planting calendar', path: folder })
    const scratch = await api<Channel>('channels', { kind: 'session', title: 'New prototype' })
    const project = 'projects/' + channel.id
    const browser = await chromium.launch({ headless: true, chromiumSandbox: true })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1200, height: 780 }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(5000)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) {
        errors.push('Unexpected request')
        return route.abort()
      }
      if (url.pathname.startsWith('/session/'))
        return route.fulfill({
          contentType: 'text/html',
          body:
            '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' +
            frame.css +
            '</style><div id="root"></div><script type="module" src="/project-ui.js"></script>',
        })
      if (url.pathname === '/project-ui.js')
        return route.fulfill({ contentType: 'text/javascript', body: frame.js })
      return route.continue()
    })
    const panel = page.getByRole('region', { name: 'Coding project' })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const checkbox = (name: string) => page.getByRole('checkbox', { name, exact: true })
    const screenshot = async (name: string) => {
      const { width, content } = await panel.evaluate((el) => ({ width: el.clientWidth, content: el.scrollWidth }))
      assert.ok(content <= width + 1, JSON.stringify({ width, content }))
      assert.ok(width > 290)
      if (process.env.OPENDAWN_PROJECT_SCREENSHOTS)
        await panel.screenshot({ path: join(process.env.OPENDAWN_PROJECT_SCREENSHOTS, name + '.png') })
    }
    await page.goto(origin + '/session/' + channel.id)
    const search = page.getByRole('textbox', { name: 'Search files' })
    await search.fill('greet')
    assert.equal(await page.getByRole('checkbox').count(), 1)
    await checkbox('Include ' + source).check()
    await button('Clear file selection').waitFor()
    assert.deepEqual((await api<{ project: ProjectInfo }>(project)).project.selected, [source])
    await button('Clear search').click()
    assert.equal(await page.getByRole('checkbox').count(), 4)
    await button('Show selected files only').click()
    assert.equal(await page.getByRole('checkbox').count(), 1)
    await button('Show selected files only').click()
    await screenshot('files')
    await api('messages', { channel: channel.id, text: 'Edit the greeting and add a guide' })
    await button('Changes (1)').waitFor()
    await button('Open latest review').click()
    await checkbox('Apply ' + source).waitFor()
    assert.equal(await panel.locator('em').count(), 0)
    assert.match(await panel.innerText(), /Plain text only/)
    assert.match(await panel.innerText(), /original/)
    assert.match(await panel.innerText(), /updated/)
    assert.equal(readFileSync(destination, 'utf8'), initial)
    await screenshot('review')
    await button('Show diff for ' + source).click()
    assert.equal(await panel.getByRole('region', { name: 'Diff for ' + source }).count(), 0)
    await button('Show diff for ' + source).click()
    await checkbox('Apply docs/start.md').uncheck()
    await page.setViewportSize({ width: 335, height: 710 })
    await button('Back to session chat').waitFor()
    // The mobile controls can mount before Chromium lays out the full-width panel.
    // Check that it reaches the viewport width before measuring its content.
    await page.waitForFunction(() => document.querySelector('.project-panel')?.clientWidth === innerWidth)
    await screenshot('mobile-review')
    await button('Apply 1 file').click()
    await panel.getByText(/1 file written/).waitFor()
    assert.equal(readFileSync(destination, 'utf8'), changed)
    assert.equal(existsSync(join(folder, 'docs', 'start.md')), false)
    await button('Back to session chat').click()
    await button('Open project').click()
    await checkbox('Include ' + source).waitFor()
    assert.equal(await checkbox('Include ' + source).isChecked(), true)
    await screenshot('mobile-files')
    await api('messages', { channel: channel.id, text: 'Add a setup guide' })
    await button('Changes (1)').click()
    await page.getByRole('button', { name: /Update the greeting.*For review/ }).click()
    await button('Reject all').click()
    await button('Confirm rejection').click()
    await panel.getByText('No files were changed.').waitFor()
    assert.equal(existsSync(join(folder, 'docs', 'start.md')), false)
    await button('Switch session, current session Planting calendar').click()
    await page.getByRole('menuitem', { name: 'New prototype' }).click()
    await panel.getByText('Your project is empty').waitFor()
    assert.ok(page.url().endsWith('/session/' + scratch.id))
    await page.emulateMedia({ colorScheme: 'dark' })
    await screenshot('mobile-empty')
    await button('Back to chat').click()
    await button('Open project').waitFor()
    assert.deepEqual(errors, [])
  },
)
