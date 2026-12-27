import { mentionsClaude, notifyClaude } from './claude.ts'
import type { Ctx, User } from './context.ts'
import { badRequest, forbidden, notFound } from './errors.ts'
import { newId } from './ids.ts'
import { loadPage } from './pages.ts'

export async function listComments(ctx: Ctx, user: User | null, pageId: string) {
  await loadPage(ctx.db, user, pageId)
  const r = await ctx.db.query(
    `select c.id, c.thread_id, c.quote, c.body, c.created_by, u.name as author, u.color as author_color,
       c.created_at, c.edited_at, c.resolved_at, c.via, c.claude_state
     from comments c left join users u on u.id = c.created_by where c.page_id = $1 order by c.created_at`,
    [pageId],
  )
  return r.rows
}

// via names the app when the comment comes through MCP. Such a comment never calls Claude, so an answer
// that repeats the mention cannot start a loop.
export async function addComment(
  ctx: Ctx,
  user: User,
  pageId: string,
  input: { body: unknown; threadId?: unknown; quote?: unknown },
  via?: string,
) {
  const page = await loadPage(ctx.db, user, pageId)
  const body = String(input.body ?? '').trim()
  if (!body) throw badRequest('Write a comment first.')
  if (body.length > 10000) throw badRequest('That comment is too long.')
  let threadId: string | null = null
  if (input.threadId) {
    const t = await ctx.db.query('select id from comments where id = $1 and page_id = $2 and thread_id is null', [input.threadId, pageId])
    if (!t.rows[0]) throw notFound('That comment thread does not exist.')
    threadId = t.rows[0].id
    await ctx.db.query('update comments set resolved_at = null where id = $1', [threadId])
  }
  const id = newId()
  const ask = !via && !!ctx.config.claude && mentionsClaude(body)
  await ctx.db.query(
    'insert into comments (id, page_id, thread_id, quote, body, created_by, via, claude_state) values ($1, $2, $3, $4, $5, $6, $7, $8)',
    [
      id,
      pageId,
      threadId,
      threadId ? null : input.quote ? String(input.quote).slice(0, 500) : null,
      body,
      user.id,
      via ? via.slice(0, 100) : null,
      ask ? 'sending' : null,
    ],
  )
  ctx.hub.emit({ type: 'comments', id: pageId })
  // Not awaited: the member's comment is saved whether or not Claude can be reached.
  if (ask) void tellClaude(ctx, { pageId, threadId: threadId ?? id, commentId: id, workspaceId: page.workspace_id })
  return id
}

async function tellClaude(ctx: Ctx, where: { pageId: string; threadId: string; commentId: string; workspaceId: string }) {
  const { pageId, commentId } = where
  const sent = await notifyClaude(ctx, where)
  try {
    await ctx.db.query('update comments set claude_state = $2 where id = $1', [commentId, sent ? 'sent' : 'failed'])
    ctx.hub.emit({ type: 'comments', id: pageId })
  } catch {
    // The comment was deleted or the server is stopping. Nothing to record.
  }
}

async function own(ctx: Ctx, user: User, id: string) {
  const r = await ctx.db.query('select page_id, created_by from comments where id = $1', [id])
  if (!r.rows[0]) throw notFound('That comment does not exist.')
  await loadPage(ctx.db, user, r.rows[0].page_id)
  return r.rows[0] as { page_id: string; created_by: string | null }
}

export async function editComment(ctx: Ctx, user: User, id: string, input: { body?: unknown; resolved?: unknown }) {
  const c = await own(ctx, user, id)
  if (input.body !== undefined) {
    if (c.created_by !== user.id) throw forbidden('You can only edit your own comments.')
    const body = String(input.body).trim()
    if (!body) throw badRequest('Write a comment first.')
    await ctx.db.query('update comments set body = $2, edited_at = now() where id = $1', [id, body.slice(0, 10000)])
  }
  if (typeof input.resolved === 'boolean')
    await ctx.db.query('update comments set resolved_at = $2 where id = $1 and thread_id is null', [id, input.resolved ? new Date() : null])
  ctx.hub.emit({ type: 'comments', id: c.page_id })
}

export async function deleteComment(ctx: Ctx, user: User, id: string) {
  const c = await own(ctx, user, id)
  if (c.created_by !== user.id && user.role !== 'owner') throw forbidden('You can only delete your own comments.')
  await ctx.db.query('delete from comments where id = $1', [id])
  ctx.hub.emit({ type: 'comments', id: c.page_id })
}
