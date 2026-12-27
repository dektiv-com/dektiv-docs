import { useMemo, useRef, useState } from 'react'
import { del, post, put } from './api.ts'
import { ImportDialog } from './Import.tsx'
import {
  currentWorkspace,
  getState,
  loadFavorites,
  loadWorkspaces,
  navigate,
  pageIcon,
  pageTitle,
  switchWorkspace,
  usePath,
  useStore,
  type PageSummary,
  type Workspace,
} from './store.ts'
import { anchorOf, guard, Icon, MenuDivider, MenuItem, Popover, toast, type Anchor } from './ui.tsx'

const EXPANDED_KEY = 'slate.expanded'
const readExpanded = (): Set<string> => {
  try {
    return new Set(JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? '[]'))
  } catch {
    return new Set()
  }
}

export async function createPage(input: {
  parentId?: string | null
  private?: boolean
  kind?: 'page' | 'database'
  title?: string
  templateId?: string
}) {
  // A top-level page goes in the workspace on screen. A sub page goes where its parent is.
  const r = await guard(post('/pages', input.parentId ? input : { ...input, workspaceId: getState().workspaceId }))
  if (r) navigate(`/p/${r.id}`)
  return r?.id as string | undefined
}

// The square beside a workspace name: its emoji, or the first letter of its name.
// Each workspace keeps one of these colours, picked from its id, so two with the same first letter look different.
const TILE_COLORS = ['#334155', '#3f5f8a', '#3d7a6c', '#8a5a44', '#6b5b95', '#8c6a1f']
export function WorkspaceTile({ workspace, size = 22 }: { workspace: Pick<Workspace, 'id' | 'name' | 'icon'>; size?: number }) {
  const background = TILE_COLORS[parseInt(workspace.id.slice(-4), 16) % TILE_COLORS.length] ?? TILE_COLORS[0]
  return (
    <span className="workspace-tile" style={{ width: size, height: size, fontSize: size * 0.55, background }} aria-hidden="true">
      {workspace.icon || workspace.name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  )
}

export async function newWorkspace() {
  const name = prompt('Name of the new workspace')?.trim()
  if (!name) return
  const r = await guard(post('/workspaces', { name }))
  if (!r) return
  await loadWorkspaces()
  await switchWorkspace(r.id)
  navigate('/')
}

export function Sidebar({ onSearch }: { onSearch: () => void }) {
  const tree = useStore((s) => s.tree)
  const workspaces = useStore((s) => s.workspaces)
  const workspace = useStore(currentWorkspace)
  const user = useStore((s) => s.user)!
  const favorites = useStore((s) => s.favorites)
  const path = usePath()
  const currentId = path.startsWith('/p/') ? path.slice(3).split('?')[0] : null
  const [expanded, setExpanded] = useState(readExpanded)
  const [importing, setImporting] = useState<{ private: boolean } | null>(null)
  const [userMenu, setUserMenu] = useState<Anchor | null>(null)

  const children = useMemo(() => {
    const m = new Map<string | null, PageSummary[]>()
    for (const p of tree) {
      const list = m.get(p.parentId) ?? []
      list.push(p)
      m.set(p.parentId, list)
    }
    return m
  }, [tree])

  const toggle = (id: string, open?: boolean) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (open ?? !next.has(id)) next.add(id)
      else next.delete(id)
      localStorage.setItem(EXPANDED_KEY, JSON.stringify([...next]))
      return next
    })

  // The pages above the open page are opened so it can be seen in the list.
  const trail = useMemo(() => {
    const ids = new Set<string>()
    let p = tree.find((x) => x.id === currentId)
    while (p?.parentId) {
      ids.add(p.parentId)
      p = tree.find((x) => x.id === p!.parentId)
    }
    return ids
  }, [tree, currentId])

  const roots = children.get(null) ?? []
  const shared = roots.filter((p) => !p.privateTo)
  const mine = roots.filter((p) => p.privateTo)

  const section = (label: string, list: PageSummary[], isPrivate: boolean) => (
    <div className="side-section" onDragOver={(e) => e.preventDefault()} onDrop={(e) => dropOnSection(e, isPrivate)}>
      <div className="side-heading">
        <span>{label}</span>
        <button
          type="button"
          className="btn ghost icon tiny"
          title={`New page in ${label}`}
          aria-label={`New page in ${label}`}
          onClick={() => createPage({ private: isPrivate })}
        >
          <Icon name="plus" size={14} />
        </button>
      </div>
      {list.map((p) => (
        <TreeItem
          key={p.id}
          page={p}
          depth={0}
          childrenOf={children}
          expanded={expanded}
          trail={trail}
          toggle={toggle}
          currentId={currentId}
        />
      ))}
      {!list.length && (
        <div className="side-empty">
          {isPrivate ? 'Pages only you can see.' : 'No pages yet. Everyone in this workspace sees pages here.'}
        </div>
      )}
    </div>
  )

  return (
    <nav className="sidebar" aria-label="Pages">
      <button
        type="button"
        className="workspace"
        aria-label={`Workspace: ${workspace?.name ?? 'none'}. Switch workspace or open settings`}
        onClick={(e) => setUserMenu(anchorOf(e.currentTarget))}
      >
        {workspace ? <WorkspaceTile workspace={workspace} /> : <img src="/favicon.svg" alt="" width="22" height="22" />}
        <span className="grow workspace-name">{workspace?.name ?? 'Slate'}</span>
        <Icon name="down" size={14} />
      </button>
      {userMenu && (
        <Popover anchor={userMenu} onClose={() => setUserMenu(null)} width={260}>
          <div className="menu-heading">Workspaces</div>
          {workspaces.map((w) => (
            <button
              type="button"
              key={w.id}
              className={`menu-item workspace-item ${w.id === workspace?.id ? 'current' : ''}`}
              aria-current={w.id === workspace?.id ? 'true' : undefined}
              onClick={async () => {
                setUserMenu(null)
                await switchWorkspace(w.id)
                navigate('/')
              }}
            >
              <WorkspaceTile workspace={w} size={20} />
              <span className="grow workspace-name">{w.name}</span>
              {w.id === workspace?.id && <Icon name="check" size={14} />}
            </button>
          ))}
          {user.role === 'owner' && (
            <>
              <MenuItem icon="plus" onClick={() => (setUserMenu(null), newWorkspace())}>
                New workspace
              </MenuItem>
              <MenuItem icon="settings" onClick={() => (setUserMenu(null), navigate('/settings/workspaces'))}>
                Manage workspaces
              </MenuItem>
            </>
          )}
          <MenuDivider />
          <div className="menu-heading">{user.email}</div>
          <MenuItem icon="settings" onClick={() => (setUserMenu(null), navigate('/settings/account'))}>
            Settings
          </MenuItem>
          <MenuItem icon="users" onClick={() => (setUserMenu(null), navigate('/settings/members'))}>
            Members
          </MenuItem>
          <MenuItem icon="plug" onClick={() => (setUserMenu(null), navigate('/settings/connections'))}>
            Connect AI apps
          </MenuItem>
          <MenuDivider />
          <MenuItem
            onClick={async () => {
              await post('/auth/sign-out')
              location.assign('/')
            }}
          >
            Sign out
          </MenuItem>
        </Popover>
      )}
      <div className="side-actions">
        <button type="button" className="side-row" onClick={onSearch}>
          <Icon name="search" /> <span className="grow">Search</span> <kbd>Ctrl K</kbd>
        </button>
        <button type="button" className={`side-row ${path === '/' ? 'active' : ''}`} onClick={() => navigate('/')}>
          <Icon name="home" /> Home
        </button>
      </div>
      <div className="side-scroll">
        {favorites.length > 0 && (
          <div className="side-section">
            <div className="side-heading">
              <span>Favourites</span>
            </div>
            {favorites.map((f) => (
              <button
                type="button"
                key={f.id}
                className={`side-row tree-row ${currentId === f.id ? 'active' : ''}`}
                onClick={() => navigate(`/p/${f.id}`)}
              >
                <span className="tree-icon">{pageIcon(f)}</span>
                <span className="tree-title">{pageTitle(f)}</span>
              </button>
            ))}
          </div>
        )}
        {section('Shared', shared, false)}
        {section('Private', mine, true)}
      </div>
      <div className="side-actions bottom">
        <button type="button" className="side-row" onClick={() => setImporting({ private: false })}>
          <Icon name="upload" /> Import
        </button>
        <button type="button" className={`side-row ${path === '/trash' ? 'active' : ''}`} onClick={() => navigate('/trash')}>
          <Icon name="trash" /> Trash
        </button>
      </div>
      {importing && <ImportDialog onClose={() => setImporting(null)} />}
    </nav>
  )
}

function dropOnSection(e: React.DragEvent, isPrivate: boolean) {
  const id = e.dataTransfer.getData('application/x-slate-page')
  if (!id || (e.target as Element).closest('.tree-row')) return
  e.preventDefault()
  guard(post(`/pages/${id}/move`, { parentId: null, private: isPrivate }))
}

type DropZone = 'before' | 'inside' | 'after' | null

function TreeItem({
  page,
  depth,
  childrenOf,
  expanded,
  trail,
  toggle,
  currentId,
}: {
  page: PageSummary
  depth: number
  childrenOf: Map<string | null, PageSummary[]>
  expanded: Set<string>
  trail: Set<string>
  toggle: (id: string, open?: boolean) => void
  currentId: string | null
}) {
  const kids = childrenOf.get(page.id) ?? []
  const open = expanded.has(page.id) || (trail.has(page.id) && !expanded.has(`closed:${page.id}`))
  const [menu, setMenu] = useState<Anchor | null>(null)
  const [zone, setZone] = useState<DropZone>(null)
  const row = useRef<HTMLDivElement>(null)

  const zoneOf = (e: React.DragEvent): DropZone => {
    const r = row.current!.getBoundingClientRect()
    const y = (e.clientY - r.top) / r.height
    return y < 0.28 ? 'before' : y > 0.72 ? 'after' : 'inside'
  }
  const onDrop = (e: React.DragEvent) => {
    const id = e.dataTransfer.getData('application/x-slate-page')
    const z = zoneOf(e)
    setZone(null)
    if (!id || id === page.id) return
    e.preventDefault()
    e.stopPropagation()
    if (z === 'inside') {
      toggle(page.id, true)
      guard(post(`/pages/${id}/move`, { parentId: page.id }))
    } else
      guard(
        post(`/pages/${id}/move`, {
          parentId: page.parentId,
          [z === 'before' ? 'beforeId' : 'afterId']: page.id,
          private: !!page.privateTo,
        }),
      )
  }

  return (
    <>
      <div
        ref={row}
        className={`side-row tree-row ${currentId === page.id ? 'active' : ''} ${zone ? `drop-${zone}` : ''}`}
        style={{ paddingLeft: 6 + depth * 14 }}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData('application/x-slate-page', page.id)
          e.dataTransfer.effectAllowed = 'move'
        }}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('application/x-slate-page')) return
          e.preventDefault()
          setZone(zoneOf(e))
        }}
        onDragLeave={() => setZone(null)}
        onDrop={onDrop}
      >
        <button
          type="button"
          className={`tree-toggle ${open ? 'open' : ''}`}
          aria-label={open ? 'Hide sub pages' : 'Show sub pages'}
          aria-expanded={open}
          onClick={() => {
            if (open && trail.has(page.id)) toggle(`closed:${page.id}`, true)
            else toggle(`closed:${page.id}`, false)
            toggle(page.id, !open)
          }}
        >
          <Icon name="chevron" size={12} />
        </button>
        <a
          className="tree-link"
          href={`/p/${page.id}`}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey) return
            e.preventDefault()
            navigate(`/p/${page.id}`)
          }}
          draggable={false}
        >
          <span className="tree-icon">{pageIcon(page)}</span>
          <span className="tree-title">{pageTitle(page)}</span>
        </a>
        <span className="tree-actions">
          <button
            type="button"
            className="btn ghost icon tiny"
            aria-label="Page actions"
            title="Page actions"
            onClick={(e) => setMenu(anchorOf(e.currentTarget))}
          >
            <Icon name="more" size={14} />
          </button>
          {page.kind === 'page' && (
            <button
              type="button"
              className="btn ghost icon tiny"
              aria-label="Add a sub page"
              title="Add a sub page"
              onClick={() => {
                toggle(page.id, true)
                createPage({ parentId: page.id })
              }}
            >
              <Icon name="plus" size={14} />
            </button>
          )}
        </span>
      </div>
      {menu && <PageMenu page={page} anchor={menu} onClose={() => setMenu(null)} />}
      {open &&
        (kids.length ? (
          kids.map((k) => (
            <TreeItem
              key={k.id}
              page={k}
              depth={depth + 1}
              childrenOf={childrenOf}
              expanded={expanded}
              trail={trail}
              toggle={toggle}
              currentId={currentId}
            />
          ))
        ) : (
          <div className="side-empty" style={{ paddingLeft: 28 + depth * 14 }}>
            {page.kind === 'database' ? 'Rows are shown in the database.' : 'No sub pages'}
          </div>
        ))}
    </>
  )
}

export function PageMenu({
  page,
  anchor,
  onClose,
  extra,
}: {
  page: Pick<PageSummary, 'id' | 'privateTo' | 'parentId' | 'kind'>
  anchor: Anchor
  onClose: () => void
  extra?: React.ReactNode
}) {
  const isFav = getState().favorites.some((f) => f.id === page.id)
  const others = getState().workspaces.filter((w) => w.id !== getState().workspaceId)
  const act = (fn: () => Promise<unknown>) => async () => {
    onClose()
    await guard(fn())
  }
  return (
    <Popover anchor={anchor} onClose={onClose} width={230}>
      <MenuItem icon="star" onClick={act(async () => (await put(`/pages/${page.id}/favorite`, { on: !isFav }), loadFavorites()))}>
        {isFav ? 'Remove from favourites' : 'Add to favourites'}
      </MenuItem>
      <MenuItem
        icon="link"
        onClick={act(async () => {
          await navigator.clipboard.writeText(`${location.origin}/p/${page.id}`)
          toast('Link copied')
        })}
      >
        Copy link
      </MenuItem>
      <MenuItem
        icon="duplicate"
        onClick={act(async () => {
          const r = await post(`/pages/${page.id}/duplicate`)
          navigate(`/p/${r.id}`)
        })}
      >
        Duplicate
      </MenuItem>
      {!page.parentId && (
        <MenuItem icon="lock" onClick={act(() => post(`/pages/${page.id}/move`, { parentId: null, private: !page.privateTo }))}>
          {page.privateTo ? 'Move to Shared' : 'Move to Private'}
        </MenuItem>
      )}
      {page.parentId && (
        <MenuItem icon="move" onClick={act(() => post(`/pages/${page.id}/move`, { parentId: null, private: !!page.privateTo }))}>
          Move to the top level
        </MenuItem>
      )}
      {others.map((w) => (
        <MenuItem
          key={w.id}
          icon="move"
          onClick={act(async () => {
            await post(`/pages/${page.id}/move`, { workspaceId: w.id })
            toast(`Moved to ${w.name}`)
            if (location.pathname === `/p/${page.id}`) navigate('/')
          })}
        >
          Move to {w.name}
        </MenuItem>
      ))}
      {extra}
      <MenuDivider />
      <MenuItem
        icon="trash"
        danger
        onClick={act(async () => {
          await del(`/pages/${page.id}`)
          toast('Moved to the trash')
          if (location.pathname === `/p/${page.id}`) navigate('/')
        })}
      >
        Move to trash
      </MenuItem>
    </Popover>
  )
}
