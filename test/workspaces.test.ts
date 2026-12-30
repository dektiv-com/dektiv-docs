import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { OLD_SESSION_COOKIE, SESSION_COOKIE } from '../server/auth.ts'
import { createPool, migrate } from '../server/db.ts'
import { editAccess } from '../server/access.ts'
import { BASE, Client, harness, member, owner, type Harness } from './helpers.ts'

let h: Harness
let ada: Client
let ben: Client
let first: string
let second: string

beforeAll(async () => {
  h = await harness()
  ada = await owner(h)
  // Ben joins while there is one workspace, so he is in the first and not in the one made later.
  ben = await member(h, ada)
  first = (await ada.get('/api/workspaces'))[0].id
  second = (await ada.post('/api/workspaces', { name: 'Open tools' })).id
})
afterAll(() => h.close())

const status = async (c: Client, method: string, path: string, body?: unknown) => (await c.raw(method, path, body)).status

describe('workspaces', () => {
  it('makes the first workspace with the first account', async () => {
    const list = await ada.get('/api/workspaces')
    expect(list.map((w: any) => w.name)).toEqual(['Workspace', 'Open tools'])
    expect((await ada.get('/api/auth/state')).user.workspaces).toEqual([first, second])
    expect((await ben.get('/api/auth/state')).user.workspaces).toEqual([first])
  })

  it('lets only an owner make, rename and delete a workspace', async () => {
    expect(await status(ben, 'POST', '/api/workspaces', { name: 'Mine' })).toBe(403)
    expect(await status(ben, 'PATCH', `/api/workspaces/${first}`, { name: 'Renamed' })).toBe(403)
    expect(await status(ben, 'DELETE', `/api/workspaces/${first}`)).toBe(403)
    expect(await status(ben, 'PUT', `/api/workspaces/${second}/members/x`, { on: true })).toBe(403)
    await ada.patch(`/api/workspaces/${second}`, { name: 'Open source tools' })
    expect((await ada.get('/api/workspaces'))[1].name).toBe('Open source tools')
  })

  it('asks which workspace a top-level page goes in when there is more than one', async () => {
    expect(await status(ada, 'POST', '/api/pages', { title: 'Nowhere' })).toBe(400)
    // Ben is in one workspace, so his page goes there.
    const id = (await ben.post('/api/pages', { title: 'Ben page' })).id
    expect((await ben.get(`/api/pages/${id}`)).workspaceId).toBe(first)
  })

  it('hides a workspace and everything in it from a member who is not in it', async () => {
    const page = (await ada.post('/api/pages', { title: 'Zebra plan', workspaceId: second, markdown: 'Stripes and hooves.' })).id
    const sub = (await ada.post('/api/pages', { title: 'Zebra sub page', parentId: page })).id
    const database = (await ada.post('/api/pages', { title: 'Zebra table', kind: 'database', workspaceId: second })).id
    const row = (await ada.post(`/api/databases/${database}/rows`, { title: 'Zebra row' })).id
    const comment = (await ada.post(`/api/pages/${page}/comments`, { body: 'A note' })).id
    const file = await (
      await ada.raw('POST', `/api/files?name=z.png&pageId=${page}`, new Uint8Array([1, 2, 3]), { 'Content-Type': 'image/png' })
    ).json()
    expect((await ada.get(`/api/pages/${sub}`)).workspaceId).toBe(second)
    expect((await ada.get(`/api/pages/${row}`)).workspaceId).toBe(second)

    for (const id of [page, sub, database, row]) {
      expect(await status(ben, 'GET', `/api/pages/${id}`)).toBe(404)
      expect(await status(ben, 'GET', `/api/pages/${id}/content`)).toBe(404)
      expect(await status(ben, 'PATCH', `/api/pages/${id}`, { title: 'Taken' })).toBe(404)
      expect(await status(ben, 'DELETE', `/api/pages/${id}`)).toBe(404)
      expect(await status(ben, 'GET', `/api/pages/${id}/export`)).toBe(404)
    }
    expect(await status(ben, 'GET', `/api/databases/${database}`)).toBe(404)
    expect(await status(ben, 'POST', `/api/databases/${database}/rows`, { title: 'x' })).toBe(404)
    expect(await status(ben, 'PATCH', `/api/rows/${row}`, { title: 'x' })).toBe(404)
    expect(await status(ben, 'GET', `/api/pages/${page}/comments`)).toBe(404)
    expect(await status(ben, 'POST', `/api/pages/${page}/comments`, { body: 'hi' })).toBe(404)
    expect(await status(ben, 'DELETE', `/api/comments/${comment}`)).toBe(404)
    expect(await status(ben, 'GET', file.url)).toBe(404)
    expect(await status(ben, 'POST', '/api/pages', { title: 'Sneak', parentId: page })).toBe(404)
    expect(await status(ben, 'POST', '/api/pages', { title: 'Sneak', workspaceId: second })).toBe(404)
    expect(await status(ben, 'GET', `/api/tree?workspace=${second}`)).toBe(404)
    expect(await status(ben, 'GET', `/api/trash?workspace=${second}`)).toBe(404)
    expect(await status(ben, 'GET', `/api/home?workspace=${second}`)).toBe(404)

    expect((await ben.get('/api/tree')).some((p: any) => p.title.startsWith('Zebra'))).toBe(false)
    expect(await ben.get('/api/search?q=zebra')).toEqual([])
    expect(await ben.get('/api/search?q=stripes')).toEqual([])
    expect((await ada.get(`/api/search?q=zebra&workspace=${second}`)).length).toBeGreaterThan(0)
    expect(await ada.get(`/api/search?q=zebra&workspace=${first}`)).toEqual([])
    expect((await ben.get('/api/workspaces')).map((w: any) => w.id)).toEqual([first])

    // Live editing asks the same question before it opens a page.
    const benUser = (await ben.get('/api/auth/state')).user
    const adaUser = (await ada.get('/api/auth/state')).user
    expect(await editAccess(h.ctx.db, benUser, page)).toBe('none')
    expect(await editAccess(h.ctx.db, adaUser, page)).toBe('edit')

    // Once Ben is added, he sees it. Once removed, it is gone again.
    await ada.put(`/api/workspaces/${second}/members/${benUser.id}`, { on: true })
    expect(await status(ben, 'GET', `/api/pages/${page}`)).toBe(200)
    expect((await ben.get('/api/search?q=zebra')).length).toBeGreaterThan(0)
    await ada.put(`/api/workspaces/${second}/members/${benUser.id}`, { on: false })
    expect(await status(ben, 'GET', `/api/pages/${page}`)).toBe(404)
  })

  it('keeps a page a member moves inside the workspaces they are in', async () => {
    const mine = (await ben.post('/api/pages', { title: 'Stays put' })).id
    expect(await status(ben, 'POST', `/api/pages/${mine}/move`, { workspaceId: second })).toBe(404)
    expect((await ben.get(`/api/pages/${mine}`)).workspaceId).toBe(first)
  })

  it('moves a page and its sub pages to another workspace', async () => {
    const top = (await ada.post('/api/pages', { title: 'Traveller', workspaceId: first })).id
    const sub = (await ada.post('/api/pages', { title: 'Luggage', parentId: top })).id
    await ada.post(`/api/pages/${top}/move`, { workspaceId: second })
    expect((await ada.get(`/api/pages/${top}`)).workspaceId).toBe(second)
    expect((await ada.get(`/api/pages/${sub}`)).workspaceId).toBe(second)
    expect(await status(ben, 'GET', `/api/pages/${sub}`)).toBe(404)
    // Moving under a page in the first workspace brings both back.
    const home = (await ada.post('/api/pages', { title: 'Home', workspaceId: first })).id
    await ada.post(`/api/pages/${top}/move`, { parentId: home })
    expect((await ada.get(`/api/pages/${sub}`)).workspaceId).toBe(first)
    expect(await status(ben, 'GET', `/api/pages/${sub}`)).toBe(200)
  })

  it('keeps a relation between databases inside one workspace', async () => {
    const here = (await ada.post('/api/pages', { title: 'Tasks', kind: 'database', workspaceId: first })).id
    const near = (await ada.post('/api/pages', { title: 'Projects', kind: 'database', workspaceId: first })).id
    const far = (await ada.post('/api/pages', { title: 'Other projects', kind: 'database', workspaceId: second })).id
    const relation = (databaseId: string) => ({ name: 'Project', type: 'relation', relation: { databaseId } })
    expect(await status(ada, 'POST', `/api/databases/${here}/properties`, relation(far))).toBe(400)
    expect(await status(ada, 'POST', `/api/databases/${here}/properties`, relation(near))).toBe(200)
  })

  it('shows a member only the people they share a workspace with', async () => {
    const { link } = await ada.post('/api/invites', { email: 'dee@example.com', workspaceIds: [second] })
    const dee = new Client(h.app)
    await dee.post('/api/auth/accept-invite', { token: link.split('/invite/')[1], name: 'Dee Tools', password: 'a long password 3' })
    expect((await dee.get('/api/auth/state')).user.workspaces).toEqual([second])
    const names = (c: Client) => c.get('/api/members').then((m: any) => m.members.map((x: any) => x.name).sort())
    expect(await names(ada)).toEqual(['Ada Owner', 'Ben Member', 'Dee Tools'])
    expect(await names(ben)).toEqual(['Ada Owner', 'Ben Member'])
    expect(await names(dee)).toEqual(['Ada Owner', 'Dee Tools'])
    expect((await ben.get('/api/members')).invites).toEqual([])
  })

  it('needs a workspace for a new member when there is more than one', async () => {
    expect(await status(ada, 'POST', '/api/invites', { email: 'eve@example.com' })).toBe(400)
  })

  it('deletes only an empty workspace', async () => {
    const spare = (await ada.post('/api/workspaces', { name: 'Spare' })).id
    const page = (await ada.post('/api/pages', { title: 'Keeps it alive', workspaceId: spare })).id
    expect(await status(ada, 'DELETE', `/api/workspaces/${spare}`)).toBe(400)
    await ada.del(`/api/pages/${page}`)
    // A page in the trash still counts.
    expect(await status(ada, 'DELETE', `/api/workspaces/${spare}`)).toBe(400)
    await ada.del(`/api/pages/${page}?forever=1`)
    await ada.del(`/api/workspaces/${spare}`)
    expect((await ada.get('/api/workspaces')).map((w: any) => w.id)).toEqual([first, second])
  })

  it('still accepts the session cookie from before the rename', async () => {
    const old = new Client(h.app)
    old.cookie = ada.cookie.replace(`${SESSION_COOKIE}=`, `${OLD_SESSION_COOKIE}=`)
    expect(old.cookie.startsWith('dd_session=')).toBe(true)
    expect((await old.get('/api/auth/state')).user.name).toBe('Ada Owner')
  })
})

describe('workspaces through MCP', () => {
  async function connect(token: string) {
    const client = new McpClient({ name: 'test', version: '1' })
    const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: ((input: any, init: any) => h.app.request(input, init)) as never,
    })
    await client.connect(transport)
    return async (name: string, args: Record<string, unknown> = {}) => {
      const r: any = await client.callTool({ name, arguments: args })
      const text = r.content[0].text
      if (r.isError) throw new Error(text)
      return JSON.parse(text)
    }
  }

  it('lists workspaces and keeps each call inside the one it names', async () => {
    const call = await connect((await ada.post('/api/tokens', { name: 'Ada tool' })).token)
    const list = await call('list_workspaces')
    expect(list.map((w: any) => w.name)).toEqual(['Workspace', 'Open source tools'])

    await expect(call('create_page', { title: 'Lost' })).rejects.toThrow(/which workspace/)
    const made = await call('create_page', { title: 'Quokka notes', workspace: 'open source tools', markdown: 'Small and cheerful.' })
    const page = await call('get_page', { page_id: made.id })
    expect(page.workspace).toBe('Open source tools')
    expect(page.workspace_id).toBe(second)

    const inSecond = await call('list_pages', { workspace: second })
    expect(inSecond.some((p: any) => p.title === 'Quokka notes')).toBe(true)
    expect(inSecond.every((p: any) => p.workspace === 'Open source tools')).toBe(true)
    const inFirst = await call('list_pages', { workspace: 'Workspace' })
    expect(inFirst.some((p: any) => p.title === 'Quokka notes')).toBe(false)

    expect((await call('search', { query: 'quokka', workspace: 'Workspace' })).length).toBe(0)
    expect((await call('search', { query: 'quokka' }))[0].workspace).toBe('Open source tools')
    await expect(call('search', { query: 'quokka', workspace: 'No such place' })).rejects.toThrow(/no workspace called/)

    const table = await call('create_database', { title: 'Quokka table', workspace: second })
    expect((await ada.get(`/api/pages/${table.id}`)).workspaceId).toBe(second)

    await call('move_page', { page_id: made.id, workspace: 'Workspace' })
    expect((await call('get_page', { page_id: made.id })).workspace).toBe('Workspace')
  })

  it('gives a member nothing from a workspace they are not in', async () => {
    const call = await connect((await ben.post('/api/tokens', { name: 'Ben tool' })).token)
    expect((await call('list_workspaces')).map((w: any) => w.name)).toEqual(['Workspace'])
    await expect(call('list_pages', { workspace: second })).rejects.toThrow(/no workspace called/)
    await expect(call('create_page', { title: 'Sneak', workspace: 'Open source tools' })).rejects.toThrow(/no workspace called/)
    expect((await call('search', { query: 'zebra' })).length).toBe(0)
    const zebra = (await ada.get(`/api/search?q=zebra&workspace=${second}`))[0].id
    await expect(call('get_page', { page_id: zebra })).rejects.toThrow(/does not exist/)
    await expect(call('update_page', { page_id: zebra, title: 'Taken' })).rejects.toThrow(/does not exist/)
    await expect(call('add_comment', { page_id: zebra, body: 'hi' })).rejects.toThrow(/does not exist/)
  })
})

describe('moving an install to workspaces', () => {
  it('puts every page and member of an older install in one workspace', async () => {
    const url = process.env.TEST_DATABASE_URL!
    const schema = `t_old_${Math.random().toString(36).slice(2, 8)}`
    const admin = createPool(url)
    await admin.query(`create schema ${schema}`)
    await admin.end()
    const db = createPool(`${url}${url.includes('?') ? '&' : '?'}options=-c%20search_path%3D${schema}`)
    const before = await mkdtemp(join(tmpdir(), 'slate-migrations-'))
    try {
      for (const f of ['0001_init.sql', '0002_claude_mention.sql']) await cp(resolve('migrations', f), join(before, f))
      await migrate(db, before)
      await db.query(
        `insert into users (id, email, name, password_hash, role) values ('u1', 'a@example.com', 'A', 'x', 'owner'), ('u2', 'b@example.com', 'B', 'x', 'member')`,
      )
      await db.query(`insert into pages (id, title) values ('p1', 'Old page')`)
      await db.query(`insert into pages (id, title, parent_id) values ('p2', 'Old sub page', 'p1')`)
      expect(await migrate(db, resolve('migrations'))).toContain('0003_workspaces.sql')
      const w = await db.query('select id, name from workspaces')
      expect(w.rows).toHaveLength(1)
      expect(w.rows[0].id).toMatch(/^[0-9a-f]{24}$/)
      const pages = await db.query('select workspace_id from pages')
      expect(pages.rows.map((r) => r.workspace_id)).toEqual([w.rows[0].id, w.rows[0].id])
      expect((await db.query('select user_id from workspace_members order by user_id')).rows.map((r) => r.user_id)).toEqual(['u1', 'u2'])
    } finally {
      await db.query(`drop schema ${schema} cascade`)
      await db.end()
      await rm(before, { recursive: true, force: true })
    }
  })
})
