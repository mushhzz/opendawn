import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { webkit, chromium } from 'playwright'
import { rolldown } from 'rolldown'
import { mainId as channel } from '../shared/app.ts'
import { prepareWorkflow } from '../server/workflows/index.ts'
import { createWorkflowStorage, deleteWorkflow, listWorkflows, saveWorkflow } from '../server/workflows/store.ts'
import { workspace } from './harness.ts'

// Only the test screen is transformed. The app, build directory and browser
// profile are untouched. All requests are fulfilled in memory below.
async function fixture() {
  const entry = resolve('tests/virtual-workflow-fixture.tsx')
  const bundle = await rolldown({
    input: entry,
    logLevel: 'silent',
    platform: 'browser',
    transform: { jsx: 'react-jsx', define: { 'process.env.NODE_ENV': '"development"' } },
    plugins: [
      {
        name: 'workflow-fixture',
        resolveId(id) {
          if (id === entry) return entry
        },
        load(id) {
          if (id.endsWith('/browser/WebSearch.tsx'))
            return 'export function WebSearch(){throw new Error("Unexpected web source access")}'
          if (id.endsWith('.css')) return { code: '', moduleType: 'js' }
          if (id !== entry) return
          return `
          import {createRoot} from 'react-dom/client'
          import {Provider} from '@radix-ui/react-tooltip'
          import {WorkspaceProvider, useApp} from '../src/workspace.tsx'
          import {WorkflowDialog} from '../src/workflows/WorkflowDialog.tsx'
          import {GoalEditor} from '../src/goals/GoalEditor.tsx'
          window.EventSource = class { addEventListener(){} close(){} }
          function Screen(){
            const {data, open, overlay, channel}=useApp()
            const goal=data.messages.find(m=>m.id===overlay?.id && m.goal)
            return <>
              <button onClick={()=>open({name:'workflows',channel:channel.id})}>Open workflows</button>
              {overlay?.name==='workflows' && <WorkflowDialog {...overlay}/>}
              {overlay?.name==='goal' && goal && <GoalEditor card={goal.goal} message={goal}/>}
            </>
          }
          createRoot(document.getElementById('root')).render(<Provider><WorkspaceProvider><Screen/></WorkspaceProvider></Provider>)
        `
        },
      },
    ],
  })
  try {
    const result = await bundle.generate({ format: 'es', codeSplitting: false })
    const script = result.output.find((item) => item.type === 'chunk' && item.isEntry)
    assert.ok(script?.type === 'chunk')
    return script.code
  } finally {
    await bundle.close()
  }
}

test(
  'teach, generalise, edit, inspect and open a workflow as an unstarted goal in a narrow desktop view',
  { skip: process.getuid?.() === 0, timeout: 60_000 },
  async (t) => {
    const s = workspace(t)
    createWorkflowStorage(s)
    s.addMessage({ channel, role: 'user', text: 'Outline the decisions for Acme.' })
    s.addMessage({ channel, role: 'assistant', text: 'Private output' })
    s.addMessage({ channel, role: 'user', text: 'Draft an email for Acme.' })
    s.addMessage({ channel, role: 'user', text: 'Private input', internal: true })
    s.addMessage({ channel, role: 'user', text: 'Password: fixture' })
    const script = await fixture()
    const css = ['src/styles.css', 'src/workflows/workflows.css', 'src/goals/goals.css']
      .map((file) => readFileSync(file, 'utf8').replace(/@font-face\s*\{[^}]*\}/g, ''))
      .join('\n')
    const engine = existsSync(webkit.executablePath()) ? webkit : chromium
    const browser = await engine.launch({ headless: true, chromiumSandbox: true })
    t.after(() => browser.close())
    const page = await browser.newPage({
      viewport: { width: 360, height: 745 },
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    })
    page.setDefaultTimeout(5000)
    const origin = 'https://opendawn.test'
    const unexpected: string[] = []
    const sent: unknown[] = []
    page.on('pageerror', (error) => unexpected.push(error.message))
    await page.route('**/*', async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const path = url.pathname
      const headers = { 'X-OpenDawn-Workspace': s.workspaceId }
      const json = (data: unknown) => route.fulfill({ json: data, headers })
      if (url.origin !== origin) {
        unexpected.push(req.url())
        return route.abort()
      }
      if (path === '/')
        return route.fulfill({
          contentType: 'text/html',
          body:
            '<!doctype html><meta charset="utf-8"><meta name="opendawn-workspace" content="' +
            s.workspaceId +
            '"><style>' +
            css +
            '</style><div id="root"></div><script type="module" src="/fixture.js"></script>',
        })
      if (path === '/mark.svg')
        return route.fulfill({ contentType: 'image/svg+xml', body: readFileSync('public/mark.svg') })
      if (path === '/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: script })
      if (path === '/api/state')
        return json({
          revision: s.revision,
          settings: { ...s.settings, notifications: false, sounds: false },
          channels: s.all('channels'),
          messages: s.all('messages'),
          tasks: s.all('tasks'),
          notes: [],
          connectors: [],
          artifacts: [],
          approvals: [],
        })
      if (path === '/api/models') return json([])
      if (path.startsWith('/api/workflows')) {
        assert.equal(req.headers()['x-opendawn-workspace'], s.workspaceId)
        if (req.method() === 'GET') return json(listWorkflows(s, url.searchParams.get('channel')!))
        const body = req.postDataJSON()
        sent.push(body)
        const id = path.split('/')[3]
        if (req.method() === 'DELETE') {
          deleteWorkflow(s, id, body)
          return route.fulfill({ status: 204, headers })
        }
        if (path.endsWith('/run')) return json(prepareWorkflow(s, id, body))
        return json(saveWorkflow(s, body, id))
      }
      unexpected.push(req.url())
      return route.abort()
    })
    await page.goto(origin)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const dialog = page.getByRole('dialog')
    async function fits() {
      assert.deepEqual(
        await dialog.evaluate((root) =>
          [
            root,
            ...root.querySelectorAll(
              '.modal-footer,.modal-body,.workflow-fields,.workflow-row,.workflow-controls',
            ),
          ]
            .filter((node) => node.scrollWidth > node.clientWidth + 1)
            .map((node) => node.className),
        ),
        [],
      )
    }
    await button('Open workflows').click()
    await button('Teach a workflow').click()
    const choices = dialog.getByRole('checkbox')
    await choices.first().waitFor()
    assert.equal(await choices.count(), 2)
    assert.doesNotMatch(await dialog.innerText(), /Private|Password|fixture/)
    await fits()
    await choices.nth(0).check()
    await choices.nth(1).check()
    await button('Review 2 steps').click()
    assert.equal(await page.getByLabel('Instructions for step 1').inputValue(), 'Outline the decisions for Acme.')
    assert.equal(sent.length, 0)
    await page.getByLabel('Workflow name').fill('Weekly update')
    await button('Make input').click()
    await page.getByLabel('Replace in all steps').fill('Acme')
    await page.getByLabel('Input name').fill('Client')
    await fits()
    await button('Replace text').click()
    assert.equal(await page.getByLabel('Instructions for step 2').inputValue(), 'Draft an email for {{Client}}.')
    await button('Move step 2 up').click()
    assert.equal(await page.getByLabel('Output for step 1').inputValue(), 'email')
    await button('Move step 1 down').click()
    await button('Save workflow').click()
    await button('Review plan').waitFor()
    assert.equal(sent.length, 1)
    assert.doesNotMatch(JSON.stringify(sent), /Acme|Private|fixture/)
    assert.equal(await button('Review plan').isDisabled(), true)
    const client = page.getByLabel('Client', { exact: true })
    await client.fill('secret: fixture')
    assert.equal(await button('Review plan').isDisabled(), true)
    await client.fill('North garden')
    assert.match(await dialog.innerText(), /Draft an email for North garden/)
    await fits()
    await button('Review plan').click()
    await button('Start goal').waitFor()
    assert.equal(
      await page.getByLabel('Instructions for step 1').inputValue(),
      'Outline the decisions for North garden.',
    )
    assert.equal(sent.length, 2)
    assert.equal(s.all('jobs')[0].state, 'finished')
    assert.deepEqual(s.liveJobs(), [])
    await button('Close dialog').click()
    await button('Open workflows').click()
    await button('Edit Weekly update').waitFor()
    await fits()
    await button('Edit Weekly update').click()
    await page.getByLabel('Workflow name').fill('Monthly update')
    await button('Save workflow').click()
    await client.waitFor()
    assert.equal(await client.inputValue(), '')
    await button('Workflows').click()
    await button('Delete Monthly update').click()
    await button('Delete workflow').click()
    await dialog.getByText('Teach a repeatable task').waitFor()
    assert.equal(listWorkflows(s, channel).length, 0)
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /North garden|Acme|Weekly update/)
    assert.deepEqual(unexpected, [])
  },
)
