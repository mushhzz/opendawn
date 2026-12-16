import { strToU8, zipSync } from 'fflate'
import manifest from '../../browser-extension/manifest.json?raw'
import page from '../../browser-extension/popup.html?raw'
import style from '../../browser-extension/popup.css?raw'
import popup from '../../browser-extension/popup.js?raw'
import capture from '../../browser-extension/capture.js?raw'
import icon from '../../browser-extension/icon.png?inline'

// Vite includes the unpacked source in the client, including local app builds.
// No download service, update URL or extension store account is involved.
export function downloadTabExtension() {
  const entries = {
    'manifest.json': strToU8(manifest),
    'popup.html': strToU8(page),
    'popup.css': strToU8(style),
    'popup.js': strToU8(popup),
    'capture.js': strToU8(capture),
    'icon.png': Uint8Array.from(atob(icon.split(',')[1]), (value) => value.charCodeAt(0)),
  }
  const file = new Blob([new Uint8Array(zipSync(entries)).buffer], { type: 'application/zip' })
  const href = URL.createObjectURL(file)
  try {
    const link = document.createElement('a')
    link.download = 'OpenDawn-Share.zip'
    link.href = href
    link.click()
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(href), 2000)
  }
}
