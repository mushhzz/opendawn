import { StrictMode, Component, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import * as Tooltip from '@radix-ui/react-tooltip'
import './styles.css'
import './layout.css'
import './chat.css'
import { WorkspaceProvider } from './workspace.tsx'
import { App } from './App.tsx'

// Keep the composer above the on-screen keyboard where the VirtualKeyboard
// API is supported. WebKit reports the Chromium viewport extension as an error.
if ('virtualKeyboard' in navigator) {
  const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
  if (viewport && !viewport.content.includes('interactive-widget='))
    viewport.content += ',interactive-widget=resizes-content'
}

class Recovery extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <main className="starting">
        <img src="/opendawn.svg" alt="OpenDawn" />
        <strong>Couldn’t display the workspace.</strong>
        <button
          className="btn"
          onClick={() => {
            history.replaceState(null, '', '/')
            location.reload()
          }}
        >
          Return to chat
        </button>
      </main>
    ) : (
      this.props.children
    )
  }
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Recovery>
      <Tooltip.Provider delayDuration={520}>
        <WorkspaceProvider>
          <App />
        </WorkspaceProvider>
      </Tooltip.Provider>
    </Recovery>
  </StrictMode>,
)
