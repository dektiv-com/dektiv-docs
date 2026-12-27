import { useEffect, useState } from 'react'
import { del, get, post } from './api.ts'
import { navigate, pageIcon, pageTitle, useStore } from './store.ts'
import { guard, timeAgo } from './ui.tsx'

interface TrashItem {
  id: string
  title: string
  icon: string | null
  kind: string
  deleted_at: string
  deleted_by: string | null
  parent_title: string | null
}

export function Trash() {
  const tree = useStore((s) => s.tree)
  const workspaceId = useStore((s) => s.workspaceId)
  const [items, setItems] = useState<TrashItem[] | null>(null)
  const load = () => (workspaceId ? get<TrashItem[]>(`/trash?workspace=${workspaceId}`).then(setItems) : setItems([]))
  useEffect(() => {
    document.title = 'Trash · Slate'
    load()
  }, [tree, workspaceId])
  return (
    <div className="page-scroll">
      <div className="page-body">
        <h1>Trash</h1>
        <p className="muted">
          Pages deleted from this workspace stay here until someone deletes them for good. Restoring a page brings back everything under it.
        </p>
        {items?.length === 0 && <p className="muted">The trash is empty.</p>}
        <div className="trash-list">
          {items?.map((p) => (
            <div key={p.id} className="trash-row">
              <button type="button" className="trash-title" onClick={() => navigate(`/p/${p.id}`)}>
                <span>{pageIcon(p)}</span>
                <span>
                  {pageTitle(p)}
                  <span className="muted small block">
                    Deleted {timeAgo(p.deleted_at)}
                    {p.deleted_by ? ` by ${p.deleted_by}` : ''}
                    {p.parent_title != null ? `, was in ${p.parent_title || 'Untitled'}` : ''}
                  </span>
                </span>
              </button>
              <button type="button" className="btn small" onClick={() => guard(post(`/pages/${p.id}/restore`)).then(load)}>
                Restore
              </button>
              <button
                type="button"
                className="btn small danger"
                onClick={async () => {
                  if (!confirm(`Delete “${pageTitle(p)}” and everything under it for good? This cannot be undone.`)) return
                  await guard(del(`/pages/${p.id}?forever=1`))
                  load()
                }}
              >
                Delete for good
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
