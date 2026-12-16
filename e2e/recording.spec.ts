import { test, expect, field, button, item } from './fixture.ts'

/** Only the microphone input is synthetic. Use the real PCM/WAV encoder, loopback
 * service and media element for both engines. Never play test audio to speakers. */
function softwareInput() {
  const mock = async () => {
    const track = Object.assign(new EventTarget(), {
      readyState: 'live',
      stop() {
        track.readyState = 'ended'
      },
    })
    return { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] }
  }
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: mock } })
  class LocalContext {
    audioWorklet = { addModule: async () => {} }
    async resume() {}
    async close() {}
    createMediaStreamSource() {
      return { connect: (node: unknown) => node }
    }
  }
  class LocalSource {
    port: { close: () => void; onmessage?: (event: { data: Int16Array }) => void } = { close: () => {} }
    connect() {
      for (let i = 0; i < 300; i++) {
        const block = Int16Array.from(
          { length: 320 },
          (_, n) => Math.sin(0.09 * n) * (6500 + Math.sin(i / 7) * 6100),
        )
        this.port.onmessage?.({ data: block })
      }
    }
    disconnect() {}
  }
  Object.defineProperty(window, 'AudioContext', { value: LocalContext })
  Object.defineProperty(window, 'AudioWorkletNode', { value: LocalSource })
  document.addEventListener(
    'play',
    (event) => {
      if (event.target instanceof HTMLMediaElement) event.target.muted = true
    },
    true,
  )
}

test('voice messages preserve drafts, play locally, survive reload and disappear on delete', async ({
  page,
  opendawn,
}) => {
  await page.evaluate(softwareInput)
  await page.route('**/api/transcribe', (route) => route.fulfill({ json: { text: 'Synthetic transcription.' } }))
  const draft = page.locator('.chat .composer textarea')
  await draft.fill('Keep my separate draft here.')
  await button(page, 'Voice options').click()
  await item(page, 'Record voice message').click()
  const modal = page.getByRole('dialog', { name: 'Voice message' })
  await button(modal, 'Record').click()
  await button(modal, 'Stop recording').click()
  const transcript = field(modal, 'Transcript')
  await expect(transcript).toBeEnabled()
  const text = 'Explain why stars appear to twinkle.'
  await transcript.fill(text)
  expect(opendawn.log.length).toBe(0)
  await button(modal, 'Send voice message').click()
  await expect(modal).toHaveCount(0)
  await expect(draft).toHaveValue('Keep my separate draft here.')
  await expect(page.locator('.chat')).toContainText('All done.')
  expect(opendawn.log.length).toBe(1)
  expect(opendawn.log[0].messages.at(-1)?.content).toContain(text)
  expect(JSON.stringify(opendawn.log)).not.toMatch(/Synthetic transcription|separate draft|audio\/wav/)
  const msg = page.locator('.message.own').filter({ hasText: text })
  const audio = msg.locator('audio')
  await expect(msg).toContainText('0:06')
  await expect(msg.locator('.recording-bars span')).toHaveCount(44)
  const id = await msg.getAttribute('data-message')
  await page.reload()
  await expect(draft).toHaveValue('Keep my separate draft here.')
  await audio.evaluate((el) => ((el as HTMLAudioElement).muted = true))
  await button(msg, 'Play voice message').click()
  await expect(button(msg, 'Pause voice message')).toBeVisible()
  await expect.poll(() => audio.evaluate((el) => (el as HTMLAudioElement).currentTime)).toBeGreaterThan(0.01)
  await button(msg, 'Pause voice message').click()
  await button(msg, 'Playback speed, 1 times').click()
  await expect(button(msg, 'Playback speed, 1.5 times')).toBeVisible()
  const seek = msg.getByRole('slider', { name: 'Seek in voice message' })
  await seek.press('End')
  await expect.poll(() => audio.evaluate((el) => (el as HTMLAudioElement).currentTime)).toBeGreaterThan(5)
  await expect(seek).toHaveAttribute('aria-valuetext', '0:06 of 0:06')
  await button(msg, 'Play voice message').click()
  await expect(button(msg, 'Pause voice message')).toBeVisible()
  await expect.poll(() => audio.evaluate((el) => (el as HTMLAudioElement).currentTime)).toBeLessThan(5)
  await button(msg, 'Pause voice message').click()
  await page.setViewportSize({ width: 320, height: 658 })
  await expect(msg).toBeVisible()
  expect(
    await msg.locator('.message-recording').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1)
  await msg.hover()
  await button(msg, 'Message options').click()
  await item(page, 'Delete').click()
  const confirm = page.getByRole('dialog', { name: 'Delete message?' })
  await expect(confirm).toContainText('recording')
  await button(confirm, 'Delete').click()
  await expect(msg).toHaveCount(0)
  const gone = await page.request.get(opendawn.host + '/api/messages/' + id + '/voice')
  expect(gone.status()).toBe(404)
})

test('voice message access on a phone stays separate from dictation and calls', async ({ page, opendawn }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.evaluate(softwareInput)
  await button(page, 'Add to chat').click()
  await item(page, 'Record voice message').click()
  const modal = page.getByRole('dialog', { name: 'Voice message' })
  await expect(modal).toContainText('Audio stays on this device')
  await button(modal, 'Record').click()
  await expect(button(modal, 'Stop recording')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0)
  expect(opendawn.log.length).toBe(0)
  expect((await opendawn.api()).messages.filter((m) => m.voice)).toEqual([])
  await expect(button(page, 'Talk with OpenDawn')).toBeVisible()
})
