// What someone sees through a shared link: the page, read only, with no sign-in.
import type { JSONContent } from '@tiptap/core'
import { useEffect, useState } from 'react'
import { get } from './api.ts'
import { DatabaseView } from './database/Database.tsx'
import { RowProperties } from './database/RowProperties.tsx'
import { StaticDoc } from './editor/Editor.tsx'
import { navigate, pageIcon, pageTitle } from './store.ts'

interface PublicPage {
  id: string
  rootId: string
  kind: 'page' | 'database'
  isRow: boolean
  parentId: string | null
  title: string
  icon: string | null
  cover: string | null
  fullWidth: boolean
  content?: JSONContent
  props: Record<string, unknown>
  children: Array<{ id: string; title: string; icon: string | null; kind: string }>
  database?: unknown
  parentDatabase?: unknown
}

export function PublicView({ publicId, pageId }: { publicId: string; pageId?: string }) {
  const [page, setPage] = useState<PublicPage | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    setPage(null)
    get<PublicPage>(`/public/${publicId}${pageId ? `/${pageId}` : ''}`).then(
      (p) => {
        setPage(p)
        document.title = pageTitle(p)
      },
      (e) => setError(e.message),
    )
  }, [publicId, pageId])
  if (error)
    return (
      <div className="empty-state">
        <h1>This page is not available</h1>
        <p className="muted">{error}</p>
      </div>
    )
  if (!page) return <div className="center-screen muted">Loading…</div>
  const link = (id: string) => (id === page.rootId ? `/s/${publicId}` : `/s/${publicId}/${id}`)
  const cover = page.cover ? (page.cover.startsWith('/') ? `${page.cover}?share=${publicId}` : page.cover) : null
  return (
    <div className="public">
      <header className="topbar">
        <div className="crumbs">
          {page.parentId && (
            <a
              href={link(page.parentId)}
              onClick={(e) => {
                e.preventDefault()
                navigate(link(page.parentId!))
              }}
            >
              ← Up
            </a>
          )}
          <span className="crumb current">
            {page.icon ?? ''} {pageTitle(page)}
          </span>
        </div>
        <span className="muted small">Shared with Dektiv Docs, read only</span>
      </header>
      <div className="page-scroll">
        {cover && (
          <div
            className={`cover ${cover.startsWith('/') ? '' : `cover-${cover}`}`}
            style={cover.startsWith('/') ? { backgroundImage: `url(${cover})` } : undefined}
          />
        )}
        <div className={`page-body ${page.fullWidth || page.kind === 'database' ? 'full' : ''}`}>
          <div className="page-head">
            {page.icon && <div className="page-icon static">{page.icon}</div>}
            <h1 className="page-title static">{pageTitle(page)}</h1>
          </div>
          {page.isRow && page.parentId && <RowProperties rowId={page.id} databaseId={page.parentId} readOnly share={publicId} />}
          {page.kind === 'database' ? (
            <DatabaseView id={page.id} readOnly share={publicId} />
          ) : (
            <StaticDoc content={page.content ?? { type: 'doc', content: [] }} pageId={page.id} share={publicId} />
          )}
          {page.kind === 'page' && page.children.length > 0 && (
            <section className="subpages">
              <h2>Sub pages</h2>
              {page.children.map((c) => (
                <a
                  key={c.id}
                  href={link(c.id)}
                  className="page-block-link"
                  onClick={(e) => {
                    e.preventDefault()
                    navigate(link(c.id))
                  }}
                >
                  <span>{pageIcon(c)}</span> <span className="page-block-title">{pageTitle(c)}</span>
                </a>
              ))}
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
