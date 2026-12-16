import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { build } from 'vite'

test(
  'window attachment captures one synthetic still, stops tracks and handles cancellation',
  {
    skip: process.getuid?.() === 0,
    timeout: 20_000,
  },
  async (t) => {
    const result = await build({
      configFile: false,
      publicDir: false,
      logLevel: 'silent',
      build: { write: false, lib: { entry: 'src/voice/screenshot.ts', formats: ['es'], fileName: 'capture' } },
    })
    const bundle = Array.isArray(result) ? result[0] : result
    assert.ok('output' in bundle)
    const entry = bundle.output.find((file) => file.type === 'chunk')
    assert.ok(entry?.type === 'chunk')
    const browser = await chromium.launch({ headless: true, chromiumSandbox: true })
    t.after(() => browser.close())
    const tab = await browser.newPage()
    // No real device is ever available. Use canvas video tracks in a blank tab,
    // replacing the entire MediaDevices object before loading the module.
    const output = await tab.evaluate(async (code) => {
      const streamCanvas = document.createElement('canvas')
      streamCanvas.width = 480
      streamCanvas.height = 270
      const paint = streamCanvas.getContext('2d')!
      const tracks: MediaStreamTrack[] = []
      const calls: DisplayMediaStreamOptions[] = []
      let scenario = 'abort'
      const fake = {
        getDisplayMedia: async (options: DisplayMediaStreamOptions) => {
          calls.push(options)
          if (scenario === 'abort') throw new DOMException('Test cancellation', 'AbortError')
          const stream = streamCanvas.captureStream(20)
          const [track] = stream.getVideoTracks()
          tracks.push(track)
          track.getSettings = () => ({ displaySurface: scenario === 'monitor' ? 'monitor' : 'window' })
          if (scenario === 'ended') track.stop()
          if (scenario === 'live') {
            paint.fillStyle = '#214983'
            paint.fillRect(0, 0, 480, 270)
          }
          return stream
        },
      }
      Object.defineProperty(navigator, 'mediaDevices', { value: fake })
      if (navigator.mediaDevices !== fake) throw new Error('Synthetic device setup failed.')
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
      const module: typeof import('../src/voice/screenshot.ts') = await import(url)
      URL.revokeObjectURL(url)
      const failures: string[] = []
      for (const kind of ['abort', 'monitor', 'ended']) {
        scenario = kind
        try {
          await module.captureWindow()
        } catch (reason) {
          failures.push(reason instanceof Error ? reason.message : '')
        }
      }
      scenario = 'live'
      const capture = module.captureWindow()
      try {
        await module.captureWindow()
      } catch (reason) {
        failures.push(reason instanceof Error ? reason.message : '')
      }
      const file = await capture
      const pixels = await createImageBitmap(file)
      const view = document.createElement('canvas').getContext('2d')!
      view.drawImage(pixels, 0, 0)
      const color = Array.from(view.getImageData(0, 0, 1, 1).data)
      const dimensions = [pixels.width, pixels.height]
      pixels.close()
      return {
        settings: calls,
        file: { type: file.type, name: file.name },
        dimensions,
        color,
        failures,
        ended: tracks.map((track) => track.readyState),
      }
    }, entry.code)
    assert.equal(output.settings.length, 4)
    for (const request of output.settings) {
      assert.equal(request.audio, false)
      assert.deepEqual(request.video, { displaySurface: 'window' })
    }
    assert.match(output.failures[0], /cancelled/i)
    assert.match(output.failures[1], /single window/)
    assert.match(output.failures[2], /stopped/)
    assert.match(output.failures[3], /Finish choosing/)
    assert.deepEqual(output.ended, ['ended', 'ended', 'ended'])
    assert.equal(output.file.type, 'image/png')
    assert.match(output.file.name, /^Window screenshot .*\.png$/)
    assert.deepEqual(output.dimensions, [480, 270])
    assert.deepEqual(output.color, [33, 73, 131, 255])
  },
)
