// The @Claude mention. A comment that mentions @Claude starts a Claude Code scheduled task over HTTP,
// and that task answers in the same thread through the MCP server.
import type { Ctx } from './context.ts'

export function mentionsClaude(body: string): boolean {
  return /(^|[^\w@.])@claude(?![\w@])/i.test(body)
}

// Tells Claude where the comment is. Ids and the page address only: Claude reads the words through MCP,
// with the same permission checks as any other read, so no page content leaves in this request.
export async function notifyClaude(
  ctx: Ctx,
  where: { pageId: string; threadId: string; commentId: string; workspaceId: string },
): Promise<boolean> {
  const claude = ctx.config.claude
  if (!claude) return false
  const text = [
    'A workspace member mentioned @Claude in a Slate comment.',
    `workspace_id: ${where.workspaceId}`,
    `page_id: ${where.pageId}`,
    `thread_id: ${where.threadId}`,
    `comment_id: ${where.commentId}`,
    `page: ${ctx.config.baseUrl}/p/${where.pageId}`,
  ].join('\n')
  try {
    const res = await fetch(claude.fireUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${claude.token}`, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(15000),
    })
    // The status is enough to act on. The answer names a session, which is not logged.
    if (!res.ok) console.error(`@Claude mention was not delivered: HTTP ${res.status}`)
    return res.ok
  } catch (err) {
    console.error(`@Claude mention was not delivered: ${err instanceof Error ? err.name : 'error'}`)
    return false
  }
}
