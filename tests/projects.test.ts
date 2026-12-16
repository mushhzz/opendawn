import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { PROJECT_LIMITS } from '../shared/projects.ts'
import { Projects } from '../server/projects/index.ts'
import { entity, Store } from '../server/store.ts'

function setup(t: TestContext) {
  const workspace = mkdtempSync(join(tmpdir(), 'opendawn-projects-'))
  const data = join(workspace, 'data')
  const folder = join(workspace, 'source')
  mkdirSync(folder)
  const store = new Store(data)
  const projects = new Projects(store)
  const session = () =>
    store.put('channels', {
      ...entity(),
      title: 'Code',
      kind: 'session',
      icon: 'code',
      color: 'blue',
      instructions: '',
      pinned: false,
      archived: false,
      lastRead: Date.now(),
    }).id
  const channel = session()
  t.after(() => {
    if (store.db.isOpen) store.close()
    rmSync(workspace, { recursive: true, force: true })
  })
  return { workspace, data, folder, store, projects, session, channel }
}

const create = (path: string, content = 'hello\n') => ({ summary: 'Create a file', files: [{ path, content }] })

test('scratch workspaces persist with sessions and write only selected files after approval', (t) => {
  const { channel, projects, store, data } = setup(t)
  const project = projects.connect(channel)
  assert.equal(project.scratch, true)
  assert.equal(statSync(project.path).mode & 0o077, 0)
  assert.deepEqual(projects.get(channel), project)
  assert.deepEqual(projects.list(), [project])
  assert.deepEqual(projects.files(channel), { files: [], truncated: false })
  const message = store.addMessage({ channel, role: 'assistant', text: 'File proposal' })
  const review = projects.propose(
    channel,
    projects.context(channel),
    {
      summary: 'Two new files',
      files: [
        { path: 'src/app.ts', content: 'export const answer = 42\n' },
        { path: 'README.md', content: '# My app\n' },
      ],
    },
    message.id,
  )
  assert.equal(review.state, 'pending')
  assert.equal(review.message, message.id)
  assert.equal(review.changes[0].operation, 'add')
  assert.match(review.changes[0].patch, /^--- \/dev\/null\n\+\+\+ b\/src\/app.ts/)
  assert.deepEqual(projects.files(channel).files, [])
  assert.ok(!existsSync(join(project.path, 'src')))
  store.close()
  const reopened = new Store(data)
  t.after(() => reopened.close())
  const again = new Projects(reopened)
  assert.deepEqual(again.reviews(channel), [review])
  const result = again.decide(channel, review.id, ['src/app.ts'])
  assert.equal(result.state, 'partial')
  assert.deepEqual(
    result.changes.map((change) => change.accepted),
    [true, false],
  )
  const first = join(project.path, 'src/app.ts')
  assert.equal(readFileSync(first, 'utf8'), 'export const answer = 42\n')
  assert.equal(statSync(first).mode & 0o077, 0)
  assert.ok(!existsSync(join(project.path, 'README.md')))
  assert.deepEqual(again.files(channel).files, [{ path: 'src/app.ts', bytes: 25 }])
  assert.throws(() => again.decide(channel, review.id, ['README.md']), /already resolved/)
  assert.equal(reopened.db.prepare('SELECT plan FROM project_reviews').get()?.plan, null)
})

test('existing files require selection and diffs match exactly what reaches disk', (t) => {
  const { folder, projects, channel } = setup(t)
  writeFileSync(join(folder, 'a.ts'), 'one\ntwo\nthree\n')
  // The fixture must start with the intended mode even under umask 077.
  chmodSync(join(folder, 'a.ts'), 0o740)
  writeFileSync(join(folder, 'b.ts'), 'old\n')
  projects.connect(channel, folder)
  assert.deepEqual(projects.context(channel).files, [])
  assert.throws(() => projects.propose(channel, projects.context(channel), create('a.ts')), /already exists/)
  projects.select(channel, ['a.ts', 'b.ts'])
  const context = projects.context(channel)
  assert.equal(context.files[0].content, 'one\ntwo\nthree\n')
  assert.match(context.files[0].sha256, /^[a-f0-9]{64}$/)
  const changed = 'one\n2\nthree\nfour\n'
  const proposal = projects.propose(channel, context, {
    summary: 'Update both',
    files: [
      { path: 'a.ts', content: changed },
      { path: 'b.ts', content: 'new' },
    ],
  })
  const a = proposal.changes[0]
  assert.equal(a.additions, 2)
  assert.equal(a.deletions, 1)
  assert.match(a.patch, /-two\n\+2\n/)
  assert.equal(readFileSync(join(folder, 'a.ts'), 'utf8'), 'one\ntwo\nthree\n')
  assert.equal(projects.decide(channel, proposal.id, ['b.ts', 'a.ts']).state, 'accepted')
  assert.equal(readFileSync(join(folder, 'a.ts'), 'utf8'), changed)
  assert.equal(statSync(join(folder, 'a.ts')).mode & 0o777, 0o740)
  assert.equal(readFileSync(join(folder, 'b.ts'), 'utf8'), 'new')
  assert.throws(() => projects.propose(channel, projects.context(channel), create('b.ts', 'new')), /identical/)
})

test('only specific absolute project directories are eligible', (t) => {
  const { workspace, folder, projects, channel, store, data } = setup(t)
  symlinkSync(folder, join(workspace, 'alias'), 'dir')
  mkdirSync(join(workspace, '.ssh'))
  for (const root of [
    '.',
    folder + '/../source',
    '/',
    homedir(),
    tmpdir(),
    data,
    join(workspace, '.ssh'),
    join(workspace, 'alias'),
  ]) {
    assert.throws(() => projects.connect(channel, root))
  }
  assert.throws(() => projects.connect(store.all('channels')[0].id, folder), /coding session/)
  projects.connect(channel, folder)
  assert.throws(() => projects.connect(channel, folder), /Disconnect/)
})

test('private files, control characters, invalid UTF-8 and generated outputs never enter context', (t) => {
  const { workspace, folder, projects, channel } = setup(t)
  const excluded: Record<string, string | Buffer> = {
    '.env': 'private',
    '.git/config.json': 'private',
    'node_modules/app/index.js': 'source',
    'dist/index.js': 'generated',
    'src/credentials.json': '{}',
    'secrets/keys.json': '{}',
    'oauth.json': '{}',
    'package-lock.json': '{}',
    'source.ts': 'const apiKey = "synthetic-value"',
    'config.yaml': 'password: synthetic-value',
    'access.txt': '-----BEGIN PRIVATE KEY-----',
    'post.txt': 'postgresql://user:fake@example.invalid/test',
    'secret-like.txt': 'example',
    'output.txt': 'sk-' + 'X'.repeat(20),
    'output.json': '{"access_token":"synthetic-value"}',
    'hidden.txt': 'invisible\u202econtent',
    'nul.txt': 'before\0after',
    'other.wasm': 'unsupported',
    'invalid.txt': Buffer.from([0xc3, 0x28]),
  }
  for (const [name, content] of Object.entries(excluded)) {
    const path = join(folder, name)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, content)
  }
  const outside = join(workspace, 'other.txt')
  writeFileSync(outside, 'confidential')
  symlinkSync(outside, join(folder, 'link.txt'))
  linkSync(outside, join(folder, 'another.txt'))
  symlinkSync(workspace, join(folder, 'external'), 'dir')
  writeFileSync(join(folder, 'normal.ts'), 'const apiKey = process.env.KEY\n')
  projects.connect(channel, folder)
  assert.deepEqual(
    projects.files(channel).files.map((value) => value.path),
    ['normal.ts'],
  )
  for (const path of [...Object.keys(excluded), 'link.txt', 'another.txt', 'external/other.txt']) {
    assert.throws(() => projects.select(channel, [path]), path)
  }
  assert.deepEqual(projects.get(channel)?.selected, [])
})

test('the data directory remains private even inside an explicitly connected parent', (t) => {
  const { workspace, data, projects, channel } = setup(t)
  writeFileSync(join(data, 'private.txt'), 'app data')
  projects.connect(channel, workspace)
  assert.deepEqual(projects.files(channel).files, [])
  assert.throws(() => projects.select(channel, ['data/private.txt']))
  assert.throws(() => projects.propose(channel, projects.context(channel), create('data/public.txt')))
})

test('new files reject traversal, links, ambiguous duplicates, invalid text and secret content', (t) => {
  const { channel, projects, folder, workspace } = setup(t)
  symlinkSync(workspace, join(folder, 'alias'), 'dir')
  projects.connect(channel, folder)
  const context = projects.context(channel)
  for (const path of [
    '/tmp/file.ts',
    '../outside.ts',
    'src/../../outside.ts',
    './file.ts',
    'file.ts/',
    'a\\b.ts',
    'file\n.ts',
    'file\0.ts',
    'src//file.ts',
    '%2e%2e/file.ts',
    'alias/file.ts',
    'sub/.git/hooks/file.ts',
    'src/secret.json',
    'dist/app.ts',
    'test.exe',
  ])
    assert.throws(() => projects.propose(channel, context, create(path)), path)
  for (const [first, second] of [
    ['file.ts', 'file.ts'],
    ['app.ts', 'APP.ts'],
    ['file.ts', 'file.ts/nested.js'],
  ]) {
    assert.throws(
      () =>
        projects.propose(channel, context, {
          summary: 'invalid',
          files: [
            { path: first, content: 'one' },
            { path: second, content: 'two' },
          ],
        }),
      /distinct path/,
    )
  }
  for (const content of ['\ud800', '\0', 'Bearer ' + 'x'.repeat(32), 'password = "private"']) {
    assert.throws(() => projects.propose(channel, context, create('new.ts', content)))
  }
  assert.deepEqual(projects.reviews(), [])
  assert.ok(!existsSync(join(workspace, 'outside.ts')))
})

test('selection and proposals enforce the same aggregate size and count limits', (t) => {
  const { channel, projects, folder } = setup(t)
  const large = 'x'.repeat(PROJECT_LIMITS.bytes)
  const many = Array.from({ length: PROJECT_LIMITS.files + 1 }, (_, i) => ({ path: i + '.ts', content: 'x' }))
  for (const file of many) writeFileSync(join(folder, file.path), file.content)
  writeFileSync(join(folder, 'full.txt'), large)
  writeFileSync(join(folder, 'over.txt'), large + 'x')
  projects.connect(channel, folder)
  assert.equal(projects.files(channel).truncated, true)
  assert.throws(() => projects.select(channel, ['full.txt', '0.ts']), /48 KiB/)
  assert.throws(
    () =>
      projects.select(
        channel,
        many.map((file) => file.path),
      ),
    /8 source files/,
  )
  const context = projects.context(channel)
  assert.throws(() => projects.propose(channel, context, create('large.txt', large + 'x')), /48 KiB/)
  assert.throws(() => projects.propose(channel, context, { summary: 'large', files: many }), /8 source files/)
})

test('changes to source or selection during generation invalidate the proposal', (t) => {
  const { channel, projects, folder } = setup(t)
  const file = join(folder, 'source.ts')
  writeFileSync(file, 'original')
  projects.connect(channel, folder)
  projects.select(channel, ['source.ts'])
  const context = projects.context(channel)
  writeFileSync(file, 'edited elsewhere')
  assert.throws(() => projects.propose(channel, context, create('source.ts')), /changed/)
  projects.select(channel, [])
  assert.throws(() => projects.propose(channel, context, create('source.ts')), /selection changed/)
  assert.equal(readFileSync(file, 'utf8'), 'edited elsewhere')
})

test('one stale path prevents all approved writes and the proposal remains rejectable', (t) => {
  const { channel, projects, folder } = setup(t)
  const a = join(folder, 'a.ts')
  const b = join(folder, 'b.ts')
  writeFileSync(a, 'a')
  writeFileSync(b, 'b')
  projects.connect(channel, folder)
  projects.select(channel, ['a.ts', 'b.ts'])
  const review = projects.propose(channel, projects.context(channel), {
    summary: 'Batch',
    files: ['a.ts', 'nested/new.ts', 'b.ts'].map((path) => ({ path, content: 'new' })),
  })
  writeFileSync(b, 'newer')
  assert.throws(() => projects.decide(channel, review.id, ['a.ts', 'nested/new.ts', 'b.ts']), /changed/)
  assert.equal(readFileSync(a, 'utf8'), 'a')
  assert.equal(readFileSync(b, 'utf8'), 'newer')
  assert.ok(!existsSync(join(folder, 'nested')))
  assert.equal(projects.reviews(channel)[0].state, 'pending')
  assert.equal(projects.decide(channel, review.id, []).state, 'rejected')
})

test('files created by another program after proposal cannot be overwritten', (t) => {
  const { channel, projects, folder } = setup(t)
  projects.connect(channel, folder)
  const proposal = projects.propose(channel, projects.context(channel), create('result.ts'))
  writeFileSync(join(folder, 'result.ts'), 'other')
  assert.throws(() => projects.decide(channel, proposal.id, ['result.ts']), /already exists/)
  assert.equal(readFileSync(join(folder, 'result.ts'), 'utf8'), 'other')
})

test('symbolic links and hard links created between proposal and approval are refused', (t) => {
  const { channel, projects, folder, workspace } = setup(t)
  const file = join(folder, 'a.ts')
  const outside = join(workspace, 'other.ts')
  writeFileSync(outside, 'outside')
  writeFileSync(file, 'original')
  projects.connect(channel, folder)
  projects.select(channel, ['a.ts'])
  const context = projects.context(channel)
  const proposal = projects.propose(channel, context, create('a.ts'))
  const another = projects.propose(channel, context, create('new/sub.ts'))
  const hard = join(workspace, 'link.ts')
  linkSync(file, hard)
  assert.throws(() => projects.decide(channel, proposal.id, ['a.ts']))
  assert.equal(readFileSync(hard, 'utf8'), 'original')
  unlinkSync(file)
  symlinkSync(outside, file)
  assert.throws(() => projects.decide(channel, proposal.id, ['a.ts']))
  symlinkSync(workspace, join(folder, 'new'), 'dir')
  assert.throws(() => projects.decide(channel, another.id, ['new/sub.ts']))
  assert.equal(readFileSync(outside, 'utf8'), 'outside')
  assert.ok(!existsSync(join(workspace, 'sub.ts')))
})

test('a replaced project directory cannot inherit an existing approval', (t) => {
  const { channel, projects, folder } = setup(t)
  projects.connect(channel, folder)
  const proposal = projects.propose(channel, projects.context(channel), create('new.ts'))
  renameSync(folder, folder + '.bak')
  mkdirSync(folder)
  assert.throws(() => projects.files(channel), /folder moved/)
  assert.throws(() => projects.decide(channel, proposal.id, ['new.ts']), /folder moved/)
  assert.ok(!existsSync(join(folder, 'new.ts')))
  assert.equal(projects.decide(channel, proposal.id, []).state, 'rejected')
})

test('a failed review write rolls back edited bytes, new files and new directories', (t) => {
  const { channel, projects, folder, store } = setup(t)
  writeFileSync(join(folder, 'app.ts'), 'original')
  projects.connect(channel, folder)
  projects.select(channel, ['app.ts'])
  const proposal = projects.propose(channel, projects.context(channel), {
    summary: 'Two files',
    files: [
      { path: 'app.ts', content: 'changed' },
      { path: 'lib/util.ts', content: 'new' },
    ],
  })
  store.db.exec(
    "CREATE TRIGGER fail_test BEFORE UPDATE ON project_reviews BEGIN SELECT RAISE(ABORT,'test failure'); END;",
  )
  assert.throws(() => projects.decide(channel, proposal.id, ['app.ts', 'lib/util.ts']))
  assert.equal(readFileSync(join(folder, 'app.ts'), 'utf8'), 'original')
  assert.ok(!existsSync(join(folder, 'lib')))
  assert.equal(projects.reviews(channel)[0].state, 'pending')
})

test('cross-session, unproposed, stale, and duplicate approval paths are rejected', (t) => {
  const { channel, projects, session, folder } = setup(t)
  writeFileSync(join(folder, 'app.ts'), 'old')
  const other = session()
  projects.connect(channel, folder)
  projects.connect(other)
  projects.select(channel, ['app.ts'])
  const review = projects.propose(channel, projects.context(channel), create('app.ts'))
  assert.throws(() => projects.decide(other, review.id, ['app.ts']), /unavailable/)
  assert.throws(() => projects.decide(channel, review.id, ['not-included.ts']), /included/)
  assert.throws(() => projects.decide(channel, review.id, ['app.ts', 'app.ts']), /distinct path/)
  projects.select(channel, [])
  assert.throws(() => projects.decide(channel, review.id, ['app.ts']), /removed from this session/)
  assert.equal(readFileSync(join(folder, 'app.ts'), 'utf8'), 'old')
})

test('message deletion, disconnect, channel deletion and reset clear associated database rows while files remain', (t) => {
  const { channel, projects, session, store } = setup(t)
  const project = projects.connect(channel)
  writeFileSync(join(project.path, 'keep.ts'), 'saved')
  const message = store.addMessage({ channel, role: 'assistant', text: 'review' })
  projects.propose(channel, projects.context(channel), create('new.ts'), message.id)
  store.remove('messages', message.id)
  assert.deepEqual(projects.reviews(), [])
  projects.propose(channel, projects.context(channel), create('new.ts'))
  projects.disconnect(channel)
  assert.deepEqual(projects.list(), [])
  assert.deepEqual(projects.reviews(), [])
  const other = session()
  projects.connect(other)
  projects.propose(other, projects.context(other), create('new.ts'))
  store.remove('channels', other)
  assert.deepEqual(projects.list(), [])
  assert.deepEqual(projects.reviews(), [])
  projects.connect(channel)
  projects.propose(channel, projects.context(channel), create('new.ts'))
  store.reset()
  assert.deepEqual(projects.list(), [])
  assert.deepEqual(projects.reviews(), [])
  assert.equal(readFileSync(join(project.path, 'keep.ts'), 'utf8'), 'saved')
})
