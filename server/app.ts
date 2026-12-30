// HTTP routes. Each one checks who is asking, calls a function in the modules beside this file, and returns JSON.
import { isIP } from 'node:net'
import { getConnInfo } from '@hono/node-server/conninfo'
import { Hono, type Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { streamSSE } from 'hono/streaming'
import * as auth from './auth.ts'
import * as comments from './comments.ts'
import type { Config } from './config.ts'
import type { Ctx, User } from './context.ts'
import { docToMarkdown, markdownToDoc } from './content.ts'
import { visitorTree } from './access.ts'
import * as databases from './databases.ts'
import { HttpError, badRequest } from './errors.ts'
import { readFile, saveFile } from './files.ts'
import { mcpRoutes } from './mcp.ts'
import { oauthRoutes } from './oauth.ts'
import * as pages from './pages.ts'
import * as transfer from './transfer.ts'
import * as workspaces from './workspaces.ts'

export type Env = { Variables: { user: User; sessionToken: string | undefined } }

// Request bodies are checked field by field in the modules, so they pass through untyped here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const body = async (c: Context): Promise<any> => c.req.json().catch(() => ({}))

// The caller's address, for rate limits only. A caller can send any header, so one is read only when the install
// names the header its proxy sets (CLIENT_IP_HEADER), and only when it holds one IP address. Otherwise it is the
// address of the connection.
export function clientIp(c: Context, config: Pick<Config, 'clientIpHeader'>): string {
  const named = config.clientIpHeader ? c.req.header(config.clientIpHeader)?.trim() : undefined
  if (named && isIP(named) !== 0) return named
  try {
    return getConnInfo(c).remote.address ?? 'local'
  } catch {
    // A request made in a test has no connection.
    return 'local'
  }
}

export function createApp(ctx: Ctx) {
  const app = new Hono<Env>()
  const { db, config } = ctx

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400)
    console.error(err)
    return c.json({ error: 'Something went wrong on the server.' }, 500)
  })

  app.use('*', async (c, next) => {
    await next()
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Referrer-Policy', 'same-origin')
    c.header('X-Frame-Options', 'DENY')
  })

  app.get('/health', async (c) => {
    await db.query('select 1')
    return c.json({ ok: true })
  })

  const setSession = (c: Context, token: string) =>
    setCookie(c, auth.SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: config.production,
      path: '/',
      maxAge: 30 * 86400,
    })

  // A browser sends Origin on every request that changes something. It must be this site.
  const sameOrigin = (c: Context) => {
    const origin = c.req.header('origin')
    if (!origin) return false
    try {
      const o = new URL(origin)
      return o.origin === new URL(config.baseUrl).origin || o.host === c.req.header('host')
    } catch {
      return false
    }
  }

  const api = new Hono<Env>()

  api.use('*', async (c, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && !sameOrigin(c))
      throw new HttpError(403, 'This request did not come from the app.')
    await next()
  })

  // Routes that work without a session.
  api.get('/auth/state', async (c) => {
    const user = await auth.userFromSession(
      db,
      auth.sessionCookie((n) => getCookie(c, n)),
    )
    return c.json({ setupNeeded: !(await auth.hasUsers(db)), user, claudeMention: !!user && !!config.claude })
  })
  api.post('/auth/setup', async (c) => {
    const user = await auth.setup(db, await body(c))
    setSession(c, await auth.createSession(db, user.id))
    return c.json({ user })
  })
  api.post('/auth/sign-in', async (c) => {
    const user = await auth.signIn(db, await body(c), clientIp(c, config))
    setSession(c, await auth.createSession(db, user.id))
    return c.json({ user })
  })
  api.post('/auth/sign-out', async (c) => {
    await auth.signOut(
      db,
      auth.sessionCookie((n) => getCookie(c, n)),
    )
    deleteCookie(c, auth.SESSION_COOKIE, { path: '/' })
    deleteCookie(c, auth.OLD_SESSION_COOKIE, { path: '/' })
    return c.json({ ok: true })
  })
  api.get('/auth/invite/:token', async (c) => {
    const invite = await auth.readInvite(db, c.req.param('token'))
    if (!invite) throw new HttpError(404, 'This link has expired or was already used.')
    return c.json(invite)
  })
  api.post('/auth/accept-invite', async (c) => {
    const user = await auth.acceptInvite(db, await body(c))
    setSession(c, await auth.createSession(db, user.id))
    ctx.hub.emit({ type: 'members' })
    return c.json({ user })
  })

  // Shared links: read only, no session.
  api.get('/public/:publicId/:pageId?', async (c) => {
    const { page, rootId, visitor } = await pages.loadPublicPage(ctx, c.req.param('publicId'), c.req.param('pageId'))
    const children = await db.query(
      `select id, title, icon, kind from pages where parent_id = $1 and deleted_at is null and not is_row and private_to is null
       order by position, created_at`,
      [page.id],
    )
    const base = {
      id: page.id,
      rootId,
      tree: await visitorTree(db, visitor),
      kind: page.kind,
      isRow: page.is_row,
      parentId: page.id === rootId ? null : page.parent_id,
      title: page.title,
      icon: page.icon,
      cover: page.cover,
      props: page.props,
      fullWidth: page.full_width,
      updatedAt: page.updated_at,
      children: children.rows,
    }
    if (page.kind === 'database') return c.json({ ...base, database: await databases.getDatabase(ctx, visitor, page.id) })
    let parentDatabase = null
    if (page.is_row && page.parent_id) parentDatabase = await databases.getDatabase(ctx, visitor, page.parent_id)
    return c.json({ ...base, content: await ctx.collab.getContent(page.id), parentDatabase })
  })
  api.get('/public-database/:publicId/:databaseId', async (c) => {
    const { visitor } = await pages.loadPublicPage(ctx, c.req.param('publicId'), c.req.param('databaseId'))
    return c.json(await databases.getDatabase(ctx, visitor, c.req.param('databaseId')))
  })

  api.get('/files/:id', async (c) => {
    const user = await auth.userFromSession(
      db,
      auth.sessionCookie((n) => getCookie(c, n)),
    )
    const f = await readFile(ctx, user, c.req.param('id'), c.req.query('share'))
    const disposition = f.inline ? 'inline' : 'attachment'
    return c.body(new Uint8Array(f.data), 200, {
      'Content-Type': f.inline ? f.mime : 'application/octet-stream',
      'Content-Disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'Cache-Control': 'private, max-age=31536000, immutable',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    })
  })

  // Everything below needs a signed-in member.
  api.use('*', async (c, next) => {
    const token = auth.sessionCookie((n) => getCookie(c, n))
    const user = await auth.userFromSession(db, token)
    if (!user) throw new HttpError(401, 'Sign in to continue.')
    c.set('user', user)
    c.set('sessionToken', token)
    await next()
  })

  const U = (c: Context<Env>) => c.get('user')

  api.get('/events', (c) =>
    streamSSE(c, async (stream) => {
      let open = true
      const unsubscribe = ctx.hub.subscribe((e) => {
        if (open) stream.writeSSE({ data: JSON.stringify(e) }).catch(() => {})
      })
      stream.onAbort(() => {
        open = false
        unsubscribe()
      })
      await stream.writeSSE({ data: JSON.stringify({ type: 'hello' }) })
      while (open) {
        await stream.sleep(25000)
        if (open) await stream.writeSSE({ event: 'ping', data: '' }).catch(() => (open = false))
      }
      unsubscribe()
    }),
  )

  // Members and account
  api.get('/members', async (c) => c.json(await auth.listMembers(db, U(c))))

  // Workspaces
  api.get('/workspaces', async (c) => c.json(await workspaces.listWorkspaces(db, U(c))))
  api.post('/workspaces', async (c) => c.json({ id: await workspaces.createWorkspace(ctx, U(c), await body(c)) }))
  api.patch('/workspaces/:id', async (c) => {
    await workspaces.updateWorkspace(ctx, U(c), c.req.param('id'), await body(c))
    return c.json({ ok: true })
  })
  api.delete('/workspaces/:id', async (c) => {
    await workspaces.deleteWorkspace(ctx, U(c), c.req.param('id'))
    return c.json({ ok: true })
  })
  api.put('/workspaces/:id/members/:userId', async (c) => {
    await workspaces.setMember(ctx, U(c), c.req.param('id'), c.req.param('userId'), !!(await body(c)).on)
    return c.json({ ok: true })
  })
  api.post('/invites', async (c) => {
    const token = await auth.createInvite(db, U(c), await body(c))
    ctx.hub.emit({ type: 'members' })
    return c.json({ link: `${config.baseUrl}/invite/${token}` })
  })
  api.delete('/invites/:id', async (c) => {
    await auth.revokeInvite(db, U(c), c.req.param('id'))
    return c.json({ ok: true })
  })
  api.patch('/members/:id', async (c) => {
    await auth.updateMember(db, U(c), c.req.param('id'), await body(c))
    ctx.hub.emit({ type: 'members' })
    return c.json({ ok: true })
  })
  api.patch('/me', async (c) => {
    await auth.updateMe(db, U(c), await body(c), c.get('sessionToken'))
    ctx.hub.emit({ type: 'members' })
    return c.json({ ok: true })
  })
  api.get('/connections', async (c) => c.json({ ...(await auth.listConnections(db, U(c))), mcpUrl: `${config.baseUrl}/mcp` }))
  api.post('/tokens', async (c) => c.json(await auth.createApiToken(db, U(c), (await body(c)).name)))
  api.delete('/connections/:kind/:id', async (c) => {
    await auth.removeConnection(db, U(c), c.req.param('kind') === 'app' ? 'app' : 'token', c.req.param('id'))
    return c.json({ ok: true })
  })

  // Pages
  // Lists take ?workspace=<id>. Without it they cover every workspace the member is in.
  const W = (c: Context<Env>) => c.req.query('workspace') || null
  api.get('/tree', async (c) => c.json(await pages.listTree(ctx, U(c), W(c))))
  api.get('/home', async (c) => c.json(await pages.listHome(ctx, U(c), W(c))))
  api.get('/search', async (c) => c.json(await pages.search(ctx, U(c), c.req.query('q') ?? '', 20, W(c))))
  api.get('/trash', async (c) => c.json(await pages.listTrash(ctx, U(c), W(c))))
  api.post('/pages', async (c) => {
    const b = await body(c)
    const content = typeof b.markdown === 'string' ? markdownToDoc(b.markdown) : b.content
    let id: string
    if (b.templateId)
      id = await pages.duplicatePage(ctx, U(c), b.templateId, {
        parentId: b.parentId ?? null,
        workspaceId: b.workspaceId,
        title: b.title ?? '',
        asTemplate: false,
      })
    else id = await pages.createPage(ctx, U(c), { ...b, content })
    if (b.afterId || b.beforeId)
      await pages.movePage(ctx, U(c), id, { parentId: b.parentId ?? null, afterId: b.afterId, beforeId: b.beforeId, private: b.private })
    return c.json({ id })
  })
  api.get('/pages/:id', async (c) => c.json(await pages.getPage(ctx, U(c), c.req.param('id'))))
  api.patch('/pages/:id', async (c) => {
    await pages.updatePage(ctx, U(c), c.req.param('id'), await body(c))
    return c.json({ ok: true })
  })
  api.post('/pages/:id/move', async (c) => {
    await pages.movePage(ctx, U(c), c.req.param('id'), await body(c))
    return c.json({ ok: true })
  })
  api.post('/pages/:id/duplicate', async (c) => c.json({ id: await pages.duplicatePage(ctx, U(c), c.req.param('id')) }))
  api.delete('/pages/:id', async (c) => {
    if (c.req.query('forever')) await pages.deleteForever(ctx, U(c), c.req.param('id'))
    else await pages.trashPage(ctx, U(c), c.req.param('id'))
    return c.json({ ok: true })
  })
  api.post('/pages/:id/restore', async (c) => {
    await pages.restorePage(ctx, U(c), c.req.param('id'))
    return c.json({ ok: true })
  })
  api.put('/pages/:id/favorite', async (c) => {
    await pages.setFavorite(ctx, U(c), c.req.param('id'), !!(await body(c)).on)
    return c.json({ ok: true })
  })
  api.put('/pages/:id/public', async (c) => c.json({ publicId: await pages.setPublic(ctx, U(c), c.req.param('id'), !!(await body(c)).on) }))
  api.get('/pages/:id/content', async (c) => {
    await pages.loadPage(db, U(c), c.req.param('id'))
    const content = await ctx.collab.getContent(c.req.param('id'))
    return c.json({ content, markdown: docToMarkdown(content) })
  })
  api.get('/pages/:id/versions', async (c) => c.json(await pages.listVersions(ctx, U(c), c.req.param('id'))))
  api.get('/pages/:id/versions/:versionId', async (c) =>
    c.json(await pages.getVersion(ctx, U(c), c.req.param('id'), c.req.param('versionId'))),
  )
  api.post('/pages/:id/versions/:versionId/restore', async (c) => {
    await pages.restoreVersion(ctx, U(c), c.req.param('id'), c.req.param('versionId'))
    return c.json({ ok: true })
  })
  api.get('/pages/:id/export', async (c) => {
    const id = c.req.param('id')
    const format = c.req.query('format') ?? 'md'
    const download = (name: string, type: string, body: string | Uint8Array) =>
      c.body(body as string, 200, {
        'Content-Type': type,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      })
    if (format === 'zip') {
      const z = await transfer.exportZip(ctx, U(c), id)
      return download(z.name, 'application/zip', z.data)
    }
    if (format === 'csv') {
      const p = await pages.loadPage(db, U(c), id)
      return download(
        `${p.title || 'Untitled'}.csv`,
        'text/csv; charset=utf-8',
        await databases.exportCsv(ctx, U(c), id, c.req.query('view')),
      )
    }
    if (format === 'html') {
      const h = await transfer.pageHtml(ctx, U(c), id)
      return download(`${h.title || 'Untitled'}.html`, 'text/html; charset=utf-8', h.html)
    }
    const m = await transfer.pageMarkdown(ctx, U(c), id)
    return download(`${m.title || 'Untitled'}.md`, 'text/markdown; charset=utf-8', m.markdown)
  })

  // Uploads send the file as the request body, with its name in the query string.
  const readUpload = async (c: Context<Env>) => {
    const length = Number(c.req.header('content-length') ?? 0)
    if (length > config.maxUploadBytes) throw badRequest(`That file is larger than ${Math.round(config.maxUploadBytes / 1024 / 1024)} MB.`)
    return Buffer.from(await c.req.arrayBuffer())
  }
  api.post('/files', async (c) =>
    c.json(
      await saveFile(ctx, U(c), {
        name: c.req.query('name') ?? 'file',
        mime: c.req.header('content-type') ?? 'application/octet-stream',
        data: await readUpload(c),
        pageId: c.req.query('pageId') || null,
      }),
    ),
  )
  api.post('/import', async (c) =>
    c.json(
      await transfer.importFile(ctx, U(c), {
        name: c.req.query('name') ?? 'import.md',
        data: await readUpload(c),
        parentId: c.req.query('parentId') || null,
        workspaceId: W(c),
        private: c.req.query('private') === '1',
      }),
    ),
  )

  // Comments
  api.get('/pages/:id/comments', async (c) => c.json(await comments.listComments(ctx, U(c), c.req.param('id'))))
  api.post('/pages/:id/comments', async (c) => c.json({ id: await comments.addComment(ctx, U(c), c.req.param('id'), await body(c)) }))
  api.patch('/comments/:id', async (c) => {
    await comments.editComment(ctx, U(c), c.req.param('id'), await body(c))
    return c.json({ ok: true })
  })
  api.delete('/comments/:id', async (c) => {
    await comments.deleteComment(ctx, U(c), c.req.param('id'))
    return c.json({ ok: true })
  })

  // Databases
  api.get('/databases/:id', async (c) => c.json(await databases.getDatabase(ctx, U(c), c.req.param('id'))))
  api.patch('/databases/:id', async (c) => {
    await databases.updateDatabase(ctx, U(c), c.req.param('id'), await body(c))
    return c.json({ ok: true })
  })
  api.post('/databases/:id/properties', async (c) => c.json(await databases.addProperty(ctx, U(c), c.req.param('id'), await body(c))))
  api.patch('/databases/:id/properties/:propertyId', async (c) =>
    c.json(await databases.updateProperty(ctx, U(c), c.req.param('id'), c.req.param('propertyId'), await body(c))),
  )
  api.delete('/databases/:id/properties/:propertyId', async (c) => {
    await databases.deleteProperty(ctx, U(c), c.req.param('id'), c.req.param('propertyId'))
    return c.json({ ok: true })
  })
  api.put('/databases/:id/property-order', async (c) => {
    await databases.reorderProperties(ctx, U(c), c.req.param('id'), (await body(c)).order ?? [])
    return c.json({ ok: true })
  })
  api.post('/databases/:id/rows', async (c) => {
    const b = await body(c)
    const id = await databases.createRow(ctx, U(c), c.req.param('id'), b)
    if (b.afterId || b.beforeId) await pages.movePage(ctx, U(c), id, { afterId: b.afterId, beforeId: b.beforeId })
    return c.json({ id })
  })
  api.patch('/rows/:id', async (c) => {
    await databases.updateRow(ctx, U(c), c.req.param('id'), await body(c))
    return c.json({ ok: true })
  })
  api.post('/databases/:id/views', async (c) => c.json(await databases.createView(ctx, U(c), c.req.param('id'), await body(c))))
  api.patch('/views/:id', async (c) => {
    await databases.updateView(ctx, U(c), c.req.param('id'), await body(c))
    return c.json({ ok: true })
  })
  api.delete('/views/:id', async (c) => {
    await databases.deleteView(ctx, U(c), c.req.param('id'))
    return c.json({ ok: true })
  })

  api.all('*', (c) => c.json({ error: 'Not found' }, 404))

  app.route('/', oauthRoutes(ctx))
  app.route('/', mcpRoutes(ctx))
  app.route('/api', api)
  return app
}
