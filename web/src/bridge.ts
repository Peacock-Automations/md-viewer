// JS -> Swift message bridge (see CONTRACT.md).
// The native shell installs `window.webkit.messageHandlers.mdv`; dev.html installs a mock.

export type BridgeMessage =
  | { type: 'ready' }
  | { type: 'dirty'; dirty: boolean }
  | { type: 'openLink'; url: string }
  | { type: 'reload' }
  | { type: 'editAnyway' }
  | { type: 'openInEditor' }
  | { type: 'log'; level: 'info' | 'error'; message: string }
  | { type: 'outline'; items: Array<{ level: 1 | 2 | 3; text: string; index: number }> }
  | { type: 'stats'; words: number; chars: number; readingMinutes: number }
  | { type: 'state'; canFormat: boolean }
  | { type: 'activeHeading'; index: number }
  | { type: 'columnWidths'; tableKey: string; widths: number[] }

interface MessageHandler {
  postMessage(message: BridgeMessage): void
}

declare global {
  interface Window {
    webkit?: { messageHandlers?: { mdv?: MessageHandler } }
  }
}

/** Send a message to the native shell. Silently drops it when no shell is attached. */
export function post(message: BridgeMessage): void {
  const handler = window.webkit?.messageHandlers?.mdv
  if (!handler) return
  try {
    handler.postMessage(message)
  } catch {
    // A detached handler (window closing) must never break the editor.
  }
}

/** Log through the shell (the page itself never writes to the console). */
export function log(level: 'info' | 'error', message: string): void {
  post({ type: 'log', level, message })
}

/** Forward uncaught errors and rejections to the shell log. */
export function installErrorForwarding(): void {
  window.addEventListener('error', (event) => {
    log('error', `${event.message} (${event.filename}:${event.lineno})`)
  })
  window.addEventListener('unhandledrejection', (event) => {
    const reason: unknown = event.reason
    log('error', `Unhandled rejection: ${reason instanceof Error ? reason.stack ?? reason.message : String(reason)}`)
  })
  window.addEventListener('securitypolicyviolation', (event) => {
    log('error', `CSP violation: ${event.violatedDirective} ${event.blockedURI}`)
  })
}
