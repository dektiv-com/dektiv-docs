import { useEffect, useState } from 'react'
import { SignIn, Setup, Invite } from './Auth.tsx'
import { Home } from './Home.tsx'
import { PageView } from './PageView.tsx'
import { PublicView } from './PublicView.tsx'
import { SearchDialog } from './Search.tsx'
import { Settings } from './Settings.tsx'
import { Sidebar } from './Sidebar.tsx'
import { boot, navigate, setState, usePath, useStore } from './store.ts'
import { Trash } from './Trash.tsx'
import { Icon, Toasts } from './ui.tsx'

export function App() {
  const ready = useStore((s) => s.ready)
  const user = useStore((s) => s.user)
  const setupNeeded = useStore((s) => s.setupNeeded)
  const path = usePath()
  const pathname = path.split('?')[0]
  const isPublic = pathname.startsWith('/s/')

  useEffect(() => {
    if (!isPublic) boot().catch(() => setState({ ready: true }))
  }, [isPublic])

  if (isPublic) {
    const [, , publicId, pageId] = pathname.split('/')
    return (
      <>
        <PublicView publicId={publicId} pageId={pageId} />
        <Toasts />
      </>
    )
  }
  if (!ready) return <div className="center-screen muted">Loading…</div>
  let body
  if (pathname.startsWith('/invite/')) body = <Invite token={pathname.slice('/invite/'.length)} />
  else if (setupNeeded) body = <Setup />
  else if (!user) body = <SignIn />
  else body = <Shell pathname={pathname} />
  return (
    <>
      {body}
      <Toasts />
    </>
  )
}

function Shell({ pathname }: { pathname: string }) {
  const [search, setSearch] = useState(false)
  const sidebarOpen = useStore((s) => s.sidebarOpen)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearch(true)
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])
  // After sign-in, go back to where an app's connect request was heading.
  useEffect(() => {
    if (pathname === '/sign-in') {
      const next = new URLSearchParams(location.search).get('next')
      if (next && next.startsWith('/') && !next.startsWith('//')) location.assign(next)
      else navigate('/', { replace: true })
    }
  }, [pathname])

  let main
  if (pathname.startsWith('/p/')) main = <PageView key={pathname} id={pathname.slice(3)} />
  else if (pathname === '/trash') main = <Trash />
  else if (pathname.startsWith('/settings')) main = <Settings section={pathname.split('/')[2] ?? 'account'} />
  else main = <Home />

  return (
    <div className={`shell ${sidebarOpen ? 'sidebar-open' : ''}`}>
      <Sidebar onSearch={() => setSearch(true)} />
      <div className="sidebar-scrim" onClick={() => setState({ sidebarOpen: false })} />
      <main className="main">
        <button
          type="button"
          className="btn ghost icon mobile-menu"
          onClick={() => setState({ sidebarOpen: true })}
          aria-label="Open the page list"
        >
          <Icon name="menu" size={18} />
        </button>
        {main}
      </main>
      {search && <SearchDialog onClose={() => setSearch(false)} />}
    </div>
  )
}
