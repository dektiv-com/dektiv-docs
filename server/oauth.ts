// OAuth 2.1 for AI apps that connect to the MCP endpoint.
// An app registers itself (dynamic client registration), the member approves it on a consent page,
// and the app gets an access token and a refresh token. Public clients only, PKCE required.
import { createHash, timingSafeEqual } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { getCookie } from 'hono/cookie'
import * as auth from './auth.ts'
import { clientIp } from './app.ts'
import type { Ctx } from './context.ts'
import { newId, newToken, sha256 } from './ids.ts'

const CODE_MINUTES = 5
const ACCESS_HOURS = 1
const REFRESH_DAYS = 60
export const SCOPES = ['read', 'write']

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]']

function validRedirect(uri: string): boolean {
  try {
    const u = new URL(uri)
    if (u.hash || u.username || u.password) return false
    if (u.protocol === 'https:') return true
    return u.protocol === 'http:' && LOOPBACK.includes(u.hostname)
  } catch {
    return false
  }
}

// A loopback redirect may use any port (RFC 8252), and nothing else about it may differ. Others must match exactly.
function redirectMatches(registered: string[], given: string): boolean {
  if (registered.includes(given)) return true
  try {
    const g = new URL(given)
    if (g.protocol !== 'http:' || !LOOPBACK.includes(g.hostname) || g.hash || g.username || g.password) return false
    return registered.some((r) => {
      const u = new URL(r)
      return u.protocol === 'http:' && u.hostname === g.hostname && u.pathname === g.pathname && u.search === g.search
    })
  } catch {
    return false
  }
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>
:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:light-dark(#f7f7f5,#191919);color:light-dark(#222,#e8e8e6)}
main{max-width:26rem;margin:1rem;padding:1.5rem;border:1px solid light-dark(#ddd,#3a3a3a);border-radius:10px;background:light-dark(#fff,#222)}
h1{font-size:1.25rem;margin:0 0 .75rem}ul{padding-left:1.2rem}.row{display:flex;gap:.5rem;margin-top:1.25rem}
button{font:inherit;padding:.5rem 1rem;border-radius:6px;border:1px solid light-dark(#ccc,#555);background:transparent;color:inherit;cursor:pointer}
button.primary{background:#2f6fed;border-color:#2f6fed;color:#fff}small{color:light-dark(#666,#aaa)}
</style></head><body><main>${body}</main></body></html>`
}

// The PKCE verifier as RFC 7636 defines it.
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

// The address of this server as an app may write it: with or without a slash at the end, host in any case.
function sameResource(given: string, own: string): boolean {
  try {
    const g = new URL(given)
    const o = new URL(own)
    return g.origin === o.origin && g.pathname.replace(/\/+$/, '') === o.pathname.replace(/\/+$/, '') && !g.search && !g.hash
  } catch {
    return false
  }
}

// Counts calls per key in memory. One server runs this app.
function limiter(max: number, windowMs: number) {
  const seen = new Map<string, { count: number; resetAt: number }>()
  return (key: string): boolean => {
    const now = Date.now()
    if (seen.size > 10_000) for (const [k, v] of seen) if (v.resetAt < now) seen.delete(k)
    const a = seen.get(key)
    if (!a || a.resetAt < now) {
      seen.set(key, { count: 1, resetAt: now + windowMs })
      return true
    }
    return ++a.count <= max
  }
}

export function oauthRoutes(ctx: Ctx) {
  const { db, config } = ctx
  const routes = new Hono()
  const resource = `${config.baseUrl}/mcp`
  const mayRegister = limiter(20, 60 * 60_000)
  const mayAskForTokens = limiter(60, 60_000)
  const mayRevoke = limiter(60, 60_000)
  const tooMany = (c: Context) =>
    c.json({ error: 'temporarily_unavailable', error_description: 'Too many requests from this address. Try again later.' }, 429)

  const protectedResource = (c: Context) =>
    c.json({
      resource,
      authorization_servers: [config.baseUrl],
      scopes_supported: SCOPES,
      bearer_methods_supported: ['header'],
      resource_name: 'Slate',
    })
  routes.get('/.well-known/oauth-protected-resource', protectedResource)
  routes.get('/.well-known/oauth-protected-resource/mcp', protectedResource)
  routes.get('/.well-known/oauth-authorization-server', (c) =>
    c.json({
      issuer: config.baseUrl,
      authorization_endpoint: `${config.baseUrl}/oauth/authorize`,
      token_endpoint: `${config.baseUrl}/oauth/token`,
      registration_endpoint: `${config.baseUrl}/oauth/register`,
      revocation_endpoint: `${config.baseUrl}/oauth/revoke`,
      scopes_supported: SCOPES,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
    }),
  )

  routes.use('/oauth/register', async (c, next) => {
    c.header('Access-Control-Allow-Origin', '*')
    c.header('Access-Control-Allow-Headers', 'Content-Type')
    if (c.req.method === 'OPTIONS') return c.body(null, 204)
    await next()
  })
  routes.use('/oauth/revoke', async (c, next) => {
    c.header('Access-Control-Allow-Origin', '*')
    c.header('Access-Control-Allow-Headers', 'Content-Type')
    c.header('Cache-Control', 'no-store')
    if (c.req.method === 'OPTIONS') return c.body(null, 204)
    await next()
  })
  routes.use('/oauth/token', async (c, next) => {
    c.header('Access-Control-Allow-Origin', '*')
    c.header('Access-Control-Allow-Headers', 'Content-Type')
    c.header('Cache-Control', 'no-store')
    if (c.req.method === 'OPTIONS') return c.body(null, 204)
    await next()
  })

  // Registrations are open, as the MCP spec asks, so they are capped and old unused ones are cleared.
  routes.post('/oauth/register', async (c) => {
    if (!mayRegister(clientIp(c, config))) return tooMany(c)
    const body = (await c.req.json().catch(() => null)) as { redirect_uris?: unknown; client_name?: unknown } | null
    const uris = body?.redirect_uris
    if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((u) => typeof u === 'string' && validRedirect(u)))
      return c.json({ error: 'invalid_redirect_uri', error_description: 'Give https or loopback redirect URIs.' }, 400)
    await db.query(
      `delete from oauth_clients c where created_at < now() - interval '1 day'
       and not exists (select 1 from oauth_tokens t where t.client_id = c.id)`,
    )
    const count = await db.query('select count(*) as n from oauth_clients')
    if (count.rows[0].n > 2000) return c.json({ error: 'temporarily_unavailable' }, 503)
    const id = `client_${newId()}`
    const name = String(body?.client_name ?? 'An app').slice(0, 100)
    await db.query('insert into oauth_clients (id, name, redirect_uris) values ($1, $2, $3)', [id, name, JSON.stringify(uris)])
    return c.json(
      {
        client_id: id,
        client_name: name,
        redirect_uris: uris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      },
      201,
    )
  })

  interface AuthRequest {
    client: { id: string; name: string }
    redirectUri: string
    state: string | undefined
    challenge: string
    scope: string
  }

  // Checks an authorization request. Until the redirect URI is known to be the client's, errors are shown, not redirected.
  async function readRequest(q: Record<string, string | undefined>): Promise<AuthRequest | { error: string }> {
    const client = await db.query('select id, name, redirect_uris from oauth_clients where id = $1', [q.client_id ?? ''])
    if (!client.rows[0]) return { error: 'This app is not registered here. Disconnect it in the app and connect again.' }
    if (!q.redirect_uri || !redirectMatches(client.rows[0].redirect_uris, q.redirect_uri))
      return { error: 'The app sent a return address it did not register.' }
    if (q.response_type !== 'code') return { error: 'The app asked for a kind of sign-in this server does not offer.' }
    if (!q.code_challenge || q.code_challenge_method !== 'S256') return { error: 'The app did not send a PKCE challenge.' }
    if (q.resource && !sameResource(q.resource, resource)) return { error: 'The app asked for access to another server.' }
    const asked = (q.scope ?? '').split(/\s+/).filter((s) => SCOPES.includes(s))
    return {
      client: { id: client.rows[0].id, name: client.rows[0].name },
      redirectUri: q.redirect_uri,
      state: q.state,
      challenge: q.code_challenge,
      scope: (asked.length ? asked : SCOPES).join(' '),
    }
  }

  routes.get('/oauth/authorize', async (c) => {
    const user = await auth.userFromSession(
      db,
      auth.sessionCookie((n) => getCookie(c, n)),
    )
    if (!user) {
      const next = new URL(c.req.url)
      return c.redirect(`/sign-in?next=${encodeURIComponent(next.pathname + next.search)}`)
    }
    const q = c.req.query()
    const r = await readRequest(q)
    if ('error' in r) return c.html(page('Cannot connect', `<h1>This app cannot connect</h1><p>${esc(r.error)}</p>`), 400)
    const hidden = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource']
      .filter((k) => q[k] !== undefined)
      .map((k) => `<input type="hidden" name="${k}" value="${esc(q[k]!)}">`)
      .join('')
    const can = r.scope.split(' ').includes('write')
      ? '<li>Read pages and databases you can see</li><li>Create, edit and delete pages, rows and comments as you</li>'
      : '<li>Read pages and databases you can see</li>'
    return c.html(
      page(
        'Connect an app',
        `<h1>Connect ${esc(r.client.name)}?</h1>
<p>It will be able to:</p><ul>${can}</ul>
<p><small>Signed in as ${esc(user.email)}. It returns to ${esc(new URL(r.redirectUri).host)}. You can disconnect it in Settings at any time.</small></p>
<form method="post" action="/oauth/authorize">${hidden}
<div class="row"><button class="primary" name="decision" value="allow">Allow</button><button name="decision" value="deny">Cancel</button></div></form>`,
      ),
      200,
      { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action *; frame-ancestors 'none'" },
    )
  })

  routes.post('/oauth/authorize', async (c) => {
    const origin = c.req.header('origin')
    if (!origin || (new URL(origin).origin !== new URL(config.baseUrl).origin && new URL(origin).host !== c.req.header('host')))
      return c.html(page('Cannot connect', '<h1>This request did not come from the consent page</h1>'), 403)
    const user = await auth.userFromSession(
      db,
      auth.sessionCookie((n) => getCookie(c, n)),
    )
    if (!user) return c.redirect('/sign-in')
    const form = (await c.req.parseBody()) as Record<string, string>
    const r = await readRequest(form)
    if ('error' in r) return c.html(page('Cannot connect', `<h1>This app cannot connect</h1><p>${esc(r.error)}</p>`), 400)
    const back = new URL(r.redirectUri)
    if (r.state) back.searchParams.set('state', r.state)
    back.searchParams.set('iss', config.baseUrl)
    if (form.decision !== 'allow') {
      back.searchParams.set('error', 'access_denied')
      return c.redirect(back.toString())
    }
    const code = newToken()
    await db.query(
      `insert into oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, scope, resource, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7, now() + $8 * interval '1 minute')`,
      [sha256(code), r.client.id, user.id, r.redirectUri, r.challenge, r.scope, resource, CODE_MINUTES],
    )
    back.searchParams.set('code', code)
    return c.redirect(back.toString())
  })

  const fresh = () => {
    const access = newToken('dda_')
    const refresh = newToken('ddr_')
    return { access, refresh }
  }
  const answer = (t: { access: string; refresh: string }, scope: string) => ({
    access_token: t.access,
    token_type: 'Bearer',
    expires_in: ACCESS_HOURS * 3600,
    refresh_token: t.refresh,
    scope,
  })

  const tokenError = (c: Context, error: string, description: string, status: 400 | 401 = 400) =>
    c.json({ error, error_description: description }, status)

  routes.post('/oauth/token', async (c) => {
    if (!mayAskForTokens(clientIp(c, config))) return tooMany(c)
    const form = (await c.req.parseBody()) as Record<string, string>
    if (typeof form.resource === 'string' && form.resource && !sameResource(form.resource, resource))
      return tokenError(c, 'invalid_target', 'This server gives tokens only for itself.')
    // Codes that ran out a while ago are no longer needed to notice a second use.
    await db.query(`delete from oauth_codes where expires_at < now() - interval '1 day'`)

    if (form.grant_type === 'authorization_code') {
      const hash = sha256(String(form.code ?? ''))
      // A code works once. The first try spends it, right or wrong.
      const r = await db.query(
        'update oauth_codes set used_at = now() where code_hash = $1 and used_at is null returning *, expires_at > now() as live',
        [hash],
      )
      const code = r.rows[0]
      if (!code) {
        // A second use means the code leaked: the connection it made ends (OAuth 2.1, 4.1.3).
        await db.query('delete from oauth_tokens where id = (select token_id from oauth_codes where code_hash = $1)', [hash])
        return tokenError(c, 'invalid_grant', 'The code is unknown, used or expired.')
      }
      if (!code.live) return tokenError(c, 'invalid_grant', 'The code is unknown, used or expired.')
      if (code.client_id !== form.client_id) return tokenError(c, 'invalid_grant', 'The code belongs to another app.')
      if (code.redirect_uri !== form.redirect_uri) return tokenError(c, 'invalid_grant', 'The redirect URI does not match.')
      const verifier = String(form.code_verifier ?? '')
      if (!VERIFIER.test(verifier)) return tokenError(c, 'invalid_grant', 'The PKCE verifier does not have the right form.')
      if (!sameText(createHash('sha256').update(verifier).digest('base64url'), code.code_challenge))
        return tokenError(c, 'invalid_grant', 'The PKCE verifier does not match.')
      const client = await db.query('select name from oauth_clients where id = $1', [code.client_id])
      const t = fresh()
      const id = newId()
      await db.query(
        `insert into oauth_tokens (id, client_id, client_name, user_id, access_hash, refresh_hash, scope, resource, access_expires_at, refresh_expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, now() + $9 * interval '1 hour', now() + $10 * interval '1 day')`,
        [
          id,
          code.client_id,
          client.rows[0]?.name ?? 'An app',
          code.user_id,
          sha256(t.access),
          sha256(t.refresh),
          code.scope,
          resource,
          ACCESS_HOURS,
          REFRESH_DAYS,
        ],
      )
      await db.query('update oauth_codes set token_id = $2 where code_hash = $1', [hash, id])
      return c.json(answer(t, code.scope))
    }

    if (form.grant_type === 'refresh_token') {
      const hash = sha256(String(form.refresh_token ?? ''))
      const r = await db.query(
        `select t.id, t.client_id, t.scope from oauth_tokens t join users u on u.id = t.user_id
         where t.refresh_hash = $1 and t.refresh_expires_at > now() and u.deactivated_at is null`,
        [hash],
      )
      const row = r.rows[0]
      if (!row) {
        // The refresh token before the current one was used again, so a copy is out there.
        // Nobody can tell which holder is the app, and the connection ends (OAuth 2.1, 4.3.1).
        await db.query('delete from oauth_tokens where prev_refresh_hash = $1', [hash])
        return tokenError(c, 'invalid_grant', 'The refresh token is unknown or expired.')
      }
      if (!form.client_id || form.client_id !== row.client_id)
        return tokenError(c, 'invalid_grant', 'The refresh token is unknown or expired.')
      // The refresh token changes on every use. The swap is one statement, so two calls at once cannot both win.
      const t = fresh()
      const swapped = await db.query(
        `update oauth_tokens set access_hash = $3, refresh_hash = $4, prev_refresh_hash = $2, resource = $5,
           access_expires_at = now() + $6 * interval '1 hour', refresh_expires_at = now() + $7 * interval '1 day'
         where id = $1 and refresh_hash = $2`,
        [row.id, hash, sha256(t.access), sha256(t.refresh), resource, ACCESS_HOURS, REFRESH_DAYS],
      )
      if (!swapped.rowCount) return tokenError(c, 'invalid_grant', 'The refresh token is unknown or expired.')
      return c.json(answer(t, row.scope))
    }
    return tokenError(c, 'unsupported_grant_type', 'Use authorization_code or refresh_token.')
  })

  // An app may revoke its own tokens. The answer is the same whether or not the token was known (RFC 7009).
  routes.post('/oauth/revoke', async (c) => {
    if (!mayRevoke(clientIp(c, config))) return tooMany(c)
    const form = (await c.req.parseBody()) as Record<string, string>
    const hash = sha256(String(form.token ?? ''))
    await db.query('delete from oauth_tokens where (access_hash = $1 or refresh_hash = $1) and client_id = $2', [
      hash,
      String(form.client_id ?? ''),
    ])
    return c.body(null, 200)
  })

  return routes
}
