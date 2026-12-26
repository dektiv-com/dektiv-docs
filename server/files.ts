import type { Ctx, User } from './context.ts'
import { badRequest, notFound } from './errors.ts'
import { newId } from './ids.ts'
import { ancestors, loadPage } from './pages.ts'

// Only these are shown in the browser. Everything else downloads, so an uploaded file cannot run as a page.
const INLINE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'])

export async function saveFile(
  ctx: Ctx,
  user: User,
  input: { name: string; mime: string; data: Buffer; pageId?: string | null },
): Promise<{ id: string; name: string; size: number; url: string }> {
  if (!input.data.length) throw badRequest('That file is empty.')
  if (input.data.length > ctx.config.maxUploadBytes)
    throw badRequest(`That file is larger than ${Math.round(ctx.config.maxUploadBytes / 1024 / 1024)} MB.`)
  if (input.pageId) await loadPage(ctx.db, user, input.pageId)
  const id = newId()
  const name = input.name.replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 200) || 'file'
  const mime = /^[\w.+-]+\/[\w.+-]+$/.test(input.mime) ? input.mime : 'application/octet-stream'
  await ctx.db.query('insert into files (id, page_id, name, mime, size, data, created_by) values ($1, $2, $3, $4, $5, $6, $7)', [
    id,
    input.pageId ?? null,
    name,
    mime,
    input.data.length,
    input.data,
    user.id,
  ])
  return { id, name, size: input.data.length, url: `/api/files/${id}` }
}

export async function readFile(ctx: Ctx, user: User | null, id: string, share?: string) {
  const r = await ctx.db.query('select id, page_id, name, mime, size, data from files where id = $1', [id])
  const f = r.rows[0]
  if (!f) throw notFound('That file does not exist.')
  if (!user) {
    // Without a session, the file must sit on a page inside the shared link's tree.
    if (!share || !f.page_id) throw notFound('That file does not exist.')
    const root = await ctx.db.query('select id from pages where public_id = $1 and deleted_at is null', [share])
    const up = await ancestors(ctx.db, f.page_id)
    if (!root.rows[0] || (f.page_id !== root.rows[0].id && !up.some((a) => a.id === root.rows[0].id)))
      throw notFound('That file does not exist.')
  } else if (f.page_id) {
    await loadPage(ctx.db, user, f.page_id)
  }
  return { name: f.name as string, mime: f.mime as string, data: f.data as Buffer, inline: INLINE.has(f.mime) }
}
