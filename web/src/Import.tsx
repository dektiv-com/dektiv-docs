import { useState } from 'react'
import { getState, navigate } from './store.ts'
import { Modal, toast } from './ui.tsx'

export function ImportDialog({ onClose, parentId }: { onClose: () => void; parentId?: string }) {
  const [busy, setBusy] = useState(false)
  const [isPrivate, setPrivate] = useState(false)
  const [error, setError] = useState('')
  const run = async (files: FileList | null) => {
    if (!files?.length) return
    setBusy(true)
    setError('')
    let first: string | null = null
    let count = 0
    try {
      for (const file of files) {
        const q = new URLSearchParams({ name: file.name })
        if (parentId) q.set('parentId', parentId)
        else if (getState().workspaceId) q.set('workspace', getState().workspaceId!)
        if (isPrivate) q.set('private', '1')
        const res = await fetch(`/api/import?${q}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file })
        const data = await res.json().catch(() => null)
        if (!res.ok) throw new Error(data?.error ?? `${file.name} could not be imported.`)
        first ??= data.pageIds[0]
        count += data.count
      }
      toast(`Imported ${count} ${count === 1 ? 'page' : 'pages'}`)
      onClose()
      if (first) navigate(`/p/${first}`)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="Import" onClose={onClose}>
      <div className="pad">
        <p>Bring in Markdown files (.md), spreadsheets saved as CSV (.csv), or a zip of both.</p>
        <p className="muted small">
          A Notion export works: in Notion choose Export, format “Markdown &amp; CSV”, include subpages, and pick the zip here. Pages keep
          their nesting, CSV files become databases, and pictures inside the zip are uploaded. Comments, page history and database views do
          not come across.
        </p>
        {!parentId && (
          <label className="check-row">
            <input type="checkbox" checked={isPrivate} onChange={(e) => setPrivate(e.target.checked)} /> Import into my Private section
          </label>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <label className={`btn primary ${busy ? 'disabled' : ''}`}>
          {busy ? 'Importing…' : 'Choose files'}
          <input type="file" hidden multiple accept=".md,.markdown,.txt,.csv,.zip" disabled={busy} onChange={(e) => run(e.target.files)} />
        </label>
      </div>
    </Modal>
  )
}
