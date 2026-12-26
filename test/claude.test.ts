import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mentionsClaude } from '../server/claude.ts'
import { BASE, Client, harness, member, owner, type Harness } from './helpers.ts'

let h: Harness
let ada: Client
let ben: Client
let server: Server
let status = 200
const fired: Array<{ auth: string | undefined; text: string }> = []

beforeAll(async () => {
  // Stands in for the address that starts Claude.
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => (raw += d))
    req.on('end', () => {
      fired.push({ auth: req.headers.authorization, text: JSON.parse(raw).text })
      res.writeHead(status, { 'Content-Type': 'application/json' }).end('{}')
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const port = (server.address() as AddressInfo).port
  h = await harness({ fireUrl: `http://127.0.0.1:${port}/fire`, token: 'test-token' })
  ada = await owner(h)
  ben = await member(h, ada)
})
afterAll(async () => {
  await h.close()
  await new Promise((done) => server.close(done))
})

async function settled(pageId: string, commentId: string) {
  for (let i = 0; i < 100; i++) {
    const c = (await ada.get(`/api/pages/${pageId}/comments`)).find((x: any) => x.id === commentId)
    if (c.claude_state !== 'sending') return c
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('The mention was never settled.')
}

describe('@Claude mention', () => {
  it('reads a mention and leaves email addresses and other names alone', () => {
    expect(mentionsClaude('@Claude is this right?')).toBe(true)
    expect(mentionsClaude('What do you think, @claude?')).toBe(true)
    expect(mentionsClaude('Mail me at ada@claude.example')).toBe(false)
    expect(mentionsClaude('ask @claudette')).toBe(false)
    expect(mentionsClaude('Claude said so')).toBe(false)
  })

  it('tells Claude where a member mentioned it, without the words', async () => {
    const page = (await ada.post('/api/pages', { title: 'Plan', markdown: 'The secret plan' })).id
    const thread = (await ada.post(`/api/pages/${page}/comments`, { body: 'First thought' })).id
    expect(fired).toHaveLength(0)
    const reply = (await ben.post(`/api/pages/${page}/comments`, { body: '@Claude please check the sums', threadId: thread })).id
    expect((await settled(page, reply)).claude_state).toBe('sent')
    expect(fired).toHaveLength(1)
    expect(fired[0].auth).toBe('Bearer test-token')
    expect(fired[0].text).toContain(`page_id: ${page}`)
    expect(fired[0].text).toContain(`thread_id: ${thread}`)
    expect(fired[0].text).toContain(`comment_id: ${reply}`)
    expect(fired[0].text).not.toContain('sums')
    expect(fired[0].text).not.toContain('Plan')
  })

  it('does not call Claude for a comment written through MCP, and names the app', async () => {
    fired.length = 0
    const page = (await ada.post('/api/pages', { title: 'Loop' })).id
    const { token } = await ada.post('/api/tokens', { name: 'Helper' })
    const res = await h.app.request(`${BASE}/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'add_comment', arguments: { page_id: page, body: 'Done. Ask @Claude again if needed.' } },
      }),
    })
    expect(res.status).toBe(200)
    const list = await ada.get(`/api/pages/${page}/comments`)
    expect(list).toHaveLength(1)
    expect(list[0].via).toBe('Helper')
    expect(list[0].claude_state).toBeNull()
    await new Promise((r) => setTimeout(r, 100))
    expect(fired).toHaveLength(0)
  })

  it('refuses a mention from someone who is not signed in or cannot see the page', async () => {
    fired.length = 0
    const page = (await ada.post('/api/pages', { title: 'Mine', private: true })).id
    expect((await new Client(h.app).raw('POST', `/api/pages/${page}/comments`, { body: '@Claude hello' })).status).toBe(401)
    expect((await ben.raw('POST', `/api/pages/${page}/comments`, { body: '@Claude hello' })).status).not.toBe(200)
    await new Promise((r) => setTimeout(r, 100))
    expect(fired).toHaveLength(0)
  })

  it('marks the comment when Claude cannot be reached', async () => {
    status = 429
    const page = (await ada.post('/api/pages', { title: 'Busy' })).id
    const c = (await ada.post(`/api/pages/${page}/comments`, { body: '@Claude are you there?' })).id
    expect((await settled(page, c)).claude_state).toBe('failed')
    status = 200
  })

  it('only tells signed-in members that the mention is on', async () => {
    expect((await ada.get('/api/auth/state')).claudeMention).toBe(true)
    expect((await new Client(h.app).get('/api/auth/state')).claudeMention).toBe(false)
  })
})
