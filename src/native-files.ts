import { useLayoutEffect, useRef } from 'react'

interface Draft {
  key: string
  label: string
  active: boolean
  remaining: number
  upload: (files: File[]) => Promise<void>
}

type Host = Window & {
  opendawnAcceptsMacFiles?: boolean
  opendawnFileDraft?: ReturnType<typeof fileDraft>
}

const maxSize = 15 * 1024 * 1024
const supported = /\.(?:txt|md|markdown|csv|tsv|json|html?|pdf|docx|xlsx|pptx|png|jpe?g|webp|eml|ics)$/i

/** Decode a bounded, basename-only payload after the Mac window has obtained consent. */
function unpack(payload: unknown, remaining: number): File[] | undefined {
  if (!Number.isSafeInteger(remaining) || remaining < 1 || remaining > 8) return
  if (!Array.isArray(payload) || !payload.length || payload.length > remaining) return
  const names = new Set<string>()
  const files: File[] = []
  let total = 0
  for (const item of payload) {
    if (!item || typeof item !== 'object') return
    const { name, size, data } = item
    if (
      Object.keys(item).length !== 3 ||
      typeof name !== 'string' ||
      name.length > 180 ||
      name.startsWith('.') ||
      name.trim() !== name ||
      /[\\/:\p{Cc}\p{Cf}\u2028\u2029]/u.test(name) ||
      !supported.test(name) ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      size > maxSize ||
      typeof data !== 'string' ||
      data.length !== 4 * Math.ceil(size / 3)
    )
      return
    total += size
    const key = name.normalize().toLowerCase()
    if (total > 2 * maxSize || names.has(key)) return
    names.add(key)
    const binary = atob(data)
    if (binary.length !== size) return
    const bytes = new Uint8Array(size)
    for (let i = 0; i < size; i++) bytes[i] = binary.charCodeAt(i)
    files.push(new File([bytes], name, { type: 'application/octet-stream' }))
  }
  return files
}

/** Each visible draft has one short-lived identity. No path or file-reading API is exposed. */
export function fileDraft(label: string, remaining: number, upload: Draft['upload']) {
  let token = crypto.randomUUID()
  let active = true
  return {
    destination: () => (active ? { token, label, remaining } : null),
    revoke: () => {
      active = false
    },
    stage(ticket: unknown, payload: unknown) {
      if (!active || token !== ticket) return false
      token = crypto.randomUUID()
      try {
        const files = unpack(payload, remaining)
        if (!files) return false
        active = false
        // The existing composer owns the upload, error feedback, draft and eventual send.
        void upload(files)
        return true
      } catch {
        return false
      }
    },
  }
}

export function useNativeFiles({ key, label, active, remaining, upload }: Draft) {
  const receiver = useRef(upload)
  useLayoutEffect(() => {
    receiver.current = upload
  })
  useLayoutEffect(() => {
    const host = window as Host
    if (!active || window !== window.top || host.opendawnAcceptsMacFiles !== true) return
    const draft = fileDraft(label, remaining, (files) => receiver.current(files))
    host.opendawnFileDraft = draft
    return () => {
      draft.revoke()
      if (host.opendawnFileDraft === draft) delete host.opendawnFileDraft
    }
  }, [key, label, active, remaining])
}
