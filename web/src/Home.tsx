import { useEffect, useState } from 'react'
import { get } from './api.ts'
import { createPage } from './Sidebar.tsx'
import { currentWorkspace, navigate, pageIcon, pageTitle, useStore } from './store.ts'
import { Icon, timeAgo } from './ui.tsx'

interface HomeData {
  favorites: Array<{ id: string; title: string; icon: string | null; kind: string }>
  recent: Array<{ id: string; title: string; icon: string | null; kind: string; visited_at: string }>
  templates: Array<{ id: string; title: string; icon: string | null; kind: string }>
}

export function Home() {
  const user = useStore((s) => s.user)!
  const tree = useStore((s) => s.tree)
  const workspace = useStore(currentWorkspace)
  const [data, setData] = useState<HomeData | null>(null)
  useEffect(() => {
    document.title = workspace ? `${workspace.name} · Slate` : 'Slate'
    setData(null)
    if (workspace) get<HomeData>(`/home?workspace=${workspace.id}`).then(setData)
  }, [tree, workspace?.id, workspace?.name])
  if (!workspace)
    return (
      <div className="page-scroll">
        <div className="page-body home">
          <h1>No workspace yet</h1>
          <p className="muted">
            {user.role === 'owner'
              ? 'Make a workspace under Settings, Workspaces.'
              : 'You are not in a workspace yet. Ask an owner to add you to one.'}
          </p>
        </div>
      </div>
    )
  const hour = new Date().getHours()
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const card = (p: { id: string; title: string; icon: string | null; kind: string }, sub?: string) => (
    <button type="button" key={p.id} className="home-card" onClick={() => navigate(`/p/${p.id}`)}>
      <span className="home-card-icon">{pageIcon(p)}</span>
      <span className="home-card-title">{pageTitle(p)}</span>
      {sub && <span className="muted small">{sub}</span>}
    </button>
  )
  return (
    <div className="page-scroll">
      <div className="page-body home">
        <p className="home-workspace muted small">{workspace.name}</p>
        <h1>
          {greeting}, {user.name.split(' ')[0]}
        </h1>
        <div className="home-actions">
          <button type="button" className="btn primary" onClick={() => createPage({})}>
            <Icon name="plus" /> New page
          </button>
          <button type="button" className="btn" onClick={() => createPage({ kind: 'database' })}>
            <Icon name="table" /> New database
          </button>
        </div>
        {data && data.recent.length > 0 && (
          <section>
            <h2>Recently opened</h2>
            <div className="home-grid">{data.recent.map((p) => card(p, timeAgo(p.visited_at)))}</div>
          </section>
        )}
        {data && data.templates.length > 0 && (
          <section>
            <h2>Templates</h2>
            <p className="muted small">Start a new page from a copy of one of these.</p>
            <div className="home-grid">
              {data.templates.map((p) => (
                <button
                  type="button"
                  key={p.id}
                  className="home-card"
                  onClick={() => createPage({ templateId: p.id, title: pageTitle(p) })}
                >
                  <span className="home-card-icon">{pageIcon(p)}</span>
                  <span className="home-card-title">{pageTitle(p)}</span>
                  <span className="muted small">Use template</span>
                </button>
              ))}
            </div>
          </section>
        )}
        {data && data.recent.length === 0 && (
          <section className="muted">
            <p>This workspace is empty. Make a page, or bring content in with Import in the sidebar.</p>
          </section>
        )}
      </div>
    </div>
  )
}
