// Live editing. Each page's content is a Yjs document, synced over a WebSocket by Hocuspocus.
// Postgres keeps the Yjs state plus a JSON copy and a plain text copy for reading and search.
import { Hocuspocus } from '@hocuspocus/server'
import type { JSONContent } from '@tiptap/core'
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap'
import * as Y from 'yjs'
import type { Db } from './db.ts'
import type { Hub, User } from './context.ts'
import { docToText, EMPTY_DOC, schema } from './content.ts'
import { newId } from './ids.ts'

const FRAGMENT = 'default'
// A new history entry is kept when the last one is older than this.
const VERSION_GAP_MINUTES = 10
const VERSIONS_KEPT = 100

export interface CollabContext {
  user?: User
}

export class Collab {
  readonly server: Hocuspocus<CollabContext>

  constructor(
    private db: Db,
    private hub: Hub,
    access: (user: User, pageId: string) => Promise<'edit' | 'read' | 'none'>,
  ) {
    this.server = new Hocuspocus<CollabContext>({
      debounce: 1500,
      maxDebounce: 8000,
      quiet: true,
      onAuthenticate: async ({ context, documentName, connectionConfig }) => {
        const may = context.user ? await access(context.user, documentName) : 'none'
        if (may === 'none') throw new Error('Not allowed')
        // A locked page can be watched but not changed.
        if (may === 'read') connectionConfig.readOnly = true
      },
      onLoadDocument: async ({ document, documentName }) => {
        const r = await this.db.query('select ydoc, content from pages where id = $1', [documentName])
        const row = r.rows[0]
        if (!row) throw new Error('No such page')
        if (row.ydoc) Y.applyUpdate(document, row.ydoc)
        else if (row.content) prosemirrorJSONToYXmlFragment(schema, row.content, document.getXmlFragment(FRAGMENT))
        return document
      },
      onStoreDocument: async ({ document, documentName, lastContext }) => {
        await this.store(documentName, document, lastContext?.user?.id ?? null)
      },
    })
  }

  private async store(pageId: string, document: Y.Doc, userId: string | null) {
    const content = yXmlFragmentToProsemirrorJSON(document.getXmlFragment(FRAGMENT)) as JSONContent
    const state = Buffer.from(Y.encodeStateAsUpdate(document))
    const r = await this.db.query(
      `update pages set ydoc = $2, content = $3, content_text = $4, updated_at = now(), updated_by = coalesce($5, updated_by)
       where id = $1 returning title, parent_id, is_row`,
      [pageId, state, JSON.stringify(content), docToText(content), userId],
    )
    if (!r.rows[0]) return
    await this.snapshot(pageId, r.rows[0].title, content, userId)
    this.hub.emit({ type: 'page', id: pageId })
    if (r.rows[0].is_row) this.hub.emit({ type: 'database', id: r.rows[0].parent_id })
  }

  private async snapshot(pageId: string, title: string, content: JSONContent, userId: string | null) {
    const last = await this.db.query(
      `select created_at > now() - $2 * interval '1 minute' as recent from page_versions
       where page_id = $1 order by created_at desc limit 1`,
      [pageId, VERSION_GAP_MINUTES],
    )
    if (last.rows[0]?.recent) return
    await this.db.query('insert into page_versions (id, page_id, title, content, created_by) values ($1, $2, $3, $4, $5)', [
      newId(),
      pageId,
      title,
      JSON.stringify(content),
      userId,
    ])
    await this.db.query(
      `delete from page_versions where page_id = $1 and id not in
       (select id from page_versions where page_id = $1 order by created_at desc limit $2)`,
      [pageId, VERSIONS_KEPT],
    )
  }

  // The content as it is right now, including edits not yet written to Postgres.
  async getContent(pageId: string): Promise<JSONContent> {
    const live = this.server.documents.get(pageId)
    if (live) return yXmlFragmentToProsemirrorJSON(live.getXmlFragment(FRAGMENT)) as JSONContent
    const r = await this.db.query('select content from pages where id = $1', [pageId])
    return (r.rows[0]?.content as JSONContent | null) ?? EMPTY_DOC
  }

  // Replaces the content. People with the page open see the change arrive like any other edit.
  async setContent(pageId: string, content: JSONContent, user: User | null) {
    schema.nodeFromJSON(content).check()
    const conn = await this.server.openDirectConnection(pageId, { user: user ?? undefined })
    try {
      await conn.transact((doc) => {
        prosemirrorJSONToYXmlFragment(schema, content, doc.getXmlFragment(FRAGMENT))
      })
      if (conn.document) await this.store(pageId, conn.document, user?.id ?? null)
    } finally {
      await conn.disconnect()
    }
  }

  // Locking a page stops the editors that have it open from changing it, and unlocking lets them again.
  // Everyone connected passed the same check, so they all change together.
  setLocked(pageId: string, locked: boolean) {
    for (const connection of this.server.documents.get(pageId)?.getConnections() ?? []) connection.readOnly = locked
  }

  async close() {
    await this.server.flushPendingStores?.()
  }
}
