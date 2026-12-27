import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, harness, member, owner, type Harness } from './helpers.ts'
import { frontPage } from '../server/main.ts'

let h: Harness
let ada: Client
let ben: Client

beforeAll(async () => {
  h = await harness()
  ada = await owner(h)
  ben = await member(h, ada)
})
afterAll(() => h.close())

describe('sign-in', () => {
  it('refuses a second setup and a wrong password', async () => {
    const c = new Client(h.app)
    expect((await c.raw('POST', '/api/auth/setup', { name: 'X', email: 'x@example.com', password: 'long enough pw' })).status).toBe(403)
    expect((await c.raw('POST', '/api/auth/sign-in', { email: 'ada@example.com', password: 'wrong password' })).status).toBe(401)
    expect((await c.raw('GET', '/api/tree')).status).toBe(401)
  })
  it('refuses a change that does not come from the app', async () => {
    const res = await ada.raw('POST', '/api/pages', { title: 'x' }, { Origin: 'https://evil.example' })
    expect(res.status).toBe(403)
  })
  it('lets only an owner invite', async () => {
    expect((await ben.raw('POST', '/api/invites', { email: 'c@example.com' })).status).toBe(403)
  })
  it('uses an invitation once', async () => {
    const { link } = await ada.post('/api/invites', { email: 'cy@example.com' })
    const token = link.split('/invite/')[1]
    const c = new Client(h.app)
    await c.post('/api/auth/accept-invite', { token, name: 'Cy', password: 'a long password 1' })
    expect((await c.raw('POST', '/api/auth/accept-invite', { token, name: 'Cy', password: 'a long password 2' })).status).toBe(400)
  })
})

describe('pages', () => {
  it('creates, nests, moves and trashes pages', async () => {
    const a = (await ada.post('/api/pages', { title: 'A' })).id
    const b = (await ada.post('/api/pages', { title: 'B', parentId: a })).id
    const c = (await ada.post('/api/pages', { title: 'C', parentId: b })).id
    let tree = await ben.get('/api/tree')
    expect(tree.filter((p: any) => [a, b, c].includes(p.id))).toHaveLength(3)
    // A page cannot move under its own sub page.
    expect((await ada.raw('POST', `/api/pages/${a}/move`, { parentId: c })).status).toBe(400)
    await ada.post(`/api/pages/${c}/move`, { parentId: null })
    expect((await ada.get(`/api/pages/${c}`)).parentId).toBeNull()
    await ada.del(`/api/pages/${a}`)
    tree = await ada.get('/api/tree')
    expect(tree.some((p: any) => p.id === a || p.id === b)).toBe(false)
    expect((await ada.get('/api/trash')).some((p: any) => p.id === a)).toBe(true)
    await ada.post(`/api/pages/${a}/restore`)
    expect((await ada.get('/api/tree')).some((p: any) => p.id === b)).toBe(true)
  })

  it('keeps a private page from other members, with its sub pages', async () => {
    const p = (await ada.post('/api/pages', { title: 'Secret', private: true })).id
    const child = (await ada.post('/api/pages', { title: 'Secret child', parentId: p })).id
    expect((await ben.get('/api/tree')).some((x: any) => x.id === p || x.id === child)).toBe(false)
    expect((await ben.raw('GET', `/api/pages/${child}`)).status).toBe(404)
    expect((await ben.raw('GET', `/api/pages/${child}/content`)).status).toBe(404)
    expect(await ben.get('/api/search?q=Secret')).toHaveLength(0)
    await ada.post(`/api/pages/${p}/move`, { private: false })
    expect((await ben.get(`/api/pages/${child}`)).title).toBe('Secret child')
  })

  it('stores Markdown content, finds it in search and keeps history', async () => {
    const id = (await ada.post('/api/pages', { title: 'Plan', markdown: '# Goals\n\n- ship the **zebra** feature\n- [ ] test it' })).id
    const c = await ada.get(`/api/pages/${id}/content`)
    expect(c.markdown).toContain('**zebra**')
    expect(c.markdown).toContain('- [ ] test it')
    const hits = await ben.get('/api/search?q=zebra')
    expect(hits[0].id).toBe(id)
    await h.ctx.collab.setContent(
      id,
      { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Replaced' }] }] },
      null,
    )
    expect((await ada.get(`/api/pages/${id}/content`)).markdown).toBe('Replaced')
    const versions = await ada.get(`/api/pages/${id}/versions`)
    expect(versions.length).toBeGreaterThan(0)
  })

  it('copies a page with its sub pages', async () => {
    const a = (await ada.post('/api/pages', { title: 'Original', markdown: 'body text' })).id
    await ada.post('/api/pages', { title: 'Child', parentId: a })
    const copy = (await ada.post(`/api/pages/${a}/duplicate`)).id
    const tree = await ada.get('/api/tree')
    expect(tree.find((p: any) => p.id === copy).title).toBe('Original (copy)')
    expect(tree.filter((p: any) => p.parentId === copy)).toHaveLength(1)
    expect((await ada.get(`/api/pages/${copy}/content`)).markdown).toBe('body text')
  })

  it('shares a page by link, read only, with its sub pages and nothing else', async () => {
    const a = (await ada.post('/api/pages', { title: 'Shared', markdown: 'hello world' })).id
    const child = (await ada.post('/api/pages', { title: 'Shared child', parentId: a })).id
    const other = (await ada.post('/api/pages', { title: 'Not shared' })).id
    const { publicId } = await ada.put(`/api/pages/${a}/public`, { on: true })
    const anon = new Client(h.app)
    expect((await anon.get(`/api/public/${publicId}`)).title).toBe('Shared')
    expect((await anon.get(`/api/public/${publicId}/${child}`)).title).toBe('Shared child')
    expect((await anon.raw('GET', `/api/public/${publicId}/${other}`)).status).toBe(404)
    await ada.put(`/api/pages/${a}/public`, { on: false })
    expect((await anon.raw('GET', `/api/public/${publicId}`)).status).toBe(404)
  })

  it('lists the pages of a public link, without private, deleted or outside pages', async () => {
    const root = (await ada.post('/api/pages', { title: 'Help' })).id
    const guide = (await ada.post('/api/pages', { title: 'Guide', parentId: root })).id
    const step = (await ada.post('/api/pages', { title: 'Step', parentId: guide })).id
    const gone = (await ada.post('/api/pages', { title: 'Gone', parentId: root })).id
    await ada.del(`/api/pages/${gone}`)
    const outside = (await ada.post('/api/pages', { title: 'Outside' })).id
    const { publicId } = await ada.put(`/api/pages/${root}/public`, { on: true })
    await h.ctx.db.query('update pages set private_to = created_by where id = $1', [guide])
    const anon = new Client(h.app)
    let tree = (await anon.get(`/api/public/${publicId}`)).tree
    expect(tree.map((p: any) => p.title)).toEqual(['Help'])
    await h.ctx.db.query('update pages set private_to = null where id = $1', [guide])
    tree = (await anon.get(`/api/public/${publicId}/${step}`)).tree
    expect(tree.map((p: any) => p.title).sort()).toEqual(['Guide', 'Help', 'Step'])
    expect(tree.find((p: any) => p.id === root).parentId).toBeNull()
    expect(tree.some((p: any) => p.id === outside || p.id === gone)).toBe(false)
  })

  it('sends a signed-out visitor to the public front page only when one is set', () => {
    const id = 'ab12'.repeat(12)
    expect(frontPage(null, '/', false)).toEqual({ indexable: false })
    expect(frontPage(id, '/', false)).toEqual({ redirect: `/s/${id}`, indexable: false })
    expect(frontPage(id, '/', true)).toEqual({ indexable: false })
    expect(frontPage(id, `/s/${id}/abc`, false)).toEqual({ indexable: true })
    expect(frontPage(id, `/s/${'cd34'.repeat(12)}`, false)).toEqual({ indexable: false })
    expect(frontPage(id, '/p/abc', true)).toEqual({ indexable: false })
  })

  it('threads comments', async () => {
    const a = (await ada.post('/api/pages', { title: 'Talk' })).id
    const t = (await ada.post(`/api/pages/${a}/comments`, { body: 'First', quote: 'some text' })).id
    await ben.post(`/api/pages/${a}/comments`, { body: 'Reply', threadId: t })
    expect((await ben.raw('PATCH', `/api/comments/${t}`, { body: 'hijack' })).status).toBe(403)
    await ben.patch(`/api/comments/${t}`, { resolved: true })
    const list = await ada.get(`/api/pages/${a}/comments`)
    expect(list).toHaveLength(2)
    expect(list[0].resolved_at).not.toBeNull()
  })

  it('stores a file and only serves pictures inline', async () => {
    const a = (await ada.post('/api/pages', { title: 'Files' })).id
    const res = await ada.raw('POST', `/api/files?name=evil.html&pageId=${a}`, new TextEncoder().encode('<script>1</script>'), {
      'Content-Type': 'text/html',
    })
    const f = await res.json()
    const got = await ben.raw('GET', f.url)
    expect(got.headers.get('content-disposition')).toMatch(/^attachment/)
    expect(got.headers.get('content-type')).toBe('application/octet-stream')
    expect((await new Client(h.app).raw('GET', f.url)).status).toBe(404)
  })

  it('exports and imports Markdown', async () => {
    const a = (await ada.post('/api/pages', { title: 'Export me', markdown: 'Some *text*.' })).id
    const md = await (await ada.raw('GET', `/api/pages/${a}/export?format=md`)).text()
    expect(md).toBe('# Export me\n\nSome *text*.\n')
    const res = await ada.raw('POST', '/api/import?name=Notes.md', new TextEncoder().encode('# Imported title\n\nBody here.'), {
      'Content-Type': 'text/markdown',
    })
    const { pageIds } = await res.json()
    expect((await ada.get(`/api/pages/${pageIds[0]}`)).title).toBe('Imported title')
    const zip = await ada.raw('GET', `/api/pages/${a}/export?format=zip`)
    expect(zip.headers.get('content-type')).toBe('application/zip')
  })
})
