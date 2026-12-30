// Pages: the tree, page details, moving, trash, copies, favourites, search, history and sharing.
// The REST routes and the MCP tools both call these functions. Who may see a page is decided in access.ts.
import type { JSONContent } from '@tiptap/core'
import type { Ctx, User } from './context.ts'
import type { Queryable } from './db.ts'
import { tx } from './db.ts'
import { badRequest, forbidden, HttpError, notFound } from './errors.ts'
import { newId } from './ids.ts'
import { changeContent, docToText, EMPTY_DOC, schema, type ContentChange } from './content.ts'
import { ancestors, loadPage, placeUnder, visible, visitorFor } from './access.ts'
import { assertAccess, workspaceFor } from './workspaces.ts'

export { ancestors, loadPage }

export interface PageSummary {
  id: string
  workspaceId: string
  parentId: string | null
  kind: 'page' | 'database'
  isRow: boolean
  title: string
  icon: string | null
  position: number
  privateTo: string | null
  isPublic: boolean
  isTemplate: boolean
}

const SUMMARY = `id, workspace_id, parent_id, kind, is_row, title, icon, position, private_to, public_id is not null as is_public, is_template`
const summary = (r: Record<string, any>): PageSummary => ({
  id: r.id,
  workspaceId: r.workspace_id,
  parentId: r.parent_id,
  kind: r.kind,
  isRow: r.is_row,
  title: r.title,
  icon: r.icon,
  position: r.position,
  privateTo: r.private_to,
  isPublic: r.is_public,
  isTemplate: r.is_template,
})

// The workspaces a list covers: the one asked for, or every workspace the user may open.
function scope(user: User, workspaceId?: string | null): string[] {
  if (!workspaceId) return user.workspaces
  assertAccess(user, workspaceId)
  return [workspaceId]
}

export async function listTree(ctx: Ctx, user: User, workspaceId?: string | null): Promise<PageSummary[]> {
  const r = await ctx.db.query(
    `with recursive t as (
       select * from pages where parent_id is null and deleted_at is null and ${visible()}
       union all
       select p.* from pages p join t on p.parent_id = t.id where p.deleted_at is null and not p.is_row
     )
     select ${SUMMARY} from t order by position, created_at`,
    [user.id, scope(user, workspaceId)],
  )
  return r.rows.map(summary)
}

// A locked page keeps its title, icon, cover, content and, for a database row, its property values until
// someone unlocks it. The web app, the API and the MCP tools all come through here.
export function assertUnlocked(p: { locked: boolean }) {
  if (p.locked) throw new HttpError(423, 'This page is locked. Unlock it in the page menu (Lock page) before changing it.')
}

// Changes a page's content the way a tool asks: all of it, an addition at the end, or exact pieces.
export async function changePageContent(ctx: Ctx, user: User, id: string, change: ContentChange) {
  const p = await loadPage(ctx.db, user, id)
  if (p.kind === 'database')
    throw badRequest('A database has no Markdown content. Change it with update_database, create_rows and update_rows.')
  assertUnlocked(p)
  await ctx.collab.setContent(id, changeContent(await ctx.collab.getContent(id), change), user)
}

export async function getPage(ctx: Ctx, user: User, id: string) {
  const p = await loadPage(ctx.db, user, id)
  const up = await ancestors(ctx.db, id)
  const fav = await ctx.db.query('select 1 from favorites where user_id = $1 and page_id = $2', [user.id, id])
  await ctx.db.query(
    `insert into page_visits (user_id, page_id) values ($1, $2)
     on conflict (user_id, page_id) do update set visited_at = now()`,
    [user.id, id],
  )
  let parentDatabase = null
  if (p.is_row && p.parent_id) {
    const d = await ctx.db.query('select properties from databases where page_id = $1', [p.parent_id])
    if (d.rows[0]) parentDatabase = { id: p.parent_id, properties: d.rows[0].properties }
  }
  return {
    id: p.id,
    workspaceId: p.workspace_id,
    parentId: p.parent_id,
    kind: p.kind,
    isRow: p.is_row,
    title: p.title,
    icon: p.icon,
    cover: p.cover,
    props: p.props,
    fullWidth: p.full_width,
    locked: p.locked,
    isTemplate: p.is_template,
    privateTo: p.private_to,
    publicId: p.public_id,
    createdBy: p.created_by,
    createdAt: p.created_at,
    updatedBy: p.updated_by,
    updatedAt: p.updated_at,
    deletedAt: p.deleted_at,
    inTrash: !!p.deleted_at || up.some((a) => a.deleted_at),
    favorite: fav.rowCount! > 0,
    ancestors: up.map((a) => ({ id: a.id, title: a.title, icon: a.icon, kind: a.kind })),
    parentDatabase,
  }
}

async function nextPosition(db: Queryable, workspaceId: string, parentId: string | null): Promise<number> {
  const r = await db.query(
    'select coalesce(max(position), 0) + 1 as n from pages where workspace_id = $1 and parent_id is not distinct from $2',
    [workspaceId, parentId],
  )
  return r.rows[0].n
}

export interface CreatePageInput {
  // For a top-level page: the workspace it goes in, by id or name. A sub page goes where its parent is.
  workspaceId?: string | null
  parentId?: string | null
  title?: string
  icon?: string | null
  kind?: 'page' | 'database'
  private?: boolean
  content?: JSONContent
  props?: Record<string, unknown>
  position?: number
  isTemplate?: boolean
}

export async function createPage(ctx: Ctx, user: User, input: CreatePageInput): Promise<string> {
  const id = newId()
  const kind = input.kind === 'database' ? 'database' : 'page'
  let privateTo: string | null = input.private ? user.id : null
  let isRow = false
  const parentId = input.parentId || null
  let workspaceId: string
  if (parentId) {
    ;({ workspaceId, privateTo, isRow } = placeUnder(await loadPage(ctx.db, user, parentId), kind))
  } else workspaceId = await workspaceFor(ctx.db, user, input.workspaceId)
  const content = input.content ?? null
  if (content) schema.nodeFromJSON(content).check()
  const position = input.position ?? (await nextPosition(ctx.db, workspaceId, parentId))
  await tx(ctx.db, async (c) => {
    await c.query(
      `insert into pages (workspace_id, id, parent_id, kind, is_row, title, icon, props, position, content, content_text, private_to, is_template, created_by, updated_by)
       values ($14, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13)`,
      [
        id,
        parentId,
        kind,
        isRow,
        (input.title ?? '').slice(0, 500),
        input.icon ?? null,
        JSON.stringify(input.props ?? {}),
        position,
        content ? JSON.stringify(content) : null,
        content ? docToText(content) : '',
        privateTo,
        !!input.isTemplate,
        user.id,
        workspaceId,
      ],
    )
    if (kind === 'database') {
      await c.query('insert into databases (page_id, properties) values ($1, $2)', [
        id,
        JSON.stringify([{ id: 'title', name: 'Name', type: 'title' }]),
      ])
      await c.query(`insert into views (id, database_id, name, type, config, position) values ($1, $2, 'Table', 'table', '{}', 1)`, [
        newId(),
        id,
      ])
    }
  })
  ctx.hub.emit({ type: isRow ? 'database' : 'tree', id: isRow ? parentId! : id })
  return id
}

export interface UpdatePageInput {
  title?: string
  icon?: string | null
  cover?: string | null
  fullWidth?: boolean
  locked?: boolean
  isTemplate?: boolean
}

export async function updatePage(ctx: Ctx, user: User, id: string, input: UpdatePageInput) {
  const p = await loadPage(ctx.db, user, id)
  // Unlocking is always allowed, and the same call may then change the page.
  if (input.locked !== false && (input.title !== undefined || input.icon !== undefined || input.cover !== undefined)) assertUnlocked(p)
  const sets: string[] = []
  const vals: unknown[] = [id, user.id]
  const set = (col: string, v: unknown) => {
    vals.push(v)
    sets.push(`${col} = $${vals.length}`)
  }
  if (input.title !== undefined) set('title', String(input.title).slice(0, 500))
  if (input.icon !== undefined) set('icon', input.icon ? String(input.icon).slice(0, 200) : null)
  if (input.cover !== undefined) set('cover', input.cover ? String(input.cover).slice(0, 500) : null)
  if (input.fullWidth !== undefined) set('full_width', !!input.fullWidth)
  if (input.locked !== undefined) set('locked', !!input.locked)
  if (input.isTemplate !== undefined) set('is_template', !!input.isTemplate)
  if (!sets.length) return
  await ctx.db.query(`update pages set ${sets.join(', ')}, updated_at = now(), updated_by = $2 where id = $1`, vals)
  if (input.locked !== undefined) ctx.collab.setLocked(id, !!input.locked)
  ctx.hub.emit({ type: 'page', id })
  if (p.is_row && p.parent_id) ctx.hub.emit({ type: 'database', id: p.parent_id })
  else ctx.hub.emit({ type: 'tree', id })
}

export interface MoveInput {
  // Moves the page to the top level of another workspace, by id or name. Not used with a parent.
  workspaceId?: string | null
  parentId?: string | null
  // Put the page just before or after this sibling. Without either it goes last.
  beforeId?: string
  afterId?: string
  private?: boolean
}

export async function movePage(ctx: Ctx, user: User, id: string, input: MoveInput) {
  const p = await loadPage(ctx.db, user, id)
  const crossing = input.workspaceId ? await workspaceFor(ctx.db, user, input.workspaceId) : null
  const parentId = crossing ? null : input.parentId === undefined ? p.parent_id : input.parentId || null
  let workspaceId = crossing ?? p.workspace_id
  let privateTo: string | null =
    input.private === undefined ? (parentId === p.parent_id && !crossing ? p.private_to : null) : input.private ? user.id : null
  let isRow = false
  if (parentId) {
    if (parentId === id) throw badRequest('A page cannot be moved into itself.')
    const parent = await loadPage(ctx.db, user, parentId)
    const up = await ancestors(ctx.db, parentId)
    if (up.some((a) => a.id === id)) throw badRequest('A page cannot be moved into one of its own sub pages.')
    ;({ workspaceId, privateTo, isRow } = placeUnder(parent, p.kind))
  }
  let position: number
  const anchorId = input.beforeId ?? input.afterId
  if (anchorId) {
    const sib = await ctx.db.query(
      `select id, position from pages where workspace_id = $3 and parent_id is not distinct from $1 and deleted_at is null and id <> $2
       order by position, created_at`,
      [parentId, id, workspaceId],
    )
    const i = sib.rows.findIndex((s) => s.id === anchorId)
    if (i < 0) position = await nextPosition(ctx.db, workspaceId, parentId)
    else if (input.beforeId) {
      const prev = sib.rows[i - 1]?.position ?? sib.rows[i].position - 2
      position = (prev + sib.rows[i].position) / 2
    } else {
      const next = sib.rows[i + 1]?.position ?? sib.rows[i].position + 2
      position = (sib.rows[i].position + next) / 2
    }
  } else if (parentId === p.parent_id && workspaceId === p.workspace_id) position = p.position
  else position = await nextPosition(ctx.db, workspaceId, parentId)

  await tx(ctx.db, async (c) => {
    await c.query('update pages set parent_id = $2, position = $3, is_row = $4 where id = $1', [id, parentId, position, isRow])
    await c.query(
      `with recursive t as (select id from pages where id = $1 union all select p.id from pages p join t on p.parent_id = t.id)
       update pages set private_to = $2, workspace_id = $3 where id in (select id from t)`,
      [id, privateTo, workspaceId],
    )
    // A favourite stays with the workspace it was made in.
    if (workspaceId !== p.workspace_id) await c.query('delete from favorites where page_id = $1', [id])
  })
  ctx.hub.emit({ type: 'tree' })
  for (const dbId of new Set([p.is_row ? p.parent_id : null, isRow ? parentId : null]))
    if (dbId) ctx.hub.emit({ type: 'database', id: dbId })
}

export async function trashPage(ctx: Ctx, user: User, id: string) {
  const p = await loadPage(ctx.db, user, id)
  await ctx.db.query('update pages set deleted_at = now(), deleted_by = $2 where id = $1 and deleted_at is null', [id, user.id])
  await ctx.db.query('delete from favorites where page_id = $1', [id])
  ctx.hub.emit({ type: 'tree' })
  if (p.is_row && p.parent_id) ctx.hub.emit({ type: 'database', id: p.parent_id })
}

export async function restorePage(ctx: Ctx, user: User, id: string) {
  const p = await loadPage(ctx.db, user, id)
  // A page whose parent is gone, or still in the trash, comes back at the top level.
  let parentId = p.parent_id
  if (parentId) {
    const up = await ancestors(ctx.db, id)
    if (up.some((a) => a.deleted_at)) parentId = null
  }
  await ctx.db.query(
    'update pages set deleted_at = null, deleted_by = null, parent_id = $2::text, is_row = is_row and $2::text is not null where id = $1',
    [id, parentId],
  )
  ctx.hub.emit({ type: 'tree' })
  if (p.is_row && parentId) ctx.hub.emit({ type: 'database', id: parentId })
}

export async function deleteForever(ctx: Ctx, user: User, id: string) {
  const p = await loadPage(ctx.db, user, id)
  if (!p.deleted_at) throw badRequest('Move the page to the trash first.')
  await ctx.db.query('delete from pages where id = $1', [id])
  ctx.hub.emit({ type: 'tree' })
}

export async function listTrash(ctx: Ctx, user: User, workspaceId?: string | null) {
  const r = await ctx.db.query(
    `select p.id, p.title, p.icon, p.kind, p.deleted_at, u.name as deleted_by, parent.title as parent_title
     from pages p left join users u on u.id = p.deleted_by left join pages parent on parent.id = p.parent_id
     where p.deleted_at is not null and ${visible('p.')} order by p.deleted_at desc limit 200`,
    [user.id, scope(user, workspaceId)],
  )
  return r.rows
}

// Copies a page with everything under it. Ids inside content, properties and views are remapped.
export async function duplicatePage(
  ctx: Ctx,
  user: User,
  id: string,
  opts: { parentId?: string | null; workspaceId?: string | null; title?: string; asTemplate?: boolean } = {},
): Promise<string> {
  const source = await loadPage(ctx.db, user, id)
  const all = await ctx.db.query(
    `with recursive t as (
       select * from pages where id = $1
       union all select p.* from pages p join t on p.parent_id = t.id where p.deleted_at is null
     ) select * from t`,
    [id],
  )
  const map = new Map<string, string>()
  for (const r of all.rows) map.set(r.id, newId())
  const dbs = await ctx.db.query('select * from databases where page_id = any($1)', [[...map.keys()]])
  const views = await ctx.db.query('select * from views where database_id = any($1)', [[...map.keys()]])
  const remap = (v: unknown): string => {
    let s = JSON.stringify(v ?? null)
    for (const [from, to] of map) s = s.split(from).join(to)
    return s
  }
  const parentId = opts.parentId === undefined ? source.parent_id : opts.parentId
  let privateTo = source.private_to
  let isRow = source.is_row
  let workspaceId = source.workspace_id
  if (opts.parentId !== undefined) {
    if (parentId) {
      ;({ workspaceId, privateTo, isRow } = placeUnder(await loadPage(ctx.db, user, parentId), source.kind))
    } else {
      if (opts.workspaceId) workspaceId = await workspaceFor(ctx.db, user, opts.workspaceId)
      if (workspaceId !== source.workspace_id) privateTo = null
      isRow = false
    }
  }
  const rootPosition = opts.parentId === undefined ? source.position + 0.5 : await nextPosition(ctx.db, workspaceId, parentId)
  // Content still held in memory by the live editor is newer than what Postgres has.
  const live = new Map<string, JSONContent>()
  for (const r of all.rows) if (ctx.collab.server.documents.has(r.id)) live.set(r.id, await ctx.collab.getContent(r.id))

  await tx(ctx.db, async (c) => {
    // Parents go in before their children.
    const pending = [...all.rows]
    const inserted = new Set<string>()
    while (pending.length) {
      const i = pending.findIndex((r) => r.id === id || inserted.has(r.parent_id))
      const r = pending.splice(i < 0 ? 0 : i, 1)[0]
      const root = r.id === id
      const content = live.get(r.id) ?? r.content
      await c.query(
        `insert into pages (id, parent_id, kind, is_row, title, icon, cover, props, position, content, content_text,
           full_width, is_template, private_to, created_by, updated_by, workspace_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15, $16)`,
        [
          map.get(r.id),
          root ? parentId : map.get(r.parent_id),
          r.kind,
          root ? isRow : r.is_row,
          root ? (opts.title ?? (opts.asTemplate === false ? r.title : `${r.title || 'Untitled'} (copy)`)) : r.title,
          r.icon,
          r.cover,
          remap(r.props),
          root ? rootPosition : r.position,
          content ? remap(content) : null,
          content ? docToText(content) : '',
          r.full_width,
          root ? false : r.is_template,
          privateTo,
          user.id,
          workspaceId,
        ],
      )
      inserted.add(r.id)
    }
    for (const d of dbs.rows)
      await c.query('insert into databases (page_id, properties, description) values ($1, $2, $3)', [
        map.get(d.page_id),
        remap(d.properties),
        d.description,
      ])
    for (const v of views.rows)
      await c.query('insert into views (id, database_id, name, type, config, position) values ($1, $2, $3, $4, $5, $6)', [
        newId(),
        map.get(v.database_id),
        v.name,
        v.type,
        remap(v.config),
        v.position,
      ])
  })
  ctx.hub.emit({ type: 'tree' })
  if (isRow && parentId) ctx.hub.emit({ type: 'database', id: parentId })
  return map.get(id)!
}

export async function setFavorite(ctx: Ctx, user: User, id: string, on: boolean) {
  await loadPage(ctx.db, user, id)
  if (on) await ctx.db.query('insert into favorites (user_id, page_id) values ($1, $2) on conflict do nothing', [user.id, id])
  else await ctx.db.query('delete from favorites where user_id = $1 and page_id = $2', [user.id, id])
}

export async function listHome(ctx: Ctx, user: User, workspaceId?: string | null) {
  const args = [user.id, scope(user, workspaceId)]
  const fav = await ctx.db.query(
    `select p.id, p.title, p.icon, p.kind from favorites f join pages p on p.id = f.page_id
     where f.user_id = $1 and p.deleted_at is null and ${visible('p.')} order by f.created_at`,
    args,
  )
  const recent = await ctx.db.query(
    `select p.id, p.title, p.icon, p.kind, v.visited_at from page_visits v join pages p on p.id = v.page_id
     where v.user_id = $1 and p.deleted_at is null and ${visible('p.')} order by v.visited_at desc limit 12`,
    args,
  )
  const templates = await ctx.db.query(
    `select id, title, icon, kind from pages p where is_template and deleted_at is null and ${visible('p.')} order by title`,
    args,
  )
  return { favorites: fav.rows, recent: recent.rows, templates: templates.rows }
}

export interface SearchHit {
  id: string
  workspaceId: string
  title: string
  icon: string | null
  kind: string
  isRow: boolean
  parentTitle: string | null
  snippet: string
  updatedAt: Date
}

export async function search(ctx: Ctx, user: User, q: string, limit = 20, workspaceId?: string | null): Promise<SearchHit[]> {
  const words = q
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, 8)
  if (!words.length) return []
  const tsquery = words.map((w) => `${w}:*`).join(' & ')
  const within = scope(user, workspaceId)
  const r = await ctx.db.query(
    `with recursive live as (
       select id from pages where parent_id is null and deleted_at is null and ${visible()}
       union all select p.id from pages p join live on p.parent_id = live.id where p.deleted_at is null
     )
     select p.id, p.workspace_id, p.title, p.icon, p.kind, p.is_row, p.updated_at, parent.title as parent_title,
       ts_headline('simple', left(p.content_text, 20000), to_tsquery('simple', $3),
         'MaxWords=18, MinWords=6, StartSel=«, StopSel=», MaxFragments=1') as snippet,
       ts_rank(p.search, to_tsquery('simple', $3)) as rank
     from pages p left join pages parent on parent.id = p.parent_id
     where p.id in (select id from live) and (p.search @@ to_tsquery('simple', $3) or p.title ilike $4)
     order by (p.title ilike $4) desc, rank desc, p.updated_at desc limit $5`,
    [user.id, within, tsquery, `%${q.trim().replace(/[%_\\]/g, '\\$&')}%`, Math.min(limit, 50)],
  )
  return r.rows.map((x) => ({
    id: x.id,
    workspaceId: x.workspace_id,
    title: x.title,
    icon: x.icon,
    kind: x.kind,
    isRow: x.is_row,
    parentTitle: x.parent_title,
    snippet: x.snippet?.includes('«') ? x.snippet : '',
    updatedAt: x.updated_at,
  }))
}

export async function listVersions(ctx: Ctx, user: User, id: string) {
  await loadPage(ctx.db, user, id)
  const r = await ctx.db.query(
    `select v.id, v.title, v.created_at, u.name as created_by from page_versions v left join users u on u.id = v.created_by
     where v.page_id = $1 order by v.created_at desc`,
    [id],
  )
  return r.rows
}

export async function getVersion(ctx: Ctx, user: User, id: string, versionId: string) {
  await loadPage(ctx.db, user, id)
  const r = await ctx.db.query('select id, title, content, created_at from page_versions where id = $1 and page_id = $2', [versionId, id])
  if (!r.rows[0]) throw notFound('That version does not exist.')
  return r.rows[0]
}

export async function restoreVersion(ctx: Ctx, user: User, id: string, versionId: string) {
  const v = await getVersion(ctx, user, id, versionId)
  assertUnlocked(await loadPage(ctx.db, user, id))
  await ctx.collab.setContent(id, v.content ?? EMPTY_DOC, user)
}

export async function setPublic(ctx: Ctx, user: User, id: string, on: boolean): Promise<string | null> {
  const p = await loadPage(ctx.db, user, id)
  if (p.private_to && on) throw forbidden('Move the page out of Private before sharing it with a link.')
  const publicId = on ? (p.public_id ?? newId() + newId()) : null
  await ctx.db.query('update pages set public_id = $2 where id = $1', [id, publicId])
  ctx.hub.emit({ type: 'page', id })
  ctx.hub.emit({ type: 'tree' })
  return publicId
}

// The page a shared link opens, or a page below it. Anything else is a 404.
export async function loadPublicPage(ctx: Ctx, publicId: string, pageId?: string) {
  const visitor = await visitorFor(ctx.db, publicId)
  return { page: await loadPage(ctx.db, visitor, pageId || visitor.rootId), rootId: visitor.rootId, visitor }
}
