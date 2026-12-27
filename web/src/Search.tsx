import { useEffect, useRef, useState } from 'react'
import { get } from './api.ts'
import { currentWorkspace, navigate, pageIcon, pageTitle, useStore } from './store.ts'
import { Modal } from './ui.tsx'

interface Hit {
  id: string
  title: string
  icon: string | null
  kind: string
  isRow: boolean
  parentTitle: string | null
  snippet: string
}

export function SearchDialog({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Hit[]>([])
  const [index, setIndex] = useState(0)
  const [busy, setBusy] = useState(false)
  const seq = useRef(0)
  const workspace = useStore(currentWorkspace)
  useEffect(() => {
    if (!q.trim()) return setHits([])
    const n = ++seq.current
    setBusy(true)
    const t = setTimeout(async () => {
      const r = await get<Hit[]>(`/search?q=${encodeURIComponent(q)}${workspace ? `&workspace=${workspace.id}` : ''}`).catch(() => [])
      if (n !== seq.current) return
      setHits(r)
      setIndex(0)
      setBusy(false)
    }, 150)
    return () => clearTimeout(t)
  }, [q])
  const open = (h: Hit) => {
    onClose()
    navigate(`/p/${h.id}`)
  }
  const snippet = (s: string) => s.split(/[«»]/).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))
  return (
    <Modal onClose={onClose}>
      <div className="search">
        <input
          autoFocus
          placeholder={workspace ? `Search ${workspace.name}` : 'Search pages and databases'}
          aria-label="Search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') (e.preventDefault(), setIndex((i) => Math.min(hits.length - 1, i + 1)))
            if (e.key === 'ArrowUp') (e.preventDefault(), setIndex((i) => Math.max(0, i - 1)))
            if (e.key === 'Enter' && hits[index]) open(hits[index])
          }}
        />
        <div className="search-results">
          {q.trim() && !busy && hits.length === 0 && <p className="muted pad">Nothing found for “{q}”.</p>}
          {!q.trim() && <p className="muted pad">Type to search titles and content.</p>}
          {hits.map((h, i) => (
            <button
              type="button"
              key={h.id}
              className={`search-hit ${i === index ? 'selected' : ''}`}
              onMouseEnter={() => setIndex(i)}
              onClick={() => open(h)}
            >
              <span className="search-icon">{pageIcon(h)}</span>
              <span className="grow">
                <span className="search-title">
                  {pageTitle(h)} {h.parentTitle != null && <span className="muted small">in {h.parentTitle || 'Untitled'}</span>}
                </span>
                {h.snippet && <span className="search-snippet">{snippet(h.snippet)}</span>}
              </span>
            </button>
          ))}
        </div>
      </div>
    </Modal>
  )
}
