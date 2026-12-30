// Who may see a page: the rule lives in server/access.ts, and these tests reach it through the routes and tools.
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BASE, Client, harness, member, owner, type Harness } from './helpers.ts'

let h: Harness
let ada: Client
let ben: Client
let benId: string
let first: string
let second: string

beforeAll(async () => {
  h = await harness()
  ada = await owner(h)
  // Ben joins while there is one workspace, so he is in the first and not in the one made later.
  ben = await member(h, ada)
  benId = (await ben.get('/api/auth/state')).user.id
  first = (await ada.get('/api/workspaces'))[0].id
  second = (await ada.post('/api/workspaces', { name: 'Open tools' })).id
})
afterAll(() => h.close())

const status = async (c: Client, method: string, path: string, body?: unknown) => (await c.raw(method, path, body)).status
const anyone = () => new Client(h.app)

async function tools(c: Client) {
  const { token } = await c.post('/api/tokens', { name: 'tool' })
  const client = new McpClient({ name: 'test', version: '1' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
      fetch: ((input: any, init: any) => h.app.request(input, init)) as never,
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  )
  return async (name: string, args: Record<string, unknown>) => {
    const r: any = await client.callTool({ name, arguments: args })
    return { isError: !!r.isError, text: r.content?.[0]?.text ?? '' }
  }
}

describe('page access', () => {
  it('does not name the views of a database to a member who cannot open it', async () => {
    const database = (await ada.post('/api/pages', { title: 'Hidden table', kind: 'database', workspaceId: second })).id
    await ada.post(`/api/databases/${database}/views`, { name: 'Quokka board', type: 'board' })
    const call = await tools(ben)
    for (const name of ['update_view', 'delete_view']) {
      const r = await call(name, { database_id: database, view: 'nothing' })
      expect(r.isError).toBe(true)
      expect(r.text).not.toContain('Quokka')
      expect(r.text).not.toContain('Table')
    }
    // Someone who can open it still gets the names, to correct a typing mistake.
    const mine = await (await tools(ada))('update_view', { database_id: database, view: 'nothing' })
    expect(mine.text).toContain('Quokka board')
  })

  it('shows a member the people of the database’s workspace, not everyone in the install', async () => {
    const { link } = await ada.post('/api/invites', { email: 'dee@example.com', workspaceIds: [second] })
    const dee = anyone()
    await dee.post('/api/auth/accept-invite', { token: link.split('/invite/')[1], name: 'Dee Tools', password: 'a long password 3' })
    const database = (await ada.post('/api/pages', { title: 'People table', kind: 'database', workspaceId: first })).id
    const names = (d: any) => d.people.map((p: any) => p.name).sort()
    expect(names(await ben.get(`/api/databases/${database}`))).toEqual(['Ada Owner', 'Ben Member'])
    // A person given by name is found only among those people.
    const who = (await ada.post(`/api/databases/${database}/properties`, { name: 'Who', type: 'person' })).id
    expect(await status(ben, 'POST', `/api/databases/${database}/rows`, { title: 'Row', props: { [who]: ['Dee Tools'] } })).toBe(400)
    expect(await status(ben, 'POST', `/api/databases/${database}/rows`, { title: 'Row', props: { [who]: ['dee@example.com'] } })).toBe(400)
    expect(await status(ben, 'POST', `/api/databases/${database}/rows`, { title: 'Row', props: { [who]: ['Ada Owner'] } })).toBe(200)
  })

  it('shows a visitor of a shared link only the people its rows name', async () => {
    const database = (await ada.post('/api/pages', { title: 'Shared table', kind: 'database', workspaceId: first })).id
    const who = (await ada.post(`/api/databases/${database}/properties`, { name: 'Who', type: 'person' })).id
    await ada.post(`/api/databases/${database}/rows`, { title: 'Row', props: { [who]: [benId] } })
    const { publicId } = await ada.put(`/api/pages/${database}/public`, { on: true })
    const page = await anyone().get(`/api/public/${publicId}`)
    expect(page.database.people.map((p: any) => p.name)).toEqual(['Ben Member'])
    const direct = await anyone().get(`/api/public-database/${publicId}/${database}`)
    expect(direct.people.map((p: any) => p.name)).toEqual(['Ben Member'])
    expect(JSON.stringify(page)).not.toContain('example.com')
  })

  it('shows related rows only to someone who may open the database they are in', async () => {
    const tasks = (await ada.post('/api/pages', { title: 'Tasks', kind: 'database', workspaceId: first })).id
    const projects = (await ada.post('/api/pages', { title: 'Projects', kind: 'database', workspaceId: first })).id
    const project = (await ada.post(`/api/databases/${projects}/rows`, { title: 'Narwhal launch' })).id
    const rel = (
      await ada.post(`/api/databases/${tasks}/properties`, { name: 'Project', type: 'relation', relation: { databaseId: projects } })
    ).id
    const count = (
      await ada.post(`/api/databases/${tasks}/properties`, {
        name: 'Projects named',
        type: 'rollup',
        rollup: { relationId: rel, targetId: 'title', fn: 'show' },
      })
    ).id
    await ada.post(`/api/databases/${tasks}/rows`, { title: 'Task', props: { [rel]: [project] } })
    const { publicId } = await ada.put(`/api/pages/${tasks}/public`, { on: true })
    const text = async (c: Client, path: string) => JSON.stringify(await c.get(path))
    expect(await text(ben, `/api/databases/${tasks}`)).toContain('Narwhal launch')
    // The link shares Tasks, not Projects.
    expect(await text(anyone(), `/api/public/${publicId}`)).not.toContain('Narwhal launch')

    await ada.post(`/api/pages/${projects}/move`, { workspaceId: second })
    const forBen = await ben.get(`/api/databases/${tasks}`)
    expect(JSON.stringify(forBen)).not.toContain('Narwhal launch')
    expect(forBen.rows[0].computed[count]).toBeNull()
    expect(await text(ada, `/api/databases/${tasks}`)).toContain('Narwhal launch')
  })

  it('copies a page only to a place a new page could go', async () => {
    const page = (await ada.post('/api/pages', { title: 'Template', workspaceId: first })).id
    const gone = (await ada.post('/api/pages', { title: 'Gone', workspaceId: first })).id
    await ada.del(`/api/pages/${gone}`)
    expect(await status(ada, 'POST', '/api/pages', { templateId: page, parentId: gone })).toBe(400)
    const table = (await ada.post('/api/pages', { title: 'Table', kind: 'database', workspaceId: first })).id
    const other = (await ada.post('/api/pages', { title: 'Other table', kind: 'database', workspaceId: first })).id
    expect(await status(ada, 'POST', '/api/pages', { templateId: other, parentId: table })).toBe(400)
    expect(await status(ada, 'POST', '/api/pages', { templateId: page, parentId: table })).toBe(200)
  })

  it('serves a shared link’s files to a visitor, signed in or not, and nothing from its trash', async () => {
    const page = (await ada.post('/api/pages', { title: 'Shared', workspaceId: second })).id
    const sub = (await ada.post('/api/pages', { title: 'Sub', parentId: page })).id
    const upload = async (pageId: string) =>
      (
        await (
          await ada.raw('POST', `/api/files?name=z.png&pageId=${pageId}`, new Uint8Array([1, 2, 3]), { 'Content-Type': 'image/png' })
        ).json()
      ).url as string
    const top = await upload(page)
    const below = await upload(sub)
    const { publicId } = await ada.put(`/api/pages/${page}/public`, { on: true })
    expect(await status(anyone(), 'GET', top)).toBe(404)
    expect(await status(anyone(), 'GET', `${top}?share=${publicId}`)).toBe(200)
    expect(await status(anyone(), 'GET', `${below}?share=${publicId}`)).toBe(200)
    // Ben is signed in but not in this workspace: the link works for him as for anyone.
    expect(await status(ben, 'GET', top)).toBe(404)
    expect(await status(ben, 'GET', `${top}?share=${publicId}`)).toBe(200)
    await ada.del(`/api/pages/${sub}`)
    expect(await status(anyone(), 'GET', `/api/public/${publicId}/${sub}`)).toBe(404)
    expect(await status(anyone(), 'GET', `${below}?share=${publicId}`)).toBe(404)
    await ada.put(`/api/pages/${page}/public`, { on: false })
    expect(await status(anyone(), 'GET', `${top}?share=${publicId}`)).toBe(404)
  })

  it('opens through a shared link only that page and the pages under it', async () => {
    const root = (await ada.post('/api/pages', { title: 'Root', workspaceId: first })).id
    const sub = (await ada.post('/api/pages', { title: 'Sub', parentId: root })).id
    const outside = (await ada.post('/api/pages', { title: 'Outside', workspaceId: first })).id
    const { publicId } = await ada.put(`/api/pages/${root}/public`, { on: true })
    const shared = await anyone().get(`/api/public/${publicId}`)
    expect(shared.tree.map((p: any) => p.title).sort()).toEqual(['Root', 'Sub'])
    expect(await status(anyone(), 'GET', `/api/public/${publicId}/${sub}`)).toBe(200)
    expect(await status(anyone(), 'GET', `/api/public/${publicId}/${outside}`)).toBe(404)
    expect(await status(anyone(), 'GET', `/api/public-database/${publicId}/${outside}`)).toBe(404)
  })
})
