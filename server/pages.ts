// Pages: the tree, page details, moving, trash, copies, favourites, search, history and sharing.
// The REST routes and the MCP tools both call these functions.
import type { JSONContent } from '@tiptap/core'
import type { Ctx, User } from './context.ts'
import type { Queryable } from './db.ts'
import { tx } from './db.ts'
import { badRequest, forbidden, notFound } from './errors.ts'
import { newId } from './ids.ts'
import { docToText, EMPTY_DOC, schema } from './content.ts'
import { assertAccess, workspaceFor } from './workspaces.ts'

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

// $1 is the user's id and $2 the ids of the workspaces to look in.
const visible = (alias = '') => `(${alias}workspace_id = any($2) and (${alias}private_to is null or ${alias}private_to = $1))`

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

interface PageRow {
  id: string
  workspace_id: string
  parent_id: string | null
  kind: 'page' | 'database'
  is_row: boolean
  title: string
  icon: string | null
  cover: string | null
  props: Record<string, unknown>
  position: number
  full_width: boolean
  locked: boolean
  is_template: boolean
  private_to: string | null
  public_id: string | null
  created_by: string | null
  created_at: Date
  updated_by: string | null
  updated_at: Date
  deleted_at: Date | null
}

const PAGE_COLS = `id, workspace_id, parent_id, kind, is_row, title, icon, cover, props, position, full_width, locked, is_template,
  private_to, public_id, created_by, created_at, updated_by, updated_at, deleted_at`

// Loads a page the user may see. Throws 404 for a missing page, a page in a workspace the user is not in,
// and someone else's private page.
export async function loadPage(db: Queryable, user: User | null, id: string): Promise<PageRow> {
  const r = await db.query(`select ${PAGE_COLS} from pages where id = $1`, [id])
  const p = r.rows[0] as PageRow | undefined
  if (!p || (user && (!user.workspaces.includes(p.workspace_id) || (p.private_to && p.private_to !== user.id))))
    throw notFound('That page does not exist.')
  return p
}

export async function canEdit(ctx: Ctx, user: User, id: string): Promise<boolean> {
  const r = await ctx.db.query('select workspace_id, private_to, deleted_at from pages where id = $1', [id])
  const p = r.rows[0]
  return !!p && !p.deleted_at && user.workspaces.includes(p.workspace_id) && (!p.private_to || p.private_to === user.id)
}

export async function ancestors(db: Queryable, id: string) {
  const r = await db.query(
    `with recursive a as (
       select id, parent_id, title, icon, kind, deleted_at, public_id, 0 as depth from pages where id = $1
       union all
       select p.id, p.parent_id, p.title, p.icon, p.kind, p.deleted_at, p.public_id, a.depth + 1 from pages p join a on a.parent_id = p.id
     )
     select * from a where depth > 0 order by depth desc`,
    [id],
  )
  return r.rows as Array<{
    id: string
    title: string
    icon: string | null
    kind: string
    deleted_at: Date | null
    public_id: string | null
  }>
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
    const parent = await loadPage(ctx.db, user, parentId)
    if (parent.deleted_at) throw badRequest('That parent page is in the trash.')
    workspaceId = parent.workspace_id
    privateTo = parent.private_to
    isRow = parent.kind === 'database'
    if (isRow && kind === 'database') throw badRequest('A database row cannot itself be a database.')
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
    workspaceId = parent.workspace_id
    privateTo = parent.private_to
    isRow = parent.kind === 'database'
    if (isRow && p.kind === 'database') throw badRequest('A database cannot be moved into another database as a row.')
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
      const parent = await loadPage(ctx.db, user, parentId)
      workspaceId = parent.workspace_id
      privateTo = parent.private_to
      isRow = parent.kind === 'database'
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

// The page a public link opens, or a page below it. Anything else is a 404.
export async function loadPublicPage(ctx: Ctx, publicId: string, pageId?: string) {
  const root = await ctx.db.query('select id from pages where public_id = $1 and deleted_at is null', [publicId])
  if (!root.rows[0]) throw notFound('This link is no longer shared.')
  const rootId = root.rows[0].id as string
  const id = pageId || rootId
  const p = await loadPage(ctx.db, null, id)
  const up = await ancestors(ctx.db, id)
  if (id !== rootId && !up.some((a) => a.id === rootId)) throw notFound('That page is not part of this shared link.')
  if (p.deleted_at || up.some((a) => a.deleted_at)) throw notFound('That page was deleted.')
  if (p.private_to) throw notFound('That page is not shared.')
  return { page: p, rootId }
}
