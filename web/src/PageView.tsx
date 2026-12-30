import type { Editor } from '@tiptap/react'
import { useEffect, useRef, useState } from 'react'
import type { Property } from '../../shared/database.ts'
import { del, get, patch, post, put, upload } from './api.ts'
import { CommentsPanel } from './Comments.tsx'
import { DatabaseView } from './database/Database.tsx'
import { RowProperties } from './database/RowProperties.tsx'
import { PageEditor, type CommentRequest } from './editor/Editor.tsx'
import { HistoryDialog } from './History.tsx'
import { createPage, PageMenu } from './Sidebar.tsx'
import { switchWorkspace, loadFavorites, navigate, pageIcon, pageTitle, useLive, useStore } from './store.ts'
import { anchorOf, EmojiPicker, guard, Icon, MenuDivider, MenuItem, Popover, PopoverButton, timeAgo, toast, type Anchor } from './ui.tsx'

export interface PageDetail {
  id: string
  workspaceId: string
  parentId: string | null
  kind: 'page' | 'database'
  isRow: boolean
  title: string
  icon: string | null
  cover: string | null
  props: Record<string, unknown>
  fullWidth: boolean
  locked: boolean
  isTemplate: boolean
  privateTo: string | null
  publicId: string | null
  updatedAt: string
  updatedBy: string | null
  inTrash: boolean
  deletedAt: string | null
  favorite: boolean
  ancestors: Array<{ id: string; title: string; icon: string | null; kind: string }>
  parentDatabase: { id: string; properties: Property[] } | null
}

export const COVERS = ['sunrise', 'ocean', 'forest', 'grape', 'slate', 'sand']

export function PageView({ id, peek, onClose }: { id: string; peek?: boolean; onClose?: () => void }) {
  const user = useStore((s) => s.user)!
  const members = useStore((s) => s.members)
  const tree = useStore((s) => s.tree)
  const [page, setPage] = useState<PageDetail | null>(null)
  const [missing, setMissing] = useState(false)
  const [comments, setComments] = useState(false)
  const [pending, setPending] = useState<CommentRequest | null>(null)
  const [history, setHistory] = useState(false)
  const [menu, setMenu] = useState<Anchor | null>(null)
  const editor = useRef<Editor | null>(null)

  useLive(
    'page',
    id,
    () =>
      get<PageDetail>(`/pages/${id}`).catch((e) => {
        if (e.status === 404) setMissing(true)
        throw e
      }),
    setPage,
    [id],
  )
  useEffect(() => {
    if (page && !peek) document.title = `${pageTitle(page)} · Slate`
  }, [page?.title, peek])
  // A link can open a page in another workspace. The sidebar follows it there.
  useEffect(() => {
    if (page && !peek) switchWorkspace(page.workspaceId)
  }, [page?.workspaceId, peek])

  // A click on commented text opens the comments.
  useEffect(() => {
    const click = (e: MouseEvent) => {
      if ((e.target as Element).closest?.('.comment-mark')) setComments(true)
    }
    document.addEventListener('click', click)
    return () => document.removeEventListener('click', click)
  }, [])

  if (missing)
    return (
      <div className="empty-state">
        <h1>This page does not exist</h1>
        <p className="muted">It may have been deleted for good, or it is private to someone else.</p>
        <button type="button" className="btn" onClick={() => (onClose ? onClose() : navigate('/'))}>
          {onClose ? 'Close' : 'Go home'}
        </button>
      </div>
    )
  if (!page) return <div className="page-loading" />

  const editable = !page.locked && !page.inTrash
  const save = (body: Record<string, unknown>) => guard(patch(`/pages/${id}`, body))
  const editedBy = members.find((m) => m.id === page.updatedBy)?.name
  const children = tree.filter((p) => p.parentId === id)

  return (
    <div className={`page ${peek ? 'peek' : ''}`}>
      <header className="topbar">
        <div className="crumbs">
          {peek && (
            <button type="button" className="btn ghost small" onClick={() => navigate(`/p/${id}`)} title="Open as a full page">
              <Icon name="expand" size={14} /> Open
            </button>
          )}
          {!peek &&
            page.ancestors.map((a) => (
              <span key={a.id} className="crumb">
                <a
                  href={`/p/${a.id}`}
                  onClick={(e) => {
                    e.preventDefault()
                    navigate(`/p/${a.id}`)
                  }}
                >
                  {a.icon ?? ''} {pageTitle(a)}
                </a>
                <span className="muted">/</span>
              </span>
            ))}
          {!peek && (
            <span className="crumb current">
              {page.icon ?? ''} {pageTitle(page)}
            </span>
          )}
          {page.privateTo && <span className="tag">Private</span>}
          {page.locked && <span className="tag">Locked</span>}
          {page.isTemplate && <span className="tag">Template</span>}
        </div>
        <div className="topbar-actions">
          <span className="muted small edited">
            Edited {timeAgo(page.updatedAt)}
            {editedBy ? ` by ${editedBy}` : ''}
          </span>
          <PopoverButton
            label={page.publicId ? 'Shared' : 'Share'}
            className={`btn ghost small ${page.publicId ? 'accent' : ''}`}
            align="end"
            width={340}
          >
            {() => <SharePanel page={page} />}
          </PopoverButton>
          <button type="button" className="btn ghost icon" title="Comments" aria-label="Comments" onClick={() => setComments((v) => !v)}>
            <Icon name="comment" />
          </button>
          {page.kind === 'page' && (
            <button
              type="button"
              className="btn ghost icon"
              title="Page history"
              aria-label="Page history"
              onClick={() => setHistory(true)}
            >
              <Icon name="clock" />
            </button>
          )}
          <button
            type="button"
            className={`btn ghost icon ${page.favorite ? 'accent' : ''}`}
            title={page.favorite ? 'Remove from favourites' : 'Add to favourites'}
            aria-label="Favourite"
            aria-pressed={page.favorite}
            onClick={async () => {
              await guard(put(`/pages/${id}/favorite`, { on: !page.favorite }))
              setPage({ ...page, favorite: !page.favorite })
              loadFavorites()
            }}
          >
            <Icon name="star" />
          </button>
          <button
            type="button"
            className="btn ghost icon"
            title="More"
            aria-label="More page actions"
            onClick={(e) => setMenu(anchorOf(e.currentTarget))}
          >
            <Icon name="more" />
          </button>
          {onClose && (
            <button type="button" className="btn ghost icon" title="Close" aria-label="Close" onClick={onClose}>
              <Icon name="close" />
            </button>
          )}
        </div>
      </header>
      {menu && (
        <PageMenu
          page={{ id, privateTo: page.privateTo, parentId: page.parentId, kind: page.kind }}
          anchor={menu}
          onClose={() => setMenu(null)}
          extra={
            <>
              <MenuDivider />
              <MenuItem icon="width" checked={page.fullWidth} onClick={() => (setMenu(null), save({ fullWidth: !page.fullWidth }))}>
                Full width
              </MenuItem>
              <MenuItem icon="lock" checked={page.locked} onClick={() => (setMenu(null), save({ locked: !page.locked }))}>
                Lock page
              </MenuItem>
              <MenuItem icon="template" checked={page.isTemplate} onClick={() => (setMenu(null), save({ isTemplate: !page.isTemplate }))}>
                Use as a template
              </MenuItem>
              <MenuDivider />
              {page.kind === 'page' && (
                <>
                  <MenuItem icon="download" onClick={() => (setMenu(null), location.assign(`/api/pages/${id}/export?format=md`))}>
                    Export as Markdown
                  </MenuItem>
                  <MenuItem icon="download" onClick={() => (setMenu(null), location.assign(`/api/pages/${id}/export?format=html`))}>
                    Export as HTML
                  </MenuItem>
                  <MenuItem icon="download" onClick={() => (setMenu(null), window.print())}>
                    Print or save as PDF
                  </MenuItem>
                </>
              )}
              {page.kind === 'database' && (
                <MenuItem icon="download" onClick={() => (setMenu(null), location.assign(`/api/pages/${id}/export?format=csv`))}>
                  Export as CSV
                </MenuItem>
              )}
              <MenuItem icon="download" onClick={() => (setMenu(null), location.assign(`/api/pages/${id}/export?format=zip`))}>
                Export with sub pages (zip)
              </MenuItem>
            </>
          }
        />
      )}

      <div className="page-scroll">
        {page.inTrash && (
          <div className="banner">
            <span>This page is in the trash.</span>
            {page.deletedAt && (
              <>
                <button type="button" className="btn small" onClick={() => guard(post(`/pages/${id}/restore`))}>
                  Restore
                </button>
                <button
                  type="button"
                  className="btn small danger"
                  onClick={async () => {
                    if (!confirm('Delete this page and everything under it for good? This cannot be undone.')) return
                    await guard(del(`/pages/${id}?forever=1`))
                    navigate('/trash')
                  }}
                >
                  Delete for good
                </button>
              </>
            )}
          </div>
        )}
        {page.cover && (
          <div
            className={`cover ${page.cover.startsWith('/') ? '' : `cover-${page.cover}`}`}
            style={page.cover.startsWith('/') ? { backgroundImage: `url(${page.cover})` } : undefined}
          >
            {editable && (
              <div className="cover-actions">
                <CoverButton id={id} label="Change cover" />
                <button type="button" className="btn small" onClick={() => save({ cover: null })}>
                  Remove
                </button>
              </div>
            )}
          </div>
        )}
        <div className={`page-body ${page.fullWidth || page.kind === 'database' ? 'full' : ''}`}>
          <div className="page-head">
            <div className={`page-head-tools ${page.icon ? 'has-icon' : ''}`}>
              {page.icon && !editable ? (
                <span className="page-icon">{page.icon}</span>
              ) : page.icon ? (
                <PopoverButton label={page.icon} className="page-icon" title="Change icon" width={320}>
                  {(close) => <EmojiPicker onPick={(icon) => (save({ icon }), close())} onRemove={() => (save({ icon: null }), close())} />}
                </PopoverButton>
              ) : (
                editable && (
                  <PopoverButton label="Add icon" className="btn ghost small hover-tool" width={320}>
                    {(close) => <EmojiPicker onPick={(icon) => (save({ icon }), close())} />}
                  </PopoverButton>
                )
              )}
              {!page.cover && editable && <CoverButton id={id} label="Add cover" ghost />}
            </div>
            <TitleInput
              key={id}
              value={page.title}
              disabled={!editable}
              onChange={(title) => save({ title })}
              onEnter={() => editor.current?.commands.focus('start')}
            />
          </div>
          {page.isRow && page.parentDatabase && <RowProperties rowId={id} databaseId={page.parentDatabase.id} readOnly={!editable} />}
          {page.kind === 'database' ? (
            <DatabaseView id={id} readOnly={page.inTrash} />
          ) : (
            <PageEditor
              key={id}
              pageId={id}
              user={user}
              editable={editable}
              onReady={(e) => (editor.current = e)}
              onComment={(r) => {
                setPending(r)
                setComments(true)
              }}
            />
          )}
          {page.kind === 'page' && children.length > 0 && (
            <section className="subpages" aria-label="Sub pages">
              <h2>Sub pages</h2>
              {children.map((c) => (
                <a
                  key={c.id}
                  href={`/p/${c.id}`}
                  className="page-block-link"
                  onClick={(e) => {
                    e.preventDefault()
                    navigate(`/p/${c.id}`)
                  }}
                >
                  <span>{pageIcon(c)}</span> <span className="page-block-title">{pageTitle(c)}</span>
                </a>
              ))}
            </section>
          )}
          {page.kind === 'page' && editable && !page.isRow && (
            <button type="button" className="btn ghost small add-subpage" onClick={() => createPage({ parentId: id })}>
              <Icon name="plus" size={14} /> Add a sub page
            </button>
          )}
        </div>
      </div>
      {comments && (
        <CommentsPanel
          pageId={id}
          pending={pending}
          clearPending={() => setPending(null)}
          onClose={() => setComments(false)}
          editor={editor.current}
        />
      )}
      {history && <HistoryDialog pageId={id} onClose={() => setHistory(false)} />}
    </div>
  )
}

function TitleInput({
  value,
  onChange,
  disabled,
  onEnter,
}: {
  value: string
  onChange: (v: string) => void
  disabled: boolean
  onEnter: () => void
}) {
  const [text, setText] = useState(value)
  const ref = useRef<HTMLTextAreaElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const focused = useRef(false)
  // Someone else's rename shows up unless you are typing in the title yourself.
  useEffect(() => {
    if (!focused.current) setText(value)
  }, [value])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = '0'
    el.style.height = `${el.scrollHeight}px`
  }, [text])
  useEffect(() => {
    if (!value && !disabled) ref.current?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return (
    <textarea
      ref={ref}
      className="page-title"
      rows={1}
      placeholder="Untitled"
      aria-label="Page title"
      value={text}
      readOnly={disabled}
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false
        clearTimeout(timer.current)
        if (text !== value) onChange(text)
      }}
      onChange={(e) => {
        const v = e.target.value.replace(/\n/g, ' ')
        setText(v)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => onChange(v), 500)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          onEnter()
        }
      }}
    />
  )
}

function CoverButton({ id, label, ghost }: { id: string; label: string; ghost?: boolean }) {
  return (
    <PopoverButton label={label} className={`btn small ${ghost ? 'ghost hover-tool' : ''}`} width={280}>
      {(close) => (
        <div className="cover-picker">
          <div className="cover-grid">
            {COVERS.map((c) => (
              <button
                type="button"
                key={c}
                className={`cover-swatch cover-${c}`}
                aria-label={`${c} cover`}
                onClick={() => (guard(patch(`/pages/${id}`, { cover: c })), close())}
              />
            ))}
          </div>
          <label className="btn small">
            Upload a picture
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              hidden
              onChange={async (e) => {
                const file = e.target.files?.[0]
                if (!file) return
                const f = await guard(upload(file, id))
                if (f) await guard(patch(`/pages/${id}`, { cover: f.url }))
                close()
              }}
            />
          </label>
        </div>
      )}
    </PopoverButton>
  )
}

function SharePanel({ page }: { page: PageDetail }) {
  const [publicId, setPublicId] = useState(page.publicId)
  const link = publicId ? `${location.origin}/s/${publicId}` : ''
  return (
    <div className="share-panel">
      <div className="menu-heading">Who can see this page</div>
      <p className="small">
        {page.privateTo ? 'Only you. It is in your Private section.' : 'Everyone in this workspace can see and edit it.'}
      </p>
      {!page.privateTo && (
        <>
          <label className="switch-row">
            <span>
              Share with a public link
              <span className="muted small block">Anyone with the link can read this page and its sub pages. They cannot edit.</span>
            </span>
            <input
              type="checkbox"
              role="switch"
              checked={!!publicId}
              onChange={async (e) => {
                const r = await guard(put(`/pages/${page.id}/public`, { on: e.target.checked }))
                if (r) setPublicId(r.publicId)
              }}
            />
          </label>
          {publicId && (
            <div className="copy-row">
              <input readOnly value={link} aria-label="Public link" onFocus={(e) => e.target.select()} />
              <button
                type="button"
                className="btn small"
                onClick={async () => {
                  await navigator.clipboard.writeText(link)
                  toast('Link copied')
                }}
              >
                Copy
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
