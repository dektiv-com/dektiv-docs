import type { JSONContent } from '@tiptap/core'
import { useEffect, useState } from 'react'
import { get, post } from './api.ts'
import { StaticDoc } from './editor/Editor.tsx'
import { guard, Modal, toast } from './ui.tsx'

interface Version {
  id: string
  title: string
  created_at: string
  created_by: string | null
}

export function HistoryDialog({ pageId, onClose }: { pageId: string; onClose: () => void }) {
  const [versions, setVersions] = useState<Version[] | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [content, setContent] = useState<JSONContent | null>(null)
  useEffect(() => {
    get<Version[]>(`/pages/${pageId}/versions`).then((v) => {
      setVersions(v)
      if (v[0]) setSelected(v[0].id)
    })
  }, [pageId])
  useEffect(() => {
    setContent(null)
    if (selected) get(`/pages/${pageId}/versions/${selected}`).then((v) => setContent(v.content))
  }, [pageId, selected])
  return (
    <Modal title="Page history" onClose={onClose} wide>
      <div className="history">
        <div className="history-list">
          {versions === null && <p className="muted">Loading…</p>}
          {versions?.length === 0 && (
            <p className="muted small">No saved versions yet. A version is kept about every ten minutes while a page is edited.</p>
          )}
          {versions?.map((v) => (
            <button
              type="button"
              key={v.id}
              className={`history-item ${selected === v.id ? 'active' : ''}`}
              onClick={() => setSelected(v.id)}
            >
              <span>
                {new Date(v.created_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
              </span>
              <span className="muted small">{v.created_by ?? 'Through an app'}</span>
            </button>
          ))}
        </div>
        <div className="history-preview">
          {content ? <StaticDoc content={content} pageId={pageId} /> : <p className="muted">{selected ? 'Loading…' : ''}</p>}
        </div>
      </div>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={!selected}
          onClick={async () => {
            if (!confirm('Replace the page content with this version? The current content stays in the history.')) return
            // A locked page refuses, and guard has already said why.
            if (!(await guard(post(`/pages/${pageId}/versions/${selected}/restore`)))) return
            toast('Version restored')
            onClose()
          }}
        >
          Restore this version
        </button>
      </div>
    </Modal>
  )
}
