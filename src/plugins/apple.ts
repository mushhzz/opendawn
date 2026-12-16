import type { AppleService } from '../../shared/connectors.ts'

type Reply =
  | { status: 'connected'; connectorId: string }
  | { status: 'cancelled' | 'offline' | 'denied' | 'failed' | 'unavailable' }
interface NativeApple {
  postMessage(
    payload:
      | { action: 'connect'; service: AppleService }
      | { action: 'allowCreation' | 'disableCreation'; service: AppleService; connectorId: string },
  ): Promise<Reply>
}

/** WebKit can request permission changes. It has no direct record creation primitive. */
export function nativeApple(): NativeApple | undefined {
  if (typeof window === 'undefined') return
  const host = window as Window & { webkit?: { messageHandlers?: { opendawnApple?: NativeApple } } }
  const bridge = host.webkit?.messageHandlers?.opendawnApple
  return typeof bridge?.postMessage === 'function' ? bridge : undefined
}
