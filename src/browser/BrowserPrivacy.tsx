import { useApp } from '../workspace.tsx'

export function BrowserPrivacy() {
  const { data, mutate, notice, confirm } = useApp()
  const id = data.browser.sessionId
  return (
    <div className="pref-row">
      <div className="pref-copy">
        <div className="pref-label">Sign out of websites</div>
        <div className="pref-note">
          Close OpenDawn’s isolated browser and clear its temporary cookies and site data. Your regular browser and
          connected apps stay signed in.
        </div>
      </div>
      <div className="pref-control">
        {id ? (
          <button
            type="button"
            className="btn"
            onClick={() =>
              confirm(
                'Close the browser?',
                'This ends the active page and discards unsaved website changes. Shared excerpts and files in OpenDawn will remain.',
                'Close browser',
                async () => {
                  if (await mutate('/browser/close', { id })) notice('OpenDawn’s browser is closed.')
                },
              )
            }
          >
            Sign out
          </button>
        ) : (
          <small className="pref-note">No active sites</small>
        )}
      </div>
    </div>
  )
}
