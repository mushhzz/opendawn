import { useEffect, useState } from 'react'

function available() {
  return window.speechSynthesis?.getVoices().filter((v) => v.localService === true) ?? []
}

export function useVoices(preferred: string) {
  const [voices, setVoices] = useState(available)
  useEffect(() => {
    const update = () => setVoices(available())
    window.speechSynthesis?.addEventListener('voiceschanged', update)
    update()
    return () => window.speechSynthesis?.removeEventListener('voiceschanged', update)
  }, [])
  const english = voices.filter((voice) => /^en(-|_|$)/i.test(voice.lang))
  const voice =
    voices.find((v) => v.voiceURI === preferred || v.name === preferred) ??
    english.find((v) => v.default) ??
    english.find((v) => v.lang === navigator.language) ??
    english[0] ??
    voices[0]
  return { voices, voice }
}

// Avoid reading out large code blocks, link targets and formatting markers.
export function forSpeech(message: string) {
  const plain = message
    .slice(0, 12000)
    .replace(/```[\s\S]*?(?:```|$)/g, ' See the code in chat. ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'link')
    .replace(/^[\s>#*+-]+/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const trimmed = plain.length > 4200 ? plain.slice(0, 4200) + '. The rest is in chat.' : plain
  return trimmed.match(/.{1,160}(?:[.!?](?:\s+|$)|\s+|$)|.{1,160}/gu) ?? []
}

/** Explicitly bind a local voice on every utterance. Never use the browser default. */
export function speak(message: string, voice: SpeechSynthesisVoice, signal: AbortSignal): Promise<void> {
  const chunks = forSpeech(message)
  if (signal.aborted || !chunks.length) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const synth = window.speechSynthesis
    let timer: number
    let utterance: SpeechSynthesisUtterance | undefined
    const detach = () => {
      window.clearTimeout(timer)
      if (utterance) {
        utterance.onend = null
        utterance.onerror = null
      }
    }
    const stop = () => {
      detach()
      if (utterance) synth.cancel()
      resolve()
    }
    const failed = () => {
      signal.removeEventListener('abort', stop)
      detach()
      if (utterance) synth.cancel()
      reject(new Error('The local voice couldn’t play. Choose another voice or mute spoken replies.'))
    }
    const next = () => {
      detach()
      const part = chunks.shift()
      if (!part) {
        signal.removeEventListener('abort', stop)
        resolve()
        return
      }
      // The OS voice list can change when language packs are removed.
      const current = available().find((v) => v.voiceURI === voice.voiceURI && v.name === voice.name)
      if (!current || !voice.localService) return failed()
      try {
        utterance = new SpeechSynthesisUtterance(part)
        utterance.voice = current
        utterance.lang = current.lang
        utterance.onend = next
        utterance.onerror = failed
        timer = window.setTimeout(failed, 30_000)
        synth.speak(utterance)
      } catch {
        failed()
      }
    }
    signal.addEventListener('abort', stop, { once: true })
    next()
  })
}
