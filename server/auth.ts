import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto'
import { promisify } from 'node:util'
import type { Db } from './db.ts'
import type { User } from './context.ts'
import { badRequest, forbidden, HttpError } from './errors.ts'
import { newId, newToken, sha256 } from './ids.ts'
import { insertWorkspace } from './workspaces.ts'

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number, options?: ScryptOptions) => Promise<Buffer>

export const SESSION_COOKIE = 'slate_session'
// The cookie's name before the app was called Slate. Still read, so nobody is signed out by the rename.
export const OLD_SESSION_COOKIE = 'dd_session'
const SESSION_DAYS = 30
const INVITE_DAYS = 7
const COLORS = ['#4f7cff', '#e0603c', '#2e9e6b', '#b254d6', '#d49a1c', '#d6457f', '#1c9aa8']

// Reads the session token from whichever cookie holds it.
export const sessionCookie = (get: (name: string) => string | undefined) => get(SESSION_COOKIE) ?? get(OLD_SESSION_COOKIE)

// The scrypt cost of a new password hash: N=2^15, r=8, p=3, which OWASP lists as equal to its scrypt minimum.
// One hash takes about 32 MB of memory. Tests pass a smaller cost.
export interface ScryptCost {
  N: number
  r: number
  p: number
}
export const PASSWORD_COST: ScryptCost = { N: 2 ** 15, r: 8, p: 3 }
// Node's own default cost, which hashes made before decision 58 used without writing it down.
const OLD_COST: ScryptCost = { N: 2 ** 14, r: 8, p: 1 }
const maxmem = ({ N, r }: ScryptCost) => 128 * N * r * 2

// A new hash names its cost: scrypt$N=32768,r=8,p=3$<salt>$<key>, salt and key in base64.
export async function hashPassword(password: string, cost: ScryptCost = PASSWORD_COST): Promise<string> {
  const salt = randomBytes(16)
  const key = await scryptAsync(password.normalize('NFKC'), salt, 64, { ...cost, maxmem: maxmem(cost) })
  return `scrypt$N=${cost.N},r=${cost.r},p=${cost.p}$${salt.toString('base64')}$${key.toString('base64')}`
}

// Reads a stored hash of either form: the one above, or the older scrypt$<salt>$<key>. The cost is bounded, so a
// changed row cannot make the server use all its memory.
function parseHash(stored: string): { cost: ScryptCost; salt: Buffer; key: Buffer } | null {
  const parts = stored.split('$')
  if (parts[0] !== 'scrypt') return null
  let cost = OLD_COST
  if (parts.length === 4) {
    const m = /^N=(\d{1,7}),r=(\d{1,2}),p=(\d{1,2})$/.exec(parts[1])
    if (!m) return null
    cost = { N: Number(m[1]), r: Number(m[2]), p: Number(m[3]) }
    const powerOfTwo = cost.N > 1 && (cost.N & (cost.N - 1)) === 0
    if (!powerOfTwo || cost.N > 2 ** 20 || cost.r < 1 || cost.r > 32 || cost.p < 1 || cost.p > 16) return null
  } else if (parts.length !== 3) return null
  const salt = Buffer.from(parts[parts.length - 2], 'base64')
  const key = Buffer.from(parts[parts.length - 1], 'base64')
  if (!salt.length || key.length < 16) return null
  return { cost, salt, key }
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parseHash(stored)
  if (!parsed) return false
  const actual = await scryptAsync(password.normalize('NFKC'), parsed.salt, parsed.key.length, {
    ...parsed.cost,
    maxmem: maxmem(parsed.cost),
  })
  return timingSafeEqual(actual, parsed.key)
}

// True for a hash made at a lower cost than new hashes get. Sign-in replaces it once the password is known.
export function needsRehash(stored: string, cost: ScryptCost = PASSWORD_COST): boolean {
  const parsed = parseHash(stored)
  return !!parsed && (parsed.cost.N < cost.N || parsed.cost.r < cost.r || parsed.cost.p < cost.p)
}

function checkPassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < 10) throw badRequest('Use a password of at least 10 characters.')
  if (password.length > 200) throw badRequest('That password is too long.')
  return password
}
function checkEmail(email: unknown): string {
  const e = String(email ?? '').trim()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) || e.length > 254) throw badRequest('Enter a valid email address.')
  return e
}
function checkName(name: unknown): string {
  const n = String(name ?? '').trim()
  if (!n || n.length > 80) throw badRequest('Enter your name.')
  return n
}

const toUser = (r: Record<string, unknown>): User => ({
  id: r.id as string,
  email: r.email as string,
  name: r.name as string,
  role: r.role as User['role'],
  color: r.color as string,
  workspaces: (r.workspace_ids as string[] | undefined) ?? [],
})

// The workspaces user u may open: all of them for an owner, otherwise the ones they were added to.
const WORKSPACE_IDS = `(select coalesce(array_agg(w.id order by w.position, w.created_at), '{}') from workspaces w
  where u.role = 'owner' or exists (select 1 from workspace_members m where m.workspace_id = w.id and m.user_id = u.id)) as workspace_ids`

async function userById(db: Db, id: string): Promise<User> {
  const r = await db.query(`select u.*, ${WORKSPACE_IDS} from users u where u.id = $1`, [id])
  return toUser(r.rows[0])
}

export async function hasUsers(db: Db): Promise<boolean> {
  return (await db.query('select 1 from users limit 1')).rowCount! > 0
}

export async function createSession(db: Db, userId: string): Promise<string> {
  const token = newToken()
  await db.query(`insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + $3 * interval '1 day')`, [
    sha256(token),
    userId,
    SESSION_DAYS,
  ])
  return token
}

export async function userFromSession(db: Db, token: string | undefined): Promise<User | null> {
  if (!token) return null
  const r = await db.query(
    `select u.*, ${WORKSPACE_IDS} from sessions s join users u on u.id = s.user_id
     where s.token_hash = $1 and s.expires_at > now() and u.deactivated_at is null`,
    [sha256(token)],
  )
  return r.rows[0] ? toUser(r.rows[0]) : null
}

// A bearer token is either a personal API token or an OAuth access token. An OAuth token must have been
// given for this server (resource). One from before tokens recorded that has no resource and still counts.
export async function userFromBearer(db: Db, token: string, resource: string): Promise<{ user: User; scope: string; app: string } | null> {
  const hash = sha256(token)
  const api = await db.query(
    `update api_tokens t set last_used_at = now() from users u
     where t.token_hash = $1 and u.id = t.user_id and u.deactivated_at is null returning u.*, t.name as token_name, ${WORKSPACE_IDS}`,
    [hash],
  )
  if (api.rows[0]) return { user: toUser(api.rows[0]), scope: 'read write', app: api.rows[0].token_name || 'API token' }
  const oauth = await db.query(
    `update oauth_tokens t set last_used_at = now() from users u
     where t.access_hash = $1 and t.access_expires_at > now() and u.id = t.user_id and u.deactivated_at is null
       and (t.resource is null or t.resource = $2)
     returning u.*, t.scope, t.client_name, ${WORKSPACE_IDS}`,
    [hash, resource],
  )
  if (oauth.rows[0]) return { user: toUser(oauth.rows[0]), scope: oauth.rows[0].scope, app: oauth.rows[0].client_name || 'An app' }
  return null
}

export async function setup(db: Db, input: { name: unknown; email: unknown; password: unknown; workspace?: unknown }): Promise<User> {
  const name = checkName(input.name)
  const email = checkEmail(input.email)
  const password = checkPassword(input.password)
  if (await hasUsers(db)) throw forbidden('This install is already set up.')
  const id = newId()
  await db.query(`insert into users (id, email, name, password_hash, role, color) values ($1, $2, $3, $4, 'owner', $5)`, [
    id,
    email,
    name,
    await hashPassword(password),
    COLORS[0],
  ])
  // The first workspace is made with the first account. An install migrated from one workspace already has it.
  if (!(await db.query('select 1 from workspaces limit 1')).rowCount)
    await insertWorkspace(db, String(input.workspace ?? '').trim() || 'Workspace')
  return userById(db, id)
}

// Failed sign-ins are counted per address and per email, in memory. One server runs this app.
const attempts = new Map<string, { count: number; resetAt: number }>()
function throttle(key: string) {
  const now = Date.now()
  const a = attempts.get(key)
  if (!a || a.resetAt < now) {
    attempts.set(key, { count: 1, resetAt: now + 15 * 60_000 })
    return
  }
  if (++a.count > 10) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.')
}

// A hash to compare against when the email is unknown, so both cases take the same time.
let decoy: Promise<string> | null = null

export async function signIn(db: Db, input: { email: unknown; password: unknown }, ip: string): Promise<User> {
  const email = String(input.email ?? '').trim()
  const password = String(input.password ?? '')
  throttle(`ip:${ip}`)
  throttle(`email:${email.toLowerCase()}`)
  const r = await db.query('select * from users where lower(email) = lower($1) and deactivated_at is null', [email])
  decoy ??= hashPassword(newToken())
  const ok = await verifyPassword(password, r.rows[0]?.password_hash ?? (await decoy))
  if (!r.rows[0] || !ok) throw new HttpError(401, 'That email and password do not match.')
  // A hash from before the cost was raised is replaced now, the one moment the server holds the password.
  if (needsRehash(r.rows[0].password_hash))
    await db.query('update users set password_hash = $1 where id = $2', [await hashPassword(password), r.rows[0].id])
  attempts.delete(`email:${email.toLowerCase()}`)
  return userById(db, r.rows[0].id)
}

export async function signOut(db: Db, token: string | undefined) {
  if (token) await db.query('delete from sessions where token_hash = $1', [sha256(token)])
}

export async function createInvite(db: Db, by: User, input: { email: unknown; role?: unknown; workspaceIds?: unknown }): Promise<string> {
  if (by.role !== 'owner') throw forbidden('Only an owner can invite people.')
  const email = checkEmail(input.email)
  const role = input.role === 'owner' ? 'owner' : 'member'
  // A new member joins the workspaces named here. With one workspace there is nothing to choose.
  let workspaceIds = Array.isArray(input.workspaceIds) ? input.workspaceIds.map(String).filter((id) => by.workspaces.includes(id)) : []
  if (!workspaceIds.length && by.workspaces.length === 1) workspaceIds = [...by.workspaces]
  const known = (await db.query('select 1 from users where lower(email) = lower($1)', [email])).rowCount
  if (role === 'member' && !known && !workspaceIds.length) throw badRequest('Choose at least one workspace for this person to join.')
  const token = newToken()
  await db.query('delete from invites where lower(email) = lower($1) and used_at is null', [email])
  await db.query(
    `insert into invites (token_hash, email, role, created_by, expires_at, workspace_ids)
     values ($1, $2, $3, $4, now() + $5 * interval '1 day', $6)`,
    [sha256(token), email, role, by.id, INVITE_DAYS, JSON.stringify(workspaceIds)],
  )
  return token
}

export async function readInvite(db: Db, token: string): Promise<{ email: string; existing: boolean } | null> {
  const r = await db.query(
    `select i.email, exists (select 1 from users u where lower(u.email) = lower(i.email)) as existing
     from invites i where i.token_hash = $1 and i.used_at is null and i.expires_at > now()`,
    [sha256(token)],
  )
  return r.rows[0] ?? null
}

// A link for a new email makes an account. A link for an existing email sets a new password.
export async function acceptInvite(db: Db, input: { token: unknown; name: unknown; password: unknown }): Promise<User> {
  const password = checkPassword(input.password)
  const hash = sha256(String(input.token ?? ''))
  const r = await db.query(
    `update invites set used_at = now() where token_hash = $1 and used_at is null and expires_at > now() returning email, role, workspace_ids`,
    [hash],
  )
  if (!r.rows[0]) throw badRequest('This link has expired or was already used. Ask for a new one.')
  const { email, role, workspace_ids: workspaceIds } = r.rows[0] as { email: string; role: string; workspace_ids: string[] }
  const existing = await db.query('select * from users where lower(email) = lower($1)', [email])
  const passwordHash = await hashPassword(password)
  if (existing.rows[0]) {
    await db.query('update users set password_hash = $1, deactivated_at = null where id = $2', [passwordHash, existing.rows[0].id])
    await db.query('delete from sessions where user_id = $1', [existing.rows[0].id])
    return userById(db, existing.rows[0].id)
  }
  const name = checkName(input.name)
  const count = (await db.query('select count(*) as n from users')).rows[0].n as number
  const id = newId()
  const color = COLORS[count % COLORS.length]
  await db.query('insert into users (id, email, name, password_hash, role, color) values ($1, $2, $3, $4, $5, $6)', [
    id,
    email,
    name,
    passwordHash,
    role,
    color,
  ])
  // A workspace deleted since the invitation was made is skipped.
  await db.query(
    `insert into workspace_members (workspace_id, user_id) select w.id, $1 from workspaces w where w.id = any($2) on conflict do nothing`,
    [id, workspaceIds ?? []],
  )
  return userById(db, id)
}

// An owner sees everyone. A member sees the owners and the people who share a workspace with them.
// With workspaceId, only the people who can open that workspace.
export async function listMembers(db: Db, user: User, workspaceId?: string) {
  const users = await db.query(
    `select u.id, u.email, u.name, u.role, u.color, u.created_at, u.deactivated_at,
       coalesce((select array_agg(m.workspace_id) from workspace_members m where m.user_id = u.id and m.workspace_id = any($1)), '{}') as workspace_ids
     from users u
     where ($2 or u.role = 'owner' or u.id = $3
         or exists (select 1 from workspace_members m where m.user_id = u.id and m.workspace_id = any($1)))
       and ($4::text is null or u.role = 'owner'
         or exists (select 1 from workspace_members m where m.user_id = u.id and m.workspace_id = $4))
     order by u.created_at`,
    [user.workspaces, user.role === 'owner', user.id, workspaceId ?? null],
  )
  if (user.role !== 'owner') return { members: users.rows, invites: [] }
  const invites = await db.query(
    `select token_hash as id, email, role, expires_at from invites where used_at is null and expires_at > now()
     and not exists (select 1 from users u where lower(u.email) = lower(invites.email)) order by created_at`,
  )
  return { members: users.rows, invites: invites.rows }
}

export async function updateMember(db: Db, by: User, id: string, input: { role?: unknown; active?: unknown }) {
  if (by.role !== 'owner') throw forbidden('Only an owner can change members.')
  if (id === by.id) throw badRequest('You cannot change your own role or access.')
  if (input.role === 'owner' || input.role === 'member') await db.query('update users set role = $1 where id = $2', [input.role, id])
  if (typeof input.active === 'boolean') {
    await db.query('update users set deactivated_at = $1 where id = $2', [input.active ? null : new Date(), id])
    if (!input.active) {
      await db.query('delete from sessions where user_id = $1', [id])
      await db.query('delete from api_tokens where user_id = $1', [id])
      await db.query('delete from oauth_tokens where user_id = $1', [id])
    }
  }
}

export async function revokeInvite(db: Db, by: User, id: string) {
  if (by.role !== 'owner') throw forbidden('Only an owner can remove invitations.')
  await db.query('delete from invites where token_hash = $1', [id])
}

export async function updateMe(
  db: Db,
  user: User,
  input: { name?: unknown; color?: unknown; password?: unknown; currentPassword?: unknown },
  keepToken: string | undefined,
) {
  if (input.name !== undefined) await db.query('update users set name = $1 where id = $2', [checkName(input.name), user.id])
  if (typeof input.color === 'string' && /^#[0-9a-f]{6}$/i.test(input.color))
    await db.query('update users set color = $1 where id = $2', [input.color, user.id])
  if (input.password !== undefined) {
    const password = checkPassword(input.password)
    const r = await db.query('select password_hash from users where id = $1', [user.id])
    if (!(await verifyPassword(String(input.currentPassword ?? ''), r.rows[0].password_hash)))
      throw badRequest('Your current password is not right.')
    await db.query('update users set password_hash = $1 where id = $2', [await hashPassword(password), user.id])
    // Every other session ends when the password changes.
    await db.query('delete from sessions where user_id = $1 and token_hash <> $2', [user.id, keepToken ? sha256(keepToken) : ''])
  }
}

export async function createApiToken(db: Db, user: User, name: unknown): Promise<{ id: string; token: string }> {
  const n =
    String(name ?? '')
      .trim()
      .slice(0, 80) || 'Token'
  const token = newToken('slate_')
  const id = newId()
  await db.query('insert into api_tokens (id, user_id, name, token_hash) values ($1, $2, $3, $4)', [id, user.id, n, sha256(token)])
  return { id, token }
}

export async function listConnections(db: Db, user: User) {
  const tokens = await db.query('select id, name, created_at, last_used_at from api_tokens where user_id = $1 order by created_at', [
    user.id,
  ])
  const apps = await db.query(
    `select id, client_name as name, scope, created_at, last_used_at from oauth_tokens
     where user_id = $1 and refresh_expires_at > now() order by created_at`,
    [user.id],
  )
  return { tokens: tokens.rows, apps: apps.rows }
}

export async function removeConnection(db: Db, user: User, kind: 'token' | 'app', id: string) {
  const table = kind === 'token' ? 'api_tokens' : 'oauth_tokens'
  await db.query(`delete from ${table} where id = $1 and user_id = $2`, [id, user.id])
}
