const maxUpload = 15 * 1024 * 1024
let picking = false

function permissionError(reason: unknown) {
  switch (reason instanceof Error ? reason.name : '') {
    case 'AbortError':
      return 'Screenshot cancelled.'
    case 'NotAllowedError':
    case 'SecurityError':
      return 'No screenshot taken. Choose a window and allow screen sharing to try again.'
    case 'InvalidStateError':
      return 'Focus OpenDawn and choose Take Window Screenshot again.'
    case 'NotReadableError':
      return 'Check screen recording access for your browser in system settings, then try again.'
    case 'NotFoundError':
      return 'No window is available. Open one and try again.'
    default:
      return 'This browser couldn’t capture the window. You can attach an image file instead.'
  }
}

async function firstFrame(stream: MediaStream) {
  const track = stream.getVideoTracks()[0]
  if (!track || track.readyState !== 'live')
    throw new Error('Window sharing stopped before a screenshot was available.')
  if (track.getSettings().displaySurface === 'monitor')
    throw new Error('Choose a single window or tab to attach a screenshot.')
  const video = document.createElement('video')
  video.playsInline = true
  video.muted = true
  const events = new AbortController()
  let timer: number | undefined
  try {
    const loaded = new Promise<void>((resolve, reject) => {
      const fail = () => reject(new Error('Couldn’t read the window. Keep it visible and try again.'))
      const options = { signal: events.signal, once: true }
      track.addEventListener('ended', fail, options)
      window.addEventListener('pagehide', fail, options)
      video.addEventListener('error', fail, options)
      video.addEventListener('loadeddata', () => resolve(), options)
      timer = window.setTimeout(fail, 8000)
      video.srcObject = stream
      void video.play().catch(fail)
    })
    await loaded
    const w = video.videoWidth,
      h = video.videoHeight
    if (!w || !h || track.readyState !== 'live')
      throw new Error('No frame available. Keep the window visible and try again.')
    const scale = Math.min(1, 4096 / w, 4096 / h, Math.sqrt(8_388_608 / (w * h)))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) throw new Error('Couldn’t create the screenshot. Try a smaller window.')
    context.imageSmoothingQuality = 'high'
    context.drawImage(video, 0, 0, canvas.width, canvas.height)
    return canvas
  } finally {
    events.abort()
    window.clearTimeout(timer)
    video.pause()
    video.srcObject = null
  }
}

function encode(canvas: HTMLCanvasElement, format: 'image/png' | 'image/jpeg') {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob)
        else reject(new Error('Couldn’t encode the screenshot. Try a smaller window.'))
      },
      format,
      0.95,
    )
  })
}

/** Invoke directly from a user gesture. Capture one still, with no audio or upload. */
export async function captureWindow(): Promise<File> {
  if (!navigator.mediaDevices?.getDisplayMedia)
    throw new Error('This browser doesn’t support window capture. Attach an image file instead.')
  if (picking) throw new Error('Finish choosing a window first.')
  picking = true
  try {
    const options = {
      audio: false,
      video: { displaySurface: 'window' },
      selfBrowserSurface: 'exclude',
      monitorTypeSurfaces: 'exclude',
      surfaceSwitching: 'exclude',
    } as const
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getDisplayMedia(options)
    } catch (error) {
      throw new Error(permissionError(error))
    }
    let canvas: HTMLCanvasElement
    try {
      canvas = await firstFrame(stream)
    } finally {
      // Stop sharing before compression or returning anything to the composer.
      for (const track of stream.getTracks()) track.stop()
    }
    let image = await encode(canvas, 'image/png')
    if (image.size > maxUpload) image = await encode(canvas, 'image/jpeg')
    if (!image.size || image.size > maxUpload)
      throw new Error('The screenshot is too large. Choose a smaller window.')
    const name = 'Window screenshot ' + new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')
    return new File([image], name + (image.type === 'image/png' ? '.png' : '.jpg'), { type: image.type })
  } finally {
    picking = false
  }
}
