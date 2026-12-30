// The OAuth server for AI apps: what it refuses. The happy path is in mcp.test.ts.
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BASE, Client, harness, owner, type Harness } from './helpers.ts'

let h: Harness
let ada: Client
const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' }
const CB = 'https://app.example/cb'
const verifier = 'v'.repeat(50)
const challenge = createHash('sha256').update(verifier).digest('base64url')

beforeAll(async () => {
  h = await harness()
  ada = await owner(h)
})
afterAll(() => h.close())

// Each caller gets its own address, so the limits of one test do not reach the next.
let caller = 0
const from = () => ({ 'X-Forwarded-For': `203.0.113.${++caller}` })
const anyone = () => new Client(h.app)

const register = async (redirect_uris = [CB], headers = from()) => {
  const res = await anyone().raw('POST', '/oauth/register', { client_name: 'Test app', redirect_uris }, headers)
  return { status: res.status, body: (await res.json()) as any }
}
const token = (body: Record<string, string>, headers: Record<string, string> = from()) =>
  anyone().raw('POST', '/oauth/token', new URLSearchParams(body), { ...FORM, ...headers })
const revoke = (body: Record<string, string>) => anyone().raw('POST', '/oauth/revoke', new URLSearchParams(body), { ...FORM, ...from() })

async function consent(clientId: string, extra: Record<string, string> = {}, redirect = CB) {
  const form = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'read',
    decision: 'allow',
    ...extra,
  })
  return ada.raw('POST', '/oauth/authorize', form, FORM)
}
const codeFor = async (clientId: string) => new URL((await consent(clientId)).headers.get('location')!).searchParams.get('code')!
const exchange = (clientId: string, code: string, extra: Record<string, string> = {}) =>
  token({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: CB, code_verifier: verifier, ...extra })

async function connected() {
  const id = (await register()).body.client_id as string
  const tokens = (await (await exchange(id, await codeFor(id))).json()) as any
  return { id, tokens }
}
const works = async (accessToken: string) => (await new Client(h.app, accessToken).raw('POST', '/mcp', {})).status !== 401

describe('OAuth refusals', () => {
  it('refuses a return address that carries a name and password', async () => {
    expect((await register(['https://user:pass@app.example/cb'])).status).toBe(400)
    expect((await register(['https://app.example/cb#part'])).status).toBe(400)
    expect((await register(['http://app.example/cb'])).status).toBe(400)
  })

  it('lets a loopback return address change its port and nothing else', async () => {
    const id = (await register(['http://127.0.0.1:3000/cb?app=1'])).body.client_id
    expect((await consent(id, {}, 'http://127.0.0.1:4555/cb?app=1')).status).toBe(302)
    expect((await consent(id, {}, 'http://127.0.0.1:4555/cb?app=2')).status).toBe(400)
    expect((await consent(id, {}, 'http://127.0.0.1:4555/other?app=1')).status).toBe(400)
  })

  it('refuses a code verifier of the wrong shape', async () => {
    const id = (await register()).body.client_id
    expect((await exchange(id, await codeFor(id), { code_verifier: 'short' })).status).toBe(400)
    expect((await exchange(id, await codeFor(id), { code_verifier: `${'v'.repeat(49)}!` })).status).toBe(400)
  })

  it('ends the connection when a code is used a second time', async () => {
    const id = (await register()).body.client_id
    const code = await codeFor(id)
    const tokens = (await (await exchange(id, code)).json()) as any
    expect(await works(tokens.access_token)).toBe(true)
    expect((await exchange(id, code)).status).toBe(400)
    expect(await works(tokens.access_token)).toBe(false)
  })

  it('ends the connection when a refresh token is used a second time', async () => {
    const { id, tokens } = await connected()
    const refresh = (t: string) => token({ grant_type: 'refresh_token', refresh_token: t, client_id: id })
    const next = (await (await refresh(tokens.refresh_token)).json()) as any
    expect(await works(next.access_token)).toBe(true)
    // Someone holds a copy of the first refresh token. Nobody can tell who is the app, so both lose access.
    expect((await refresh(tokens.refresh_token)).status).toBe(400)
    expect(await works(next.access_token)).toBe(false)
    expect((await refresh(next.refresh_token)).status).toBe(400)
  })

  it('gives one new pair when a refresh token is sent twice at once', async () => {
    const { id, tokens } = await connected()
    const refresh = () => token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: id })
    const both = await Promise.all([refresh(), refresh()])
    expect(both.filter((r) => r.status === 200).length).toBeLessThanOrEqual(1)
  })

  it('needs the app to say who it is when it refreshes', async () => {
    const { id, tokens } = await connected()
    const other = (await register()).body.client_id
    expect((await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token })).status).toBe(400)
    expect((await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: other })).status).toBe(400)
    // A wrong guess at the app does not spend the token.
    expect((await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: id })).status).toBe(200)
  })

  it('gives tokens only for this server', async () => {
    const id = (await register()).body.client_id
    expect((await consent(id, { resource: 'https://other.example/mcp' })).status).toBe(400)
    expect((await exchange(id, await codeFor(id), { resource: 'https://other.example/mcp' })).status).toBe(400)
    const tokens = (await (await exchange(id, await codeFor(id), { resource: `${BASE}/mcp` })).json()) as any
    expect(await works(tokens.access_token)).toBe(true)
    const bad = await token({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: id,
      resource: 'https://other.example/mcp',
    })
    expect(bad.status).toBe(400)
    // A token written for another server is not accepted here, whoever wrote the row.
    await h.ctx.db.query(`update oauth_tokens set resource = 'https://other.example/mcp' where client_id = $1`, [id])
    expect(await works(tokens.access_token)).toBe(false)
  })

  it('revokes a token only for the app it was given to', async () => {
    const { id, tokens } = await connected()
    const other = (await register()).body.client_id
    await revoke({ token: tokens.refresh_token })
    await revoke({ token: tokens.refresh_token, client_id: other })
    expect(await works(tokens.access_token)).toBe(true)
    expect((await revoke({ token: tokens.refresh_token, client_id: id })).status).toBe(200)
    expect(await works(tokens.access_token)).toBe(false)
    // An unknown token gets the same answer, as RFC 7009 asks.
    expect((await revoke({ token: 'nothing', client_id: id })).status).toBe(200)
  })

  it('tells an app with no token which scopes to ask for', async () => {
    const res = await anyone().raw('POST', '/mcp', {})
    expect(res.headers.get('www-authenticate')).toContain('scope="read write"')
  })

  it('limits how often one address may register and ask for tokens', async () => {
    const one = from()
    let last = 0
    for (let i = 0; i < 21; i++) last = (await register([CB], one)).status
    expect(last).toBe(429)
    expect((await register()).status).toBe(201)
    const two = from()
    for (let i = 0; i < 61; i++) last = (await token({ grant_type: 'refresh_token', refresh_token: 'x', client_id: 'y' }, two)).status
    expect(last).toBe(429)
  })
})
