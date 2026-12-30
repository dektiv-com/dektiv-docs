import { serve } from '@hono/node-server'
import { getCookie } from 'hono/cookie'
import { readFile, stat } from 'node:fs/promises'
import type { IncomingMessage, Server } from 'node:http'
import { extname, join, normalize, resolve } from 'node:path'
import { WebSocketServer } from 'ws'
import { createApp } from './app.ts'
import { sessionCookie, userFromSession } from './auth.ts'
import { Collab } from './collab.ts'
import { loadConfig, type Config } from './config.ts'
import { Hub, type Ctx } from './context.ts'
import { createPool, migrate, type Db } from './db.ts'
import { editAccess } from './access.ts'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
}

// The page may load scripts and styles from itself only. Pictures and embeds can come from other sites.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  'frame-src https:',
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ')

export function createContext(config: Config, db: Db): Ctx {
  const hub = new Hub()
  const ctx = { config, db, hub } as Ctx
  ctx.collab = new Collab(db, hub, (user, pageId) => editAccess(db, user, pageId))
  return ctx
}

// With PUBLIC_HOME set, a visitor with no session cookie who opens the front page is sent to that public link,
// and the pages of that link may be listed by search engines. Every other page keeps the noindex tag.
export function frontPage(publicHome: string | null, path: string, hasSession: boolean): { redirect?: string; indexable: boolean } {
  if (!publicHome) return { indexable: false }
  const home = `/s/${publicHome}`
  if (path === '/' && !hasSession) return { redirect: home, indexable: false }
  return { indexable: path === home || path.startsWith(`${home}/`) }
}

function cookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === name) return decodeURIComponent(v.join('='))
  }
}

// WebSocket connections for live editing arrive at /collab. The session cookie says who it is.
export function attachCollab(server: Server, ctx: Ctx) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 })
  server.on('upgrade', async (req, socket, head) => {
    try {
      const url = new URL(req.url ?? '/', 'http://x')
      if (url.pathname !== '/collab') return socket.destroy()
      const origin = req.headers.origin
      if (origin && new URL(origin).host !== req.headers.host && new URL(origin).origin !== new URL(ctx.config.baseUrl).origin)
        return socket.destroy()
      const user = await userFromSession(
        ctx.db,
        sessionCookie((n) => cookie(req, n)),
      )
      if (!user) return socket.destroy()
      wss.handleUpgrade(req, socket, head, (ws) => {
        const request = new Request(`http://${req.headers.host ?? 'localhost'}${req.url}`, {
          headers: Object.entries(req.headers).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v] as [string, string]] : [])),
        })
        const conn = ctx.collab.server.handleConnection(ws, request, { user })
        ws.on('message', (data: Buffer) => conn.handleMessage(new Uint8Array(data)))
        ws.on('close', (code, reason) => conn.handleClose({ code, reason: reason.toString() } as never))
        ws.on('error', () => ws.close())
      })
    } catch {
      socket.destroy()
    }
  })
}

async function main() {
  const config = loadConfig()
  const db = createPool(config.databaseUrl)
  const applied = await migrate(db, resolve('migrations'))
  if (applied.length) console.log(`migrations applied: ${applied.join(', ')}`)
  const ctx = createContext(config, db)
  const app = createApp(ctx)

  const webDir = resolve('dist/web')
  app.get('*', async (c) => {
    const path = normalize(decodeURIComponent(new URL(c.req.url).pathname)).replace(/^(\.\.[/\\])+/, '')
    const file = join(webDir, path)
    const isFile =
      file.startsWith(webDir) &&
      (await stat(file)
        .then((s) => s.isFile())
        .catch(() => false))
    if (isFile) {
      const immutable = path.startsWith('/assets/')
      return c.body(new Uint8Array(await readFile(file)), 200, {
        'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
        'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      })
    }
    const index = await readFile(join(webDir, 'index.html'), 'utf8').catch(() => null)
    if (!index) return c.text('The web app is not built. Run pnpm build.', 503)
    const front = frontPage(config.publicHome, path, !!sessionCookie((n) => getCookie(c, n)))
    if (front.redirect) return c.redirect(front.redirect, 302)
    const html = front.indexable ? index.replace(/\s*<meta name="robots"[^>]*>/, '') : index
    return c.html(html, 200, { 'Cache-Control': 'no-cache', 'Content-Security-Policy': CSP })
  })

  const server = serve({ fetch: app.fetch, port: config.port, hostname: '0.0.0.0' }, (info) => {
    console.log(`slate listening on ${info.port}, public address ${config.baseUrl}`)
  }) as Server
  attachCollab(server, ctx)

  const stop = async () => {
    // Edits still waiting to be written are saved before the process ends.
    await ctx.collab.close()
    server.close()
    await db.end().catch(() => {})
    process.exit(0)
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
}

if (process.argv[1] && /main\.(ts|js)$/.test(process.argv[1])) {
  main().catch((e) => {
    console.error(e)
    process.exit(1)
  })
}
