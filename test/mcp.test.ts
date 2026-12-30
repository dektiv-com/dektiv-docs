import { createHash } from 'node:crypto'
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { editAccess } from '../server/access.ts'
import type { User } from '../server/context.ts'
import { BASE, Client, harness, owner, type Harness } from './helpers.ts'

let h: Harness
let ada: Client

beforeAll(async () => {
  h = await harness()
  ada = await owner(h)
})
afterAll(() => h.close())

async function connect(token: string) {
  const client = new McpClient({ name: 'test', version: '1' })
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    fetch: ((input: any, init: any) => h.app.request(input, init)) as never,
  })
  await client.connect(transport)
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r: any = await client.callTool({ name, arguments: args })
    const text = r.content[0].text
    if (r.isError) throw new Error(text)
    return JSON.parse(text)
  }
  return { client, call }
}

describe('OAuth', () => {
  it('walks an app through registration, consent and tokens', async () => {
    const meta = await ada.get('/.well-known/oauth-authorization-server')
    expect(meta.code_challenge_methods_supported).toEqual(['S256'])
    const reg = await new Client(h.app).post('/oauth/register', { client_name: 'Test app', redirect_uris: ['https://app.example/cb'] })
    const verifier = 'v'.repeat(50)
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const params = new URLSearchParams({
      client_id: reg.client_id,
      redirect_uri: 'https://app.example/cb',
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 's1',
      scope: 'read',
    })
    // Without a session the consent page sends you to sign in.
    expect((await new Client(h.app).raw('GET', `/oauth/authorize?${params}`)).status).toBe(302)
    const consent = await ada.raw('GET', `/oauth/authorize?${params}`)
    expect(await consent.text()).toContain('Connect Test app?')
    // A return address the app did not register is refused on the page, not redirected to.
    const bad = new URLSearchParams(params)
    bad.set('redirect_uri', 'https://evil.example/cb')
    expect((await ada.raw('GET', `/oauth/authorize?${bad}`)).status).toBe(400)
    const form = new URLSearchParams(params)
    form.set('decision', 'allow')
    const allowed = await ada.raw('POST', '/oauth/authorize', form, { 'Content-Type': 'application/x-www-form-urlencoded' })
    const back = new URL(allowed.headers.get('location')!)
    expect(back.searchParams.get('state')).toBe('s1')
    const code = back.searchParams.get('code')!
    const tokenCall = (body: Record<string, string>) =>
      new Client(h.app).raw('POST', '/oauth/token', new URLSearchParams(body), { 'Content-Type': 'application/x-www-form-urlencoded' })
    const wrong = await tokenCall({
      grant_type: 'authorization_code',
      code,
      client_id: reg.client_id,
      redirect_uri: 'https://app.example/cb',
      code_verifier: 'x'.repeat(50),
    })
    expect(wrong.status).toBe(400)
    // The code was spent by the failed try, so the right verifier fails too.
    const again = await tokenCall({
      grant_type: 'authorization_code',
      code,
      client_id: reg.client_id,
      redirect_uri: 'https://app.example/cb',
      code_verifier: verifier,
    })
    expect(again.status).toBe(400)

    const allowed2 = await ada.raw('POST', '/oauth/authorize', form, { 'Content-Type': 'application/x-www-form-urlencoded' })
    const code2 = new URL(allowed2.headers.get('location')!).searchParams.get('code')!
    const tokens = await (
      await tokenCall({
        grant_type: 'authorization_code',
        code: code2,
        client_id: reg.client_id,
        redirect_uri: 'https://app.example/cb',
        code_verifier: verifier,
      })
    ).json()
    expect(tokens.scope).toBe('read')
    const { client } = await connect(tokens.access_token)
    const names = (await client.listTools()).tools.map((t) => t.name)
    // A read-only connection is not offered the tools that change things.
    expect(names).toContain('search')
    expect(names).not.toContain('create_page')
    const refreshed = await (
      await tokenCall({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: reg.client_id })
    ).json()
    expect(refreshed.access_token).not.toBe(tokens.access_token)
    expect((await tokenCall({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token })).status).toBe(400)
    expect((await new Client(h.app, tokens.access_token).raw('POST', '/mcp', {})).status).toBe(401)
  })

  it('answers 401 with the metadata address when there is no token', async () => {
    const res = await new Client(h.app).raw('POST', '/mcp', {})
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toContain('/.well-known/oauth-protected-resource/mcp')
  })
})

describe('MCP tools', () => {
  it('reads and edits pages and databases', async () => {
    const { token } = await ada.post('/api/tokens', { name: 'test' })
    const { call } = await connect(token)
    const page = await call('create_page', { title: 'Meeting notes', markdown: '## Agenda\n\n- budget\n- hiring' })
    await call('update_page', { page_id: page.id, edits: [{ old_text: '- hiring', new_text: '- hiring plan\n- **offsite**' }] })
    await call('update_page', { page_id: page.id, append_markdown: 'Next meeting on Friday.' })
    const read = await call('get_page', { page_id: page.id })
    expect(read.markdown).toContain('- hiring plan')
    expect(read.markdown).toContain('**offsite**')
    expect(read.markdown.endsWith('Next meeting on Friday.')).toBe(true)
    await expect(call('update_page', { page_id: page.id, edits: [{ old_text: 'not there', new_text: 'x' }] })).rejects.toThrow(
      /exactly once/,
    )
    expect((await call('search', { query: 'offsite' }))[0].id).toBe(page.id)

    const db = await call('create_database', {
      title: 'Content',
      title_property_name: 'Idea',
      properties: [
        {
          name: 'Status',
          type: 'status',
          options: [
            { name: 'Idea', group: 'todo' },
            { name: 'Drafting', group: 'in_progress' },
            { name: 'Posted', group: 'done' },
          ],
        },
        { name: 'Channel', type: 'multi_select', options: [{ name: 'LinkedIn' }, { name: 'X' }] },
        { name: 'Publish date', type: 'date' },
      ],
      views: [
        { name: 'By status', type: 'board', group_by: 'Status' },
        { name: 'Calendar', type: 'calendar', date_property: 'Publish date' },
      ],
    })
    expect(db.views.map((v: any) => v.type)).toEqual(['table', 'board', 'calendar'])
    const made = await call('create_rows', {
      database_id: db.id,
      rows: [
        {
          title: 'Intro post',
          properties: { Status: 'Posted', Channel: ['LinkedIn', 'X'], 'Publish date': '2027-01-05' },
          markdown: 'Draft text.',
        },
        { title: 'CV tip', properties: { Status: 'Drafting', Channel: ['LinkedIn'] } },
      ],
    })
    await call('update_rows', { rows: [{ row_id: made.created[1].id, properties: { Status: 'Posted', 'Publish date': '2027-01-12' } }] })
    const q = await call('query_database', {
      database_id: db.id,
      filter: { conditions: [{ property: 'Status', operator: 'is', value: 'Posted' }] },
      sorts: [{ property: 'Publish date', direction: 'desc' }],
    })
    expect(q.rows.map((r: any) => r.title)).toEqual(['CV tip', 'Intro post'])
    expect(q.rows[1].properties).toMatchObject({ Status: 'Posted', Channel: 'LinkedIn, X', 'Publish date': '2027-01-05' })
    const row = await call('get_page', { page_id: made.created[0].id })
    expect(row.markdown).toBe('Draft text.')
    expect(row.properties.Status).toBe('Posted')

    await call('update_database', {
      database_id: db.id,
      add_properties: [{ name: 'Link', type: 'url' }],
      update_properties: [{ property: 'Channel', name: 'Channels' }],
    })
    const d = await call('get_database', { database_id: db.id })
    expect(d.properties.map((p: any) => p.name)).toEqual(['Idea', 'Status', 'Channels', 'Publish date', 'Link'])
    await call('update_view', {
      database_id: db.id,
      view: 'By status',
      filter: { conditions: [{ property: 'Channels', operator: 'contains', value: 'X' }] },
    })
    expect((await call('query_database', { database_id: db.id, view: 'By status' })).total).toBe(1)

    await call('delete_page', { page_id: page.id })
    expect((await call('get_page', { page_id: page.id })).in_trash).toBe(true)
    const c = await call('add_comment', { page_id: made.created[0].id, body: 'Looks good' })
    await call('resolve_comment', { comment_id: c.id })
    expect((await call('list_comments', { page_id: made.created[0].id }))[0].resolved).toBe(true)
  })

  // What the browser editor stores: a comment's anchor, colours and alignment, none of which Markdown carries.
  const text = (t: string, ...marks: any[]) => ({ type: 'text', text: t, ...(marks.length ? { marks } : {}) })
  const marksOf = (node: any, out: any[] = []): any[] => {
    for (const m of node.marks ?? []) out.push({ on: node.text, ...m })
    for (const c of node.content ?? []) marksOf(c, out)
    return out
  }

  it('keeps a comment anchored, colours and alignment when a tool edits another part of the page', async () => {
    const { token } = await ada.post('/api/tokens', { name: 'partial edits' })
    const { call } = await connect(token)
    const page = await call('create_page', { title: 'Launch plan', markdown: 'Placeholder.' })
    const thread = (await ada.post(`/api/pages/${page.id}/comments`, { body: 'Is March firm?', quote: 'planned for March' })).id
    const comment = { type: 'comment', attrs: { threadId: thread } }
    const red = { type: 'textStyle', attrs: { color: '#b91c1c' } }
    const yellow = { type: 'highlight', attrs: { color: '#fde68a' } }
    await h.ctx.collab.setContent(
      page.id,
      {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [text('The launch is '), text('planned for March', comment), text('.')] },
          { type: 'paragraph', content: [text('Budget is '), text('over', red), text(' and '), text('needs a look', yellow), text('.')] },
          { type: 'paragraph', attrs: { textAlign: 'center' }, content: [text('Centred line')] },
          { type: 'paragraph', content: [text('Notes go here.')] },
        ],
      },
      null,
    )
    const stored = async () => (await ada.get(`/api/pages/${page.id}/content`)).content
    const before = await stored()

    await call('update_page', { page_id: page.id, append_markdown: 'Added by a tool.' })
    let after = await stored()
    expect(marksOf(after)).toContainEqual({ on: 'planned for March', ...comment })
    expect(after.content.slice(0, 4)).toEqual(before.content)
    expect(after.content[4].content[0].text).toBe('Added by a tool.')

    await call('update_page', { page_id: page.id, edits: [{ old_text: 'Notes go here.', new_text: 'Notes go **here**.' }] })
    after = await stored()
    expect(after.content.slice(0, 3)).toEqual(before.content.slice(0, 3))
    expect(marksOf(after)).toEqual(
      expect.arrayContaining([
        { on: 'planned for March', ...comment },
        { on: 'over', ...red },
        { on: 'needs a look', ...yellow },
        { on: 'here', type: 'bold' },
      ]),
    )
    expect(after.content[2].attrs.textAlign).toBe('center')

    // Replacing the whole page is the one call that still drops them.
    await call('update_page', { page_id: page.id, markdown: (await call('get_page', { page_id: page.id })).markdown })
    after = await stored()
    expect(marksOf(after).filter((m) => m.type === 'comment' || m.type === 'textStyle' || m.attrs?.color)).toEqual([])
    expect(after.content[2].attrs?.textAlign ?? null).toBeNull()
  })

  it('refuses to change a locked page through MCP and through the API until it is unlocked', async () => {
    const { token } = await ada.post('/api/tokens', { name: 'locks' })
    const { call } = await connect(token)
    const page = await call('create_page', { title: 'Signed terms', markdown: 'Agreed on a day.' })
    // An edit before the lock, so the page has a version in its history to restore.
    await call('update_page', { page_id: page.id, edits: [{ old_text: 'a day', new_text: 'Monday' }] })
    await ada.patch(`/api/pages/${page.id}`, { locked: true })
    const locked = await call('get_page', { page_id: page.id })
    expect(locked.locked).toBe(true)
    const adaUser = (await h.ctx.db.query(`select id from users where email = 'ada@example.com'`)).rows[0].id
    const viewer = { id: adaUser, workspaces: [locked.workspace_id] } as User

    for (const change of [
      { markdown: 'Rewritten.' },
      { append_markdown: 'One more line.' },
      { edits: [{ old_text: 'Monday', new_text: 'Tuesday' }] },
      { title: 'Unsigned terms' },
      { icon: '📝' },
      // The lock is checked before anything is written, so the title does not change either.
      { title: 'Half done', append_markdown: 'One more line.' },
    ])
      await expect(call('update_page', { page_id: page.id, ...change })).rejects.toThrow(/locked/)

    for (const body of [{ title: 'Unsigned terms' }, { icon: '📝' }, { cover: 'blue' }])
      expect((await ada.raw('PATCH', `/api/pages/${page.id}`, body)).status).toBe(423)
    const versions = await ada.get(`/api/pages/${page.id}/versions`)
    expect(versions.length).toBeGreaterThan(0)
    expect((await ada.raw('POST', `/api/pages/${page.id}/versions/${versions[0].id}/restore`)).status).toBe(423)
    // The live editor may watch a locked page but not write to it.
    expect(await editAccess(h.ctx.db, viewer, page.id)).toBe('read')

    const read = await call('get_page', { page_id: page.id })
    expect(read).toMatchObject({ title: 'Signed terms', icon: null, markdown: 'Agreed on Monday.' })

    // Comments, and the settings that are not the page's words, still work.
    await call('add_comment', { page_id: page.id, body: 'Seen.' })
    await ada.patch(`/api/pages/${page.id}`, { fullWidth: true })

    // Unlocking is allowed, and the same call may change the title.
    await ada.patch(`/api/pages/${page.id}`, { locked: false, title: 'Draft terms' })
    expect(await editAccess(h.ctx.db, viewer, page.id)).toBe('edit')
    await call('update_page', { page_id: page.id, edits: [{ old_text: 'Monday', new_text: 'Tuesday' }] })
    expect(await call('get_page', { page_id: page.id })).toMatchObject({ title: 'Draft terms', markdown: 'Agreed on Tuesday.' })
  })

  it('refuses to change the values of a locked database row', async () => {
    const { token } = await ada.post('/api/tokens', { name: 'locked rows' })
    const { call } = await connect(token)
    const db = await call('create_database', { title: 'Decisions', properties: [{ name: 'Owner', type: 'text' }] })
    const made = await call('create_rows', { database_id: db.id, rows: [{ title: 'Pricing', properties: { Owner: 'Ada' } }] })
    const row = made.created[0].id
    await ada.patch(`/api/pages/${row}`, { locked: true })
    await expect(call('update_rows', { rows: [{ row_id: row, properties: { Owner: 'Ben' } }] })).rejects.toThrow(/locked/)
    expect((await ada.raw('PATCH', `/api/rows/${row}`, { props: {}, title: 'Prices' })).status).toBe(423)
    expect((await call('get_page', { page_id: row })).properties.Owner).toBe('Ada')
  })
})
