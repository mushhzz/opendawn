import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import express from 'express'
import { chromium, webkit } from 'playwright'
import { Utterance } from '../src/voice/audio.ts'
import { inactiveMessage, timeLimitMessage } from '../src/voice/call.ts'
import { forSpeech } from '../src/voice/speech.ts'
import { voiceFile } from '../src/voice/wav.ts'
import { validateRecording } from '../server/voice-messages.ts'

test('voice messages preserve PCM and match the local storage format and waveform', async () => {
  for (const size of [0, 2, 101, 180 * 32_000 + 2])
    assert.throws(() => voiceFile(new ArrayBuffer(size)), /three minutes/)
  for (const length of [9, 9000]) {
    const pcm = new ArrayBuffer(640 * length)
    const samples = new DataView(pcm)
    for (let i = 0; i < pcm.byteLength; i += 6) samples.setInt16(i, (i % 65536) - 32768, true)
    const take = voiceFile(pcm)
    assert.equal(take.file.name, 'voice-message.wav')
    assert.equal(take.file.type, 'audio/wav')
    assert.equal(take.durationMs, length * 20)
    const bytes = Buffer.from(await take.file.arrayBuffer())
    const { info } = validateRecording(bytes)
    assert.equal(info.durationMs, take.durationMs)
    assert.deepEqual(
      info.peaks,
      take.peaks.map((peak) => Math.round(peak * 100)),
    )
    assert.deepEqual(bytes.subarray(44), Buffer.from(pcm))
  }
})

test('voice worklet downsamples mono 16, 44.1 and 48 kHz without drift or sample overflow', async () => {
  const script = await readFile(new URL('../public/opendawn-recorder.js', import.meta.url), 'utf8')
  for (const sampleRate of [16_000, 44_100, 48_000]) {
    const output: number[] = []
    let processor!: { process(inputs: Float32Array[][]): boolean }
    class AudioWorkletProcessor {
      port = {
        postMessage(samples: Int16Array) {
          output.push(...samples)
        },
      }
    }
    runInNewContext(script, {
      AudioWorkletProcessor,
      sampleRate,
      registerProcessor(name: string, Class: new () => typeof processor) {
        assert.equal(name, 'opendawn-recorder')
        processor = new Class()
      },
    })
    const pcm = new Float32Array(sampleRate).fill(0.5)
    pcm.fill(-1.25, sampleRate / 2, (sampleRate * 3) / 4)
    pcm.fill(1.25, (sampleRate * 3) / 4)
    for (let i = 0; i < pcm.length; i += 128) processor.process([[pcm.slice(i, i + 128)]])
    assert.equal(output.length, 16_000)
    assert.equal(output[7999], 16384)
    assert.equal(output[8000], -32768)
    assert.equal(output[12000], 32767)
  }
})

test('voice detection trims leading silence, skips clicks and stops only after a sustained pause', () => {
  const quiet = new Int16Array(320)
  const loud = new Int16Array(320).fill(12345)
  const turn = new Utterance(true)
  for (let i = 0; i < 200; i++) turn.append(quiet)
  for (let i = 0; i < 3; i++) turn.append(loud)
  for (let i = 0; i < 100; i++) assert.equal(turn.append(quiet).complete, false)
  assert.equal(turn.pcm(), undefined)
  for (let i = 0; i < 20; i++) turn.append(loud)
  for (let i = 0; i < 31; i++) assert.equal(turn.append(quiet).complete, false)
  assert.equal(turn.append(loud).meter.voiced, true)
  for (let i = 0; i < 61; i++) assert.equal(turn.append(quiet).complete, false)
  assert.equal(turn.append(quiet).complete, true)
  const pcm = turn.pcm()
  assert.ok(pcm && pcm.byteLength < 3 * 32000)
  assert.equal(new DataView(pcm).getInt16(20 * 640, true), 12345)
  const manual = new Utterance(false)
  for (let i = 0; i < 8999; i++) assert.equal(manual.append(i < 10 ? loud : quiet).complete, false)
  assert.equal(manual.append(quiet).complete, true)
  assert.equal(manual.pcm()?.byteLength, 180 * 32000)
})

test('spoken text skips code and link targets, splitting long replies for local speech engines', () => {
  const chunks = forSpeech(
    '**See** [this page](https://example.com)\n```sh\ncat foo\n```\n' + 'Hello. '.repeat(1000),
  )
  assert.doesNotMatch(chunks.join(''), /https|cat foo|\*/)
  assert.match(chunks.join(''), /See this page/)
  assert.match(chunks.join(''), /rest is in chat/)
  assert.ok(chunks.every((part) => part.length <= 162))
})

async function ui() {
  const { build } = await import('vite')
  const entry = 'virtual:voice-test'
  const result = await build({
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    build: { write: false, assetsInlineLimit: 1_000_000, rolldownOptions: { input: entry } },
    plugins: [
      {
        name: 'voice-client-fixture',
        resolveId(id) {
          if (id === entry) return entry
        },
        load(id) {
          if (id !== entry) return
          return `
          import {createRoot} from 'react-dom/client'
          import {createElement as h, StrictMode, useState} from 'react'
          import {Provider} from '@radix-ui/react-tooltip'
          import {WorkspaceProvider,useApp} from '/src/workspace.tsx'
          import '/src/styles.css'
          import {VoiceChat,VoiceMessage,Dictate} from '/src/voice/index.tsx'
          const demo=window.messageDemo={sent:[],rejected:false,revoked:[]}
          const revoke=URL.revokeObjectURL.bind(URL)
          URL.revokeObjectURL=url=>{demo.revoked.push(url);revoke(url)}
          async function sendClip(file,text,durationMs){
            demo.sent.push({name:file.name,type:file.type,text,durationMs,bytes:await file.arrayBuffer()})
            return !demo.rejected
          }
          function Screen(){
            const {overlay,open,data}=useApp()
            demo.unmount=()=>open(null)
            const [draft,setDraft]=useState('')
            return h('main',{}, h('output',{},draft),h(Dictate,{onText:setDraft}),
              h('button',{onClick:()=>open({name:'voice'})},'Voice'),
              h('button',{onClick:()=>open({name:'recording',channel:'everything'})},'Open recorder'),
              overlay?.name==='recording' ? h(VoiceMessage,{onClose:()=>open(null),onSend:sendClip,
                providerLabel:data.voiceReady?'Fixture provider':undefined}) : overlay && h(VoiceChat))
          }
          createRoot(document.getElementById('root')).render(
            h(StrictMode,{},h(Provider,{},h(WorkspaceProvider,{},h(Screen))))
          )
        `
        },
      },
    ],
  })
  if (!('output' in result)) throw new Error('Failed to bundle voice test.')
  const js = result.output.find((file) => file.type === 'chunk' && file.isEntry)
  const css = result.output.find((file) => file.type === 'asset' && file.fileName.endsWith('.css'))
  assert.ok(js?.type === 'chunk' && css?.type === 'asset')
  return { js: js.code, css: css.source }
}

// Supply a software audio device. Chromium's actual audio graph and AudioWorklet
// still run, and no real microphone permission, external speech service or LLM is used.
function fakeAudio() {
  let delayed: (() => void) | undefined
  const devices: MediaStreamTrack[] = []
  let gain: GainNode
  const log: string[] = []
  const synth = new EventTarget()
  const remote = { voiceURI: 'cloud', name: 'Online', lang: 'en-US', localService: false, default: true }
  const local = { voiceURI: 'offline', name: 'Local', lang: 'en-US', localService: true, default: false }
  let voices = [remote, local]
  Object.assign(synth, {
    getVoices: () => voices,
    speak: (utterance: SpeechSynthesisUtterance) =>
      log.push(utterance.voice?.voiceURI + ' ' + utterance.text.trim()),
    cancel: () => log.push('stopped'),
  })
  Object.defineProperty(window, 'speechSynthesis', { value: synth })
  Object.defineProperty(window, 'SpeechSynthesisUtterance', {
    value: class {
      text: string
      constructor(text: string) {
        this.text = text
      }
    },
  })
  const fixture = {
    denied: false,
    wait: false,
    log,
    release: () => delayed?.(),
    live: () => devices.filter((track) => track.readyState === 'live').length,
    count: () => devices.length,
    sound: (loud: boolean) => {
      gain.gain.value = loud ? 0.3 : 0
    },
    remoteOnly: () => {
      voices = [remote]
      synth.dispatchEvent(new Event('voiceschanged'))
    },
  }
  Object.assign(window, { fixture })
  navigator.mediaDevices.getUserMedia = async () => {
    if (fixture.denied) throw new DOMException('Denied', 'NotAllowedError')
    const context = new AudioContext()
    await context.resume()
    const source = context.createOscillator()
    gain = context.createGain()
    gain.gain.value = 0
    const destination = context.createMediaStreamDestination()
    source.connect(gain).connect(destination)
    source.start()
    const [track] = destination.stream.getTracks()
    devices.push(track)
    const stop = track.stop.bind(track)
    track.stop = () => {
      stop()
      void context.close()
    }
    if (fixture.wait)
      await new Promise<void>((resolve) => {
        delayed = resolve
      })
    return destination.stream
  }
  return fixture
}

declare global {
  interface Window {
    fixture: ReturnType<typeof fakeAudio>
  }
}

test(
  'voice UI cancels delayed permissions, dictates privately, sends a hands-free turn and interrupts only its local reply',
  { skip: process.getuid?.() === 0, timeout: 40_000 },
  async (t) => {
    const frame = await ui()
    const app = express()
    const uploads: Buffer[] = []
    let release!: () => void
    let markSubmitted!: () => void
    const slow = new Promise<void>((resolve) => {
      release = resolve
    })
    const submitted = new Promise<void>((resolve) => {
      markSubmitted = resolve
    })
    const sent: unknown[] = []
    const messages: unknown[] = []
    const state = {
      revision: 1,
      settings: { voice: 'cloud', model: { provider: 'ollama', model: 'Fixture' }, theme: 'light' },
      messages,
      channels: [{ kind: 'main', id: 'everything', title: 'Everything' }],
      voiceReady: true,
    }
    app.use(express.static('public'))
    app.get('/', (_req, res) =>
      res.type('html').send(`<!DOCTYPE html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>${frame.css}</style><div id="root"></div><script type="module" src="/voice.js"></script>`),
    )
    app.get('/voice.js', (_req, res) => res.type('js').send(frame.js))
    app.get('/api/state', (_req, res) => res.json(state))
    app.get('/api/events', (_req, res) => {
      res.set('Content-Type', 'text/event-stream')
      res.flushHeaders()
    })
    app.post(
      '/api/transcribe',
      express.raw({ type: 'application/octet-stream', limit: 180 * 32000 }),
      async (req, res) => {
        if (req.get('x-opendawn') !== '1' || !Buffer.isBuffer(req.body)) return res.sendStatus(400)
        uploads.push(req.body)
        if (uploads.length === 4) {
          markSubmitted()
          await slow
        }
        res.json({ text: 'Synthetic input.' })
      },
    )
    app.post('/api/messages', express.json(), (req, res) => {
      sent.push(req.body)
      const message = {
        id: 'answer' + sent.length,
        channel: 'everything',
        status: 'done',
        role: 'assistant',
        text: 'Correct response.',
      }
      messages.push(message, { ...message, id: 'other' + sent.length, text: 'Unrelated scheduled notification.' })
      state.revision++
      res.json({ ...message, status: 'queued', text: '' })
    })
    const server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => {
      server.closeAllConnections()
      server.close()
    })
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const origin = 'http://127.0.0.1:' + address.port
    const browser = await chromium.launch({ headless: true, chromiumSandbox: true })
    t.after(() => browser.close())
    const tab = await browser.newPage({ viewport: { width: 390, height: 844 } })
    tab.setDefaultTimeout(6000)
    const errors: string[] = []
    tab.on('pageerror', (err) => errors.push(err.message))
    await tab.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    )
    await tab.addInitScript(fakeAudio)
    await tab.goto(origin)
    const button = (name: string) => tab.getByRole('button', { name, exact: true })
    const off = () => tab.waitForFunction(() => window.fixture.live() === 0)
    await tab.evaluate(() => {
      window.fixture.wait = true
    })
    await button('Start dictation').click()
    await tab.waitForFunction(() => window.fixture.count() === 1)
    await button('Cancel dictation').click()
    await tab.evaluate(() => {
      window.fixture.release()
      window.fixture.wait = false
    })
    await off()
    await tab.evaluate(() => {
      window.fixture.denied = true
    })
    await button('Start dictation').click()
    await tab.getByText(/Allow microphone access/).waitFor()
    await tab.evaluate(() => {
      window.fixture.denied = false
    })
    await button('Start dictation').click()
    await button('Finish dictation').waitFor()
    await tab.evaluate(() => window.fixture.sound(true))
    await tab.waitForFunction(
      () =>
        Array.from(document.querySelectorAll<HTMLElement>('.dv-wave i')).filter((bar) => bar.offsetHeight > 5)
          .length >= 4,
    )
    await button('Finish dictation').click()
    await tab.locator('output').getByText('Synthetic input.').waitFor()
    assert.equal(sent.length, 0)
    assert.equal(uploads.length, 1)
    assert.equal(uploads[0].length % 640, 0)
    await off()
    await button('Voice').click()
    await button('Start voice chat').waitFor()
    assert.equal(await tab.locator('option').count(), 1)
    assert.equal(await tab.getByLabel('Local voice').inputValue(), 'offline')
    await button('Start voice chat').click()
    await tab.locator('.dv-wave').waitFor()
    await button('Mute microphone').click()
    await off()
    await button('Resume').click()
    await tab.locator('.dv-wave').waitFor()
    await tab.evaluate(() => window.fixture.sound(true))
    await tab.waitForFunction(() => document.querySelector<HTMLButtonElement>('.dv-action')?.disabled === false)
    await tab.evaluate(() => window.fixture.sound(false))
    await button('Interrupt').waitFor()
    assert.deepEqual(await tab.evaluate(() => window.fixture.log), ['offline Correct response.'])
    assert.equal(sent.length, 1)
    assert.deepEqual(sent[0], {
      channel: 'everything',
      text: 'Synthetic input.',
      idempotencyKey: (sent[0] as Record<string, string>).idempotencyKey,
    })
    await off()
    await tab
      .getByRole('log')
      .getByText(/Correct response/)
      .waitFor()
    await button('Hide transcript').click()
    assert.equal(await tab.getByRole('log').count(), 0)
    await button('Interrupt').click()
    await tab.locator('.dv-wave').waitFor()
    await tab.evaluate(() => window.fixture.remoteOnly())
    await tab.getByText(/No local voice found/).waitFor()
    await tab.getByRole('log').waitFor()
    await tab.evaluate(() => window.fixture.sound(true))
    await tab.waitForFunction(() => document.querySelector<HTMLButtonElement>('.dv-action')?.disabled === false)
    await button('Send now').click()
    await tab.waitForFunction(() => document.querySelectorAll('.dv-assistant').length === 2)
    await tab.locator('.dv-wave').waitFor()
    await tab.evaluate(() => window.fixture.sound(true))
    await tab.waitForFunction(() => document.querySelector<HTMLButtonElement>('.dv-action')?.disabled === false)
    await button('Send now').click()
    await submitted
    await off()
    await button('End voice chat').click()
    release()
    await button('Voice').waitFor()
    await off()
    assert.deepEqual(await tab.evaluate(() => window.fixture.log), ['offline Correct response.', 'stopped'])
    assert.equal(uploads.length, 4)
    assert.equal(sent.length, 2)
    assert.deepEqual(errors, [])
  },
)

// Replace media devices, the entire Web Audio graph and speech output before
// any workspace script loads. No hardware or operating-system prompt is involved.
function webkitFixture() {
  const media: { getUserMedia?: (constraints: MediaStreamConstraints) => Promise<unknown> } = {}
  Object.defineProperty(navigator, 'mediaDevices', { value: media })
  Object.defineProperty(window, 'speechSynthesis', { value: undefined })
  Object.defineProperty(window, 'webkit', {
    value: { messageHandlers: { opendawnNotifications: { postMessage: async () => ({ enabled: false }) } } },
  })
  const requests: { allowed: boolean; audioOnly: boolean }[] = []
  const original = Date.now
  let offset = 0
  Date.now = () => original() + offset
  const tracks: { readyState: string }[] = []
  let output: { onmessage?: (event: { data: Int16Array }) => void } | undefined
  class SoftwareContext {
    audioWorklet = { addModule: async () => {} }
    async resume() {}
    async close() {}
    createMediaStreamSource() {
      return { connect: (node: unknown) => node }
    }
  }
  class SoftwareNode {
    port = {
      close() {
        output = undefined
      },
      onmessage: undefined,
    }
    constructor() {
      output = this.port
    }
    connect() {}
    disconnect() {}
  }
  Object.defineProperty(window, 'AudioContext', { value: SoftwareContext })
  Object.defineProperty(window, 'AudioWorkletNode', { value: SoftwareNode })

  const fixture = {
    requests,
    denied: false,
    jump: (milliseconds: number) => {
      offset += milliseconds
    },
    unsupported: () => {
      media.getUserMedia = undefined
    },
    live: () => tracks.filter((track) => track.readyState === 'live').length,
    feed: (n: number, value: number) => {
      for (let i = 0; i < n; i++) output?.onmessage?.({ data: new Int16Array(320).fill(value) })
    },
    verify: () =>
      Object.is(navigator.mediaDevices.getUserMedia, syntheticMicrophone) &&
      Object.is(window.AudioContext, SoftwareContext),
  }
  async function syntheticMicrophone(constraints: MediaStreamConstraints) {
    const allowed = window.opendawnAllowsMicrophone()
    requests.push({ allowed, audioOnly: !!constraints.audio && constraints.video === false })
    if (!allowed || fixture.denied) throw new DOMException('Synthetic permission denied.', 'NotAllowedError')
    const track = Object.assign(new EventTarget(), {
      readyState: 'live',
      stop() {
        track.readyState = 'ended'
      },
    })
    tracks.push(track)
    return { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] }
  }
  media.getUserMedia = syntheticMicrophone
  Object.assign(window, { macVoice: fixture })
  return fixture
}

declare global {
  interface Window {
    macVoice: ReturnType<typeof webkitFixture>
    opendawnAllowsMicrophone: () => boolean
    messageDemo: {
      unmount: () => void
      sent: { name: string; type: string; text: string; durationMs: number; bytes: ArrayBuffer }[]
      rejected: boolean
      revoked: string[]
    }
  }
}

test(
  'Mac voice requires explicit trusted actions, handles refusal, reopens for conversation and enforces call limits',
  {
    timeout: 90_000,
    skip: existsSync(webkit.executablePath())
      ? false
      : 'Install Playwright WebKit for the synthetic Mac voice check.',
  },
  async (t) => {
    const policy = await readFile(new URL('../scripts/macos/WorkspacePolicy.swift', import.meta.url), 'utf8')
    const gesture = policy.match(/static let microphoneGestureScript = #"""\n([\s\S]*?)\n\s*"""#/)?.[1]
    assert.ok(gesture)
    const info = await readFile(new URL('../scripts/macos/Info.plist', import.meta.url), 'utf8')
    assert.match(info, /NSMicrophoneUsageDescription<\/key>\s*<string>[^<]+/)
    assert.doesNotMatch(info, /NSCameraUsageDescription/)
    const frame = await ui()
    const app = express()
    const sent: unknown[] = []
    const state = {
      revision: 1,
      settings: { voice: '', model: { provider: 'ollama', model: 'Fixture' }, theme: 'light' },
      messages: [] as unknown[],
      channels: [{ kind: 'main', id: 'everything', title: 'Everything' }],
      voiceReady: true,
    }
    let uploads = 0
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    app.use(express.static('public'))
    app.get('/', (_req, res) =>
      res
        .type('html')
        .send(
          '<!doctype html><meta charset="UTF-8"><style>' +
            frame.css +
            '</style><div id="root"></div><script type="module" src="/voice.js"></script>',
        ),
    )
    app.get('/voice.js', (_req, res) => res.type('js').send(frame.js))
    app.get('/api/state', (_req, res) => res.json(state))
    app.get('/api/events', (_req, res) => {
      res.type('text/event-stream')
      res.flushHeaders()
    })
    app.post('/api/transcribe', express.raw({ type: 'application/octet-stream' }), async (req, res) => {
      if (!Buffer.isBuffer(req.body) || !req.body.length) return res.sendStatus(400)
      uploads++
      if (uploads === 2) await held
      res.json({ text: 'A synthetic transcript.' })
    })
    app.post('/api/messages', express.json(), (req, res) => {
      sent.push(req.body)
      const message = {
        id: 'reply' + sent.length,
        role: 'assistant',
        status: 'done',
        channel: 'everything',
        text: 'A synthetic reply.',
      }
      state.messages.push(message)
      state.revision++
      res.json(message)
    })
    const server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => {
      release()
      server.closeAllConnections()
      server.close()
    })
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const origin = 'http://127.0.0.1:' + address.port
    const browser = await webkit.launch({ headless: true })
    t.after(() => browser.close())
    const tab = await browser.newPage({ viewport: { width: 366, height: 536 } })
    tab.setDefaultTimeout(6000)
    tab.setDefaultNavigationTimeout(30000)
    const failures: string[] = []
    tab.on('pageerror', (err) => failures.push(err.message))
    await tab.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    )
    await tab.addInitScript(webkitFixture)
    // Exercise the exact Swift-injected admission logic. Playwright's test page
    // shares a JS realm with this script, unlike the app's named WKContentWorld.
    await tab.addInitScript({ content: gesture })
    await tab.goto(origin)
    assert.equal(await tab.evaluate(() => window.macVoice.verify()), true)
    const button = (name: string) => tab.getByRole('button', { name, exact: true })
    const live = (n: number) => tab.waitForFunction((expected) => window.macVoice.live() === expected, n)
    const calls = () => tab.evaluate(() => window.macVoice.requests)
    const untrustedCall = () =>
      tab.evaluate(() => {
        document.documentElement.dataset.opendawnMicRequest = 'call'
        const permit = window.opendawnAllowsMicrophone()
        delete document.documentElement.dataset.opendawnMicRequest
        return permit
      })
    const start = async () => {
      await button('Start voice chat').click()
      await tab.getByText('Mic on', { exact: true }).waitFor()
      await live(1)
    }
    await button('Start dictation').waitFor()
    assert.equal(await tab.evaluate(() => window.opendawnAllowsMicrophone()), false)
    await button('Start dictation').evaluate((node: HTMLButtonElement) => node.click())
    await tab.keyboard.press('Control+Meta+t')
    await button('Start voice chat').waitFor()
    await button('Start voice chat').evaluate((node: HTMLButtonElement) => node.click())
    assert.equal(await untrustedCall(), false)
    assert.equal((await calls()).length, 0)
    await tab.keyboard.press('Escape')
    await button('Voice').waitFor()
    await tab.evaluate(() => window.dispatchEvent(new Event('opendawn-open-voice')))
    await button('Start voice chat').waitFor()
    assert.equal((await calls()).length, 0)
    await tab.evaluate(() => {
      window.macVoice.denied = true
    })
    await button('Start voice chat').focus()
    await tab.keyboard.press('Enter')
    await tab.getByText(/Allow microphone access for OpenDawn/).waitFor()
    assert.deepEqual(await calls(), [{ allowed: true, audioOnly: true }])
    await live(0)
    await tab.evaluate(() => {
      window.macVoice.denied = false
    })
    await button('Resume').click()
    await tab.getByText('Mic on', { exact: true }).waitFor()
    await tab.getByRole('timer').waitFor()
    assert.equal(
      await tab.evaluate(() =>
        Array.from(document.querySelectorAll('.dv-body,.dv-controls,.dv-call-info')).every(
          (node) => node.scrollWidth <= node.clientWidth + 1,
        ),
      ),
      true,
    )
    await tab.evaluate(() => {
      window.macVoice.feed(15, 12000)
      window.macVoice.feed(70, 0)
    })
    await tab.getByRole('log').getByText('A synthetic reply.').waitFor()
    await tab.getByText('Mic on', { exact: true }).waitFor()
    await live(1)
    assert.equal(sent.length, 1)
    assert.equal((await calls()).length, 3)
    await tab.evaluate(() => window.dispatchEvent(new Event('opendawn-pause-voice')))
    await tab.getByText('Muted', { exact: true }).waitFor()
    await live(0)
    assert.equal(await untrustedCall(), false)
    await tab.evaluate(() => window.macVoice.jump(91_000))
    await tab.getByText(inactiveMessage).waitFor()
    await start()
    await tab.evaluate(() => window.macVoice.feed(15, 12345))
    await tab.waitForFunction(() => document.querySelector<HTMLButtonElement>('.dv-action')?.disabled === false)
    await tab.evaluate(() => {
      window.macVoice.jump(3_540_000)
      window.macVoice.feed(1, 12345)
    })
    await button('Mute microphone').click()
    await live(0)
    await button('Unmute microphone').click()
    await live(1)
    await tab.evaluate(() => window.macVoice.jump(60_001))
    await tab.evaluate(() => window.macVoice.feed(25, 12345))
    await tab.getByText(timeLimitMessage).waitFor()
    await live(0)
    assert.equal(uploads, 1)
    await start()
    await tab.evaluate(() => {
      window.macVoice.feed(15, 12345)
      window.macVoice.feed(70, 0)
    })
    await tab.getByText('Transcribing…').waitFor()
    await live(0)
    await tab.evaluate(() => window.macVoice.jump(3_600_001))
    release()
    await tab.getByText(timeLimitMessage).waitFor()
    assert.equal(sent.length, 1)
    assert.equal(uploads, 2)
    await start()
    await tab.evaluate(() => window.dispatchEvent(new Event('opendawn-end-voice')))
    await tab.getByText(/ended while this workspace was away/).waitFor()
    await live(0)
    await start()
    await tab.evaluate(() => window.macVoice.feed(4500, 0))
    await tab.getByText(inactiveMessage).waitFor()
    await live(0)
    await tab.keyboard.press('Escape')
    await button('Start dictation').click()
    await button('Finish dictation').waitFor()
    await live(1)
    assert.equal(await tab.evaluate(() => window.opendawnAllowsMicrophone()), false)
    await tab.keyboard.press('Escape')
    await live(0)
    await tab.evaluate(() => window.macVoice.unsupported())
    await button('Voice').click()
    await tab.getByText(/This Mac window can’t record audio/).waitFor()
    assert.equal(await button('Start voice chat').count(), 0)
    assert.equal(
      (await calls()).every(({ allowed, audioOnly }) => allowed && audioOnly),
      true,
    )
    assert.deepEqual(failures, [])
  },
)

test(
  'voice messages require one-shot consent and a reviewed transcript',
  { timeout: 60_000, skip: process.getuid?.() === 0 },
  async (t) => {
    const policy = await readFile(new URL('../scripts/macos/WorkspacePolicy.swift', import.meta.url), 'utf8')
    const gesture = policy.match(/static let microphoneGestureScript = #"""\n([\s\S]*?)\n\s*"""#/)?.[1]
    assert.ok(gesture)
    const frame = await ui()
    for (const engine of [webkit, chromium])
      await t.test(
        engine.name(),
        {
          skip:
            engine === webkit && !existsSync(webkit.executablePath())
              ? 'Install Playwright WebKit for this fixture.'
              : false,
        },
        async (t) => {
          const app = express()
          const state = {
            revision: 1,
            settings: { voice: '', model: { provider: 'ollama', model: 'Fixture' }, theme: 'light' },
            channels: [{ kind: 'main', id: 'everything', title: 'Everything' }],
            messages: [],
            voiceReady: true,
          }
          const uploads: Buffer[] = []
          const waiting = Promise.withResolvers<void>()
          const started = Promise.withResolvers<void>()
          app.get('/', (_req, res) =>
            res
              .set(
                'Content-Security-Policy',
                "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; media-src 'self' blob:",
              )
              .type('html')
              .send(
                '<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Recording</title><style>' +
                  frame.css +
                  '</style></head><body><div id="root"></div><script type="module" src="/ui.js"></script></body></html>',
              ),
          )
          app.get('/ui.js', (_req, res) => res.type('js').send(frame.js))
          app.get('/api/state', (_req, res) => res.json(state))
          app.get('/api/events', (_req, res) => {
            res.type('text/event-stream')
            res.flushHeaders()
          })
          app.post(
            '/api/transcribe',
            express.raw({ type: 'application/octet-stream', limit: '6mb' }),
            async (req, res) => {
              uploads.push(req.body)
              if (uploads.length === 1) return res.status(503).json({ error: 'Synthetic failure' })
              if (uploads.length === 3) {
                started.resolve()
                await waiting.promise
              }
              res.json({ text: uploads.length === 4 ? '' : 'Synthetic words.' })
            },
          )
          const server = app.listen(0, '127.0.0.1')
          await once(server, 'listening')
          t.after(() => {
            waiting.resolve()
            server.closeAllConnections()
            server.close()
          })
          const address = server.address()
          assert.ok(address && typeof address === 'object')
          const origin = 'http://127.0.0.1:' + address.port
          const browser = await engine.launch({ headless: true })
          t.after(() => browser.close())
          const tab = await browser.newPage({ viewport: { width: 320, height: 568 }, reducedMotion: 'reduce' })
          tab.setDefaultTimeout(4900)
          const issues: string[] = []
          tab.on('pageerror', (e) => issues.push(e.message))
          await tab.route('**/*', (route) => {
            const r = route.request(),
              url = new URL(r.url())
            if (url.origin === origin && (r.method() === 'GET' || url.pathname === '/api/transcribe'))
              return route.continue()
            issues.push('Unexpected request ' + r.method() + ' ' + url.pathname)
            return route.abort()
          })
          await tab.addInitScript(webkitFixture)
          await tab.addInitScript({ content: gesture })
          await tab.goto(origin)
          assert.ok(await tab.evaluate(() => window.macVoice.verify()))
          const button = (name: string) => tab.getByRole('button', { name, exact: true })
          const modal = tab.getByRole('dialog', { name: 'Voice message' })
          const transcript = tab.getByRole('textbox', { name: 'Transcript' })
          const send = button('Send voice message')
          const player = tab.getByTestId('voice-message-audio')
          const open = async () => {
            await button('Open recorder').click()
            await button('Record').waitFor()
          }
          const live = async (n: number) => tab.waitForFunction((count) => window.macVoice.live() === count, n)
          const attempts = () => tab.evaluate(() => window.messageDemo.sent.length)
          const fit = async () =>
            assert.deepEqual(
              await modal.evaluate((root) =>
                [root, ...root.querySelectorAll('.vm-body,.vm-player,.vm-line,.modal-footer')]
                  .filter((x) => x.scrollWidth > x.clientWidth + 1)
                  .map((x) => x.className),
              ),
              [],
            )
          const start = async (label = 'Record') => {
            await button(label).click()
            await button('Stop recording').waitFor()
            await live(1)
            await tab.evaluate(() => {
              window.macVoice.feed(10, 0)
              window.macVoice.feed(130, 8000)
              window.macVoice.feed(10, 0)
            })
          }
          const stop = async () => {
            await button('Stop recording').click()
            await live(0)
            await transcript.waitFor()
            await player.waitFor({ state: 'attached' })
            const url = await player.evaluate((el: HTMLAudioElement) => {
              // Exercise native WAV playback without audible output.
              el.muted = true
              el.volume = 0
              return el.src
            })
            assert.ok(url.startsWith('blob:'))
            return url
          }
          const wasReleased = (url: string) =>
            tab.waitForFunction((value) => window.messageDemo.revoked.includes(value), url)
          await tab.evaluate(() => {
            const message = document.createElement('div')
            message.className = 'message-recording'
            const earlier = document.createElement('audio')
            earlier.pause = () => {
              earlier.dataset.paused = 'yes'
            }
            message.append(earlier)
            document.body.append(message)
          })
          const earlier = tab.locator('.message-recording audio')
          const restarted = () =>
            earlier.evaluate((el) => {
              el.removeAttribute('data-paused')
              el.dispatchEvent(new Event('play'))
              return el.getAttribute('data-paused')
            })
          await open()
          await tab.waitForFunction(() => document.activeElement?.textContent === 'Record')
          assert.equal(await earlier.getAttribute('data-paused'), 'yes')
          assert.equal(await restarted(), null)
          await fit()
          await modal.getByText(/Fixture provider/).waitFor()
          await button('Record').evaluate((el: HTMLButtonElement) => el.click())
          assert.equal(await tab.evaluate(() => window.macVoice.requests.length), 0)
          await tab.evaluate(() => {
            window.macVoice.denied = true
          })
          await button('Record').press('Enter')
          await modal
            .getByRole('alert')
            .getByText(/Allow microphone/)
            .waitFor()
          await live(0)
          assert.equal(await earlier.getAttribute('data-paused'), 'yes')
          assert.equal(await restarted(), null)
          await tab.evaluate(() => {
            window.macVoice.denied = false
          })
          await start()
          assert.equal(await earlier.getAttribute('data-paused'), 'yes')
          assert.equal(await restarted(), 'yes')
          await tab.keyboard.press('Escape')
          await live(0)
          await modal.waitFor({ state: 'detached' })
          assert.equal(await restarted(), null)
          await earlier.evaluate((el) => el.parentElement?.remove())
          assert.equal(uploads.length, 0)
          await open()
          await start()
          await fit()
          const url = await stop()
          await button('Retry transcription').waitFor()
          await modal.getByText(/Local transcription failed/).waitFor()
          await fit()
          assert.equal(await send.isDisabled(), true)
          const bars = await tab
            .getByTestId('voice-message-waveform')
            .locator('i')
            .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().height))
          assert.equal(bars.length, 44)
          assert.ok(Math.max(...bars) > Math.min(...bars))
          await button('Play recording').click()
          await button('Pause recording').waitFor()
          await tab.waitForFunction(() => document.querySelector('audio')!.currentTime > 0)
          await button('Pause recording').click()
          const slider = tab.getByRole('slider', { name: 'Playback position' })
          await slider.press('ArrowLeft')
          assert.equal(await slider.inputValue(), '0')
          await button('Retry transcription').click()
          await tab.waitForFunction(() => document.querySelector('textarea')?.value === 'Synthetic words.')
          assert.equal(uploads[0].length, 96_000)
          assert.deepEqual(uploads[0], uploads[1])
          assert.equal(await attempts(), 0)
          await transcript.fill('   ')
          assert.ok(await send.isDisabled())
          await transcript.fill('  Corrected words.  ')
          await transcript.press('Meta+Enter')
          await send.evaluate((el: HTMLButtonElement) => el.click())
          assert.equal(await attempts(), 0)
          await tab.evaluate(() => {
            window.messageDemo.rejected = true
          })
          await send.click()
          await modal.getByText(/Couldn’t send/).waitFor()
          assert.equal(await attempts(), 1)
          await tab.evaluate(() => {
            window.messageDemo.rejected = false
          })
          await send.click()
          await modal.waitFor({ state: 'detached' })
          await wasReleased(url)
          assert.equal(await attempts(), 2)
          assert.deepEqual(
            await tab.evaluate(() => {
              const { bytes, ...rest } = window.messageDemo.sent[1]
              return { ...rest, size: bytes.byteLength, sample: new DataView(bytes).getInt16(44 + 6400, true) }
            }),
            {
              name: 'voice-message.wav',
              type: 'audio/wav',
              text: 'Corrected words.',
              durationMs: 3000,
              size: 96044,
              sample: 8000,
            },
          )

          await open()
          await start()
          const late = await stop()
          await started.promise
          await button('Type instead').click()
          await transcript.fill('Manual transcript')
          waiting.resolve()
          await start('Record again')
          await wasReleased(late)
          const empty = await stop()
          await modal.getByText(/No words detected/).waitFor()
          assert.equal(await transcript.inputValue(), '')
          await button('Clear recording').click()
          await wasReleased(empty)
          await button('Record').waitFor()
          await start()
          await tab.evaluate(() => {
            window.dispatchEvent(new Event('opendawn-pause-voice'))
          })
          await live(0)
          await modal.waitFor({ state: 'detached' })
          const permissions = await tab.evaluate(() => window.macVoice.requests)
          assert.ok(permissions.every((r) => r.allowed && r.audioOnly))

          state.voiceReady = false
          state.revision++
          await tab.reload()
          await open()
          await modal.getByText(/local model/).waitFor()
          await start()
          const manual = await stop()
          await transcript.fill('Manually entered.')
          assert.ok(await send.isEnabled())
          await fit()
          assert.equal(uploads.length, 4)
          await button('Play recording').click()
          await button('Pause recording').waitFor()
          await tab.evaluate(() => {
            Object.defineProperty(document, 'hidden', { configurable: true, value: true })
            document.dispatchEvent(new Event('visibilitychange'))
          })
          await modal.waitFor({ state: 'detached' })
          await wasReleased(manual)
          await tab.evaluate(() => {
            Reflect.deleteProperty(document, 'hidden')
          })
          await open()
          assert.equal(await transcript.count(), 0)
          await tab.setViewportSize({ width: 900, height: 650 })
          await start()
          const unmounted = await stop()
          await transcript.fill('A new recording.')
          const audio = await player.elementHandle()
          assert.ok(audio)
          await button('Play recording').press('Space')
          await button('Pause recording').waitFor()
          await tab.evaluate(() => window.messageDemo.unmount())
          await modal.waitFor({ state: 'detached' })
          await wasReleased(unmounted)
          assert.ok(await audio.evaluate((el) => (el as HTMLAudioElement).paused))
          assert.equal(await attempts(), 0)
          assert.deepEqual(issues, [])
        },
      )
  },
)
