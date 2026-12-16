import type { Message } from '../shared/app.ts'

export type NotificationAccess = { permission: 'default' | 'granted' | 'denied' | 'unavailable'; enabled: boolean }
type NativeNotice = {
  postMessage(body: { action: 'status' | 'request' | 'disable' }): Promise<NotificationAccess>
  postMessage(body: { action: 'complete'; id: string; needsReview: boolean }): Promise<{ delivered: boolean }>
}

export function nativeNotice(): NativeNotice | undefined {
  const w = window as Window & { webkit?: { messageHandlers?: { opendawnNotifications?: NativeNotice } } }
  return w.webkit?.messageHandlers?.opendawnNotifications
}

export function notifyCompletion(item: Message) {
  const native = nativeNotice()
  if (native) {
    void native
      .postMessage({ action: 'complete', id: item.id, needsReview: Boolean(item.approval || item.projectReview) })
      .catch(() => {})
    return
  }
  if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return
  try {
    const n = new Notification('OpenDawn', {
      body:
        item.approval || item.projectReview
          ? 'An action needs your approval.'
          : item.task
            ? 'A task is ready for review.'
            : 'You have a new message.',
      icon: '/opendawn-192.png',
      tag: item.id,
    })
    n.onclick = () => {
      window.focus()
      n.close()
      window.dispatchEvent(new CustomEvent('opendawn-notification-open', { detail: { id: item.id } }))
    }
  } catch {}
}
