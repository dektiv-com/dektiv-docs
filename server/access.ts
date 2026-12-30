// Page access: who may see a page, and what a page takes from the page above it.
// Every route, tool and query that shows a page to someone asks here. Nothing else decides it.
//
// A viewer is a signed-in member, or a visitor who holds a shared link. A member sees the pages of the
// workspaces they are in, apart from other people's private pages. A visitor sees the page the link
// names and the pages under it, apart from pages in the trash.
import type { User } from './context.ts'
import type { Queryable } from './db.ts'
import { badRequest, notFound } from './errors.ts'

// A visitor who opened a shared link. They read, and never write.
export interface LinkVisitor {
  link: true
  rootId: string
}
export type Viewer = User | LinkVisitor
export const isVisitor = (v: Viewer): v is LinkVisitor => 'link' in v

export interface PageRow {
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

// The member rule as SQL, for queries that list pages. $1 is the user's id and $2 the ids of the workspaces to look in.
// It says the same as memberMaySee below. Change both together.
export const visible = (alias = '') => `(${alias}workspace_id = any($2) and (${alias}private_to is null or ${alias}private_to = $1))`

const memberMaySee = (user: User, p: { workspace_id: string; private_to: string | null }) =>
  user.workspaces.includes(p.workspace_id) && (!p.private_to || p.private_to === user.id)

export interface Ancestor {
  id: string
  title: string
  icon: string | null
  kind: string
  deleted_at: Date | null
  public_id: string | null
}

// The pages above a page, top first.
export async function ancestors(db: Queryable, id: string): Promise<Ancestor[]> {
  const r = await db.query(
    `with recursive a as (
       select id, parent_id, title, icon, kind, deleted_at, public_id, 0 as depth from pages where id = $1
       union all
       select p.id, p.parent_id, p.title, p.icon, p.kind, p.deleted_at, p.public_id, a.depth + 1 from pages p join a on a.parent_id = p.id
     )
     select * from a where depth > 0 order by depth desc`,
    [id],
  )
  return r.rows
}

// Loads a page the viewer may see. Throws 404 for a missing page and for one they may not see, in the same words,
// so the answer does not say which it was. A member also gets their own pages in the trash. A visitor does not.
export async function loadPage(db: Queryable, viewer: Viewer, id: string): Promise<PageRow> {
  const r = await db.query(`select ${PAGE_COLS} from pages where id = $1`, [id])
  const p = r.rows[0] as PageRow | undefined
  if (!p) throw notFound('That page does not exist.')
  if (!isVisitor(viewer)) {
    if (!memberMaySee(viewer, p)) throw notFound('That page does not exist.')
    return p
  }
  const up = await ancestors(db, id)
  if (id !== viewer.rootId && !up.some((a) => a.id === viewer.rootId)) throw notFound('That page is not part of this shared link.')
  if (p.deleted_at || up.some((a) => a.deleted_at)) throw notFound('That page was deleted.')
  if (p.private_to) throw notFound('That page is not shared.')
  return p
}

export async function maySee(db: Queryable, viewer: Viewer, id: string): Promise<boolean> {
  return loadPage(db, viewer, id).then(
    () => true,
    () => false,
  )
}

// What a member may do with a page's content in the live editor: change it, only read it (a locked page),
// or nothing (a page they may not see, or one in the trash).
export async function editAccess(db: Queryable, user: User, id: string): Promise<'edit' | 'read' | 'none'> {
  const r = await db.query('select workspace_id, private_to, deleted_at, locked from pages where id = $1', [id])
  const p = r.rows[0]
  if (!p || p.deleted_at || !memberMaySee(user, p)) return 'none'
  return p.locked ? 'read' : 'edit'
}

// The visitor a shared link makes. A link that was switched off, or whose page is in the trash, is a 404.
export async function visitorFor(db: Queryable, publicId: string): Promise<LinkVisitor> {
  const root = await db.query('select id from pages where public_id = $1 and deleted_at is null and private_to is null', [publicId])
  if (!root.rows[0]) throw notFound('This link is no longer shared.')
  return { link: true, rootId: root.rows[0].id }
}

// Every page a visitor may open, so the shared view can show them as a menu. Database rows are left out.
export async function visitorTree(db: Queryable, visitor: LinkVisitor) {
  const r = await db.query(
    `with recursive t as (
       select id, parent_id, title, icon, kind, position, created_at from pages where id = $1
       union all
       select p.id, p.parent_id, p.title, p.icon, p.kind, p.position, p.created_at from pages p join t on p.parent_id = t.id
       where p.deleted_at is null and not p.is_row and p.private_to is null
     )
     select id, parent_id as "parentId", title, icon, kind from t order by position, created_at`,
    [visitor.rootId],
  )
  return r.rows.map((x) => (x.id === visitor.rootId ? { ...x, parentId: null } : x)) as Array<{
    id: string
    parentId: string | null
    title: string
    icon: string | null
    kind: string
  }>
}

// What a page takes from the page it is put under: its workspace, who it is private to, and whether it is a
// database row. Making, moving and copying a page all place it with this.
export function placeUnder(parent: PageRow, kind: 'page' | 'database') {
  if (parent.deleted_at) throw badRequest('That parent page is in the trash.')
  const isRow = parent.kind === 'database'
  if (isRow && kind === 'database') throw badRequest('A database cannot go inside another database as a row.')
  return { workspaceId: parent.workspace_id, privateTo: parent.private_to, isRow }
}

export interface Person {
  id: string
  name: string
  email?: string
}

// The people a viewer may see beside a page of this workspace: the owners and the workspace's members for a
// member, and for everyone the people the page's own content names (pass their ids in named). A visitor
// gets only those. Email addresses are left out unless asked for, and are never given to a visitor.
export async function peopleFor(
  db: Queryable,
  viewer: Viewer,
  workspaceId: string,
  named: Iterable<string> = [],
  opts: { email?: boolean } = {},
): Promise<Person[]> {
  const member = !isVisitor(viewer)
  const r = await db.query(
    `select u.id, u.name ${opts.email && member ? ', u.email' : ''} from users u
     where u.id = any($1) or ($2 and (u.role = 'owner'
       or exists (select 1 from workspace_members m where m.user_id = u.id and m.workspace_id = $3)))
     order by u.created_at`,
    [[...new Set(named)], member, workspaceId],
  )
  return r.rows
}

// How many top-level pages a member sees in each of their workspaces.
export async function topLevelCounts(db: Queryable, user: User): Promise<Map<string, number>> {
  const r = await db.query(
    `select workspace_id, count(*)::int as n from pages
     where parent_id is null and deleted_at is null and ${visible()} group by workspace_id`,
    [user.id, user.workspaces],
  )
  return new Map(r.rows.map((x) => [x.workspace_id as string, x.n as number]))
}
