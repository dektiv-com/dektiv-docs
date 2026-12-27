// Workspaces: separate sets of pages in one install, each with its own members.
// An owner can open and manage every workspace. A member opens the ones they were added to.
import type { Ctx, User } from './context.ts'
import type { Queryable } from './db.ts'
import { badRequest, forbidden, notFound } from './errors.ts'
import { newId } from './ids.ts'

export interface Workspace {
  id: string
  name: string
  icon: string | null
  position: number
  // Members added by name. Owners are not listed here: they can open every workspace.
  memberIds: string[]
}

function checkName(name: unknown): string {
  const n = String(name ?? '').trim()
  if (!n) throw badRequest('Give the workspace a name.')
  if (n.length > 80) throw badRequest('That name is too long.')
  return n
}

export function assertAccess(user: User, workspaceId: string) {
  if (!user.workspaces.includes(workspaceId)) throw notFound('That workspace does not exist.')
}

export async function listWorkspaces(db: Queryable, user: User): Promise<Workspace[]> {
  const r = await db.query(
    `select w.id, w.name, w.icon, w.position,
       coalesce((select array_agg(m.user_id order by m.created_at) from workspace_members m where m.workspace_id = w.id), '{}') as member_ids
     from workspaces w where w.id = any($1) order by w.position, w.created_at`,
    [user.workspaces],
  )
  return r.rows.map((w) => ({ id: w.id, name: w.name, icon: w.icon, position: w.position, memberIds: w.member_ids }))
}

// Finds a workspace the user may open by its id or its name. Names are compared without case.
export async function resolveWorkspace(db: Queryable, user: User, ref: string): Promise<Workspace> {
  const all = await listWorkspaces(db, user)
  const key = ref.trim().toLowerCase()
  const found = all.find((w) => w.id === key) ?? all.find((w) => w.name.toLowerCase() === key)
  if (!found) throw notFound(`There is no workspace called ${ref}. Workspaces: ${all.map((w) => w.name).join(', ') || 'none'}.`)
  return found
}

// The workspace a new top-level page goes to. With one workspace there is nothing to choose.
export async function workspaceFor(db: Queryable, user: User, ref: string | null | undefined): Promise<string> {
  if (ref) return (await resolveWorkspace(db, user, ref)).id
  if (user.workspaces.length === 1) return user.workspaces[0]
  if (!user.workspaces.length) throw forbidden('You are not in a workspace yet. Ask an owner to add you to one.')
  throw badRequest('Say which workspace this goes in.')
}

export async function insertWorkspace(db: Queryable, name: unknown, icon?: unknown): Promise<string> {
  const id = newId()
  await db.query(
    `insert into workspaces (id, name, icon, position) values ($1, $2, $3, (select coalesce(max(position), 0) + 1 from workspaces))`,
    [id, checkName(name), icon ? String(icon).slice(0, 200) : null],
  )
  return id
}

export async function createWorkspace(ctx: Ctx, user: User, input: { name?: unknown; icon?: unknown }): Promise<string> {
  if (user.role !== 'owner') throw forbidden('Only an owner can make a workspace.')
  const id = await insertWorkspace(ctx.db, input.name, input.icon)
  ctx.hub.emit({ type: 'workspaces' })
  return id
}

export async function updateWorkspace(ctx: Ctx, user: User, id: string, input: { name?: unknown; icon?: unknown }) {
  if (user.role !== 'owner') throw forbidden('Only an owner can change a workspace.')
  assertAccess(user, id)
  if (input.name !== undefined) await ctx.db.query('update workspaces set name = $2 where id = $1', [id, checkName(input.name)])
  if (input.icon !== undefined)
    await ctx.db.query('update workspaces set icon = $2 where id = $1', [id, input.icon ? String(input.icon).slice(0, 200) : null])
  ctx.hub.emit({ type: 'workspaces' })
}

// Only an empty workspace can be deleted, so pages are never lost with it. Pages in the trash count.
export async function deleteWorkspace(ctx: Ctx, user: User, id: string) {
  if (user.role !== 'owner') throw forbidden('Only an owner can delete a workspace.')
  assertAccess(user, id)
  if (user.workspaces.length < 2) throw badRequest('This is the only workspace. Make another one first.')
  const pages = await ctx.db.query('select 1 from pages where workspace_id = $1 limit 1', [id])
  if (pages.rowCount) throw badRequest('This workspace still has pages, perhaps in its trash. Move them or delete them for good first.')
  await ctx.db.query('delete from workspaces where id = $1', [id])
  ctx.hub.emit({ type: 'workspaces' })
}

export async function setMember(ctx: Ctx, user: User, id: string, memberId: string, on: boolean) {
  if (user.role !== 'owner') throw forbidden('Only an owner can change who is in a workspace.')
  assertAccess(user, id)
  const m = await ctx.db.query('select 1 from users where id = $1', [memberId])
  if (!m.rowCount) throw notFound('That person does not exist.')
  if (on) await ctx.db.query('insert into workspace_members (workspace_id, user_id) values ($1, $2) on conflict do nothing', [id, memberId])
  else await ctx.db.query('delete from workspace_members where workspace_id = $1 and user_id = $2', [id, memberId])
  ctx.hub.emit({ type: 'workspaces' })
  ctx.hub.emit({ type: 'members' })
  ctx.hub.emit({ type: 'tree' })
}
