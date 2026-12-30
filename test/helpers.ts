import { resolve } from 'node:path'
import type { Hono } from 'hono'
import { createApp } from '../server/app.ts'
import type { Config } from '../server/config.ts'
import type { Ctx } from '../server/context.ts'
import { createPool, migrate } from '../server/db.ts'
import { createContext } from '../server/main.ts'

export const BASE = 'http://docs.test'

export interface Harness {
  ctx: Ctx
  app: Hono<any>
  close: () => Promise<void>
}

// A fresh, empty schema for each test file, in the database TEST_DATABASE_URL names.
export async function harness(claude: Config['claude'] = null): Promise<Harness> {
  const url = process.env.TEST_DATABASE_URL
  if (!url) throw new Error('Set TEST_DATABASE_URL to a Postgres database the tests may wipe.')
  const schema = `t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  const admin = createPool(url)
  await admin.query(`create schema ${schema}`)
  await admin.end()
  const db = createPool(`${url}${url.includes('?') ? '&' : '?'}options=-c%20search_path%3D${schema}`)
  await migrate(db, resolve('migrations'))
  const ctx = createContext(
    {
      port: 0,
      databaseUrl: url,
      baseUrl: BASE,
      production: false,
      clientIpHeader: 'x-real-ip',
      maxUploadBytes: 5 * 1024 * 1024,
      claude,
      publicHome: null,
    },
    db,
  )
  const app = createApp(ctx)
  return {
    ctx,
    app,
    close: async () => {
      await ctx.collab.close()
      await db.query(`drop schema ${schema} cascade`)
      await db.end()
    },
  }
}

// A signed-in browser: keeps the session cookie and sends the Origin header.
export class Client {
  cookie = ''
  constructor(
    private app: Hono<any>,
    public bearer?: string,
  ) {}

  async raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    const h: Record<string, string> = { Origin: BASE, ...headers }
    if (this.cookie) h.Cookie = this.cookie
    if (this.bearer) h.Authorization = `Bearer ${this.bearer}`
    let payload: BodyInit | undefined
    if (body instanceof Uint8Array || typeof body === 'string' || body instanceof URLSearchParams) payload = body as BodyInit
    else if (body !== undefined) {
      payload = JSON.stringify(body)
      h['Content-Type'] = 'application/json'
    }
    const res = await this.app.request(`${BASE}${path}`, { method, headers: h, body: payload })
    const set = res.headers.get('set-cookie')
    if (set) this.cookie = set.split(';')[0]
    return res
  }

  async call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.raw(method, path, body)
    const text = await res.text()
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`)
    return text ? JSON.parse(text) : (undefined as T)
  }
  get = <T = any>(path: string) => this.call<T>('GET', path)
  post = <T = any>(path: string, body: unknown = {}) => this.call<T>('POST', path, body)
  patch = <T = any>(path: string, body: unknown = {}) => this.call<T>('PATCH', path, body)
  put = <T = any>(path: string, body: unknown = {}) => this.call<T>('PUT', path, body)
  del = <T = any>(path: string) => this.call<T>('DELETE', path)
}

export async function owner(h: Harness): Promise<Client> {
  const c = new Client(h.app)
  await c.post('/api/auth/setup', { name: 'Ada Owner', email: 'ada@example.com', password: 'correct horse battery' })
  return c
}

export async function member(h: Harness, by: Client, email = 'ben@example.com', name = 'Ben Member'): Promise<Client> {
  const { link } = await by.post('/api/invites', { email })
  const c = new Client(h.app)
  await c.post('/api/auth/accept-invite', { token: link.split('/invite/')[1], name, password: 'another long password' })
  return c
}
