import type { Editor } from '@tiptap/react'
import { useState } from 'react'
import { del, get, patch, post } from './api.ts'
import type { CommentRequest } from './editor/Editor.tsx'
import { useLive, useStore } from './store.ts'
import { Avatar, guard, Icon, timeAgo } from './ui.tsx'

interface Comment {
  id: string
  thread_id: string | null
  quote: string | null
  body: string
  created_by: string | null
  author: string | null
  author_color: string | null
  created_at: string
  edited_at: string | null
  resolved_at: string | null
  via: string | null
  claude_state: 'sending' | 'sent' | 'failed' | null
}

const CLAUDE_STATE = { sending: 'Sending to Claude', sent: 'Sent to Claude', failed: 'Could not reach Claude' }

export function CommentsPanel({
  pageId,
  pending,
  clearPending,
  onClose,
  editor,
}: {
  pageId: string
  pending: CommentRequest | null
  clearPending: () => void
  onClose: () => void
  editor: Editor | null
}) {
  const user = useStore((s) => s.user)!
  const claudeMention = useStore((s) => s.claudeMention)
  const [list, setList] = useState<Comment[]>([])
  const [showResolved, setShowResolved] = useState(false)
  const [text, setText] = useState('')
  useLive('comments', pageId, () => get<Comment[]>(`/pages/${pageId}/comments`), setList, [pageId])
  const threads = list.filter((c) => !c.thread_id)
  const open = threads.filter((t) => !t.resolved_at)
  const resolved = threads.filter((t) => t.resolved_at)

  const send = async () => {
    if (!text.trim()) return
    const r = await guard(post(`/pages/${pageId}/comments`, { body: text, quote: pending?.quote }))
    if (!r) return
    pending?.attach(r.id)
    clearPending()
    setText('')
  }
  // Removing the highlight when a thread is resolved or deleted keeps the page clean.
  const unmark = (threadId: string) => {
    if (!editor) return
    const { state } = editor
    const type = state.schema.marks.comment
    const tr = state.tr
    state.doc.descendants((node, pos) => {
      const mark = node.marks.find((m) => m.type === type && m.attrs.threadId === threadId)
      if (mark) tr.removeMark(pos, pos + node.nodeSize, mark)
    })
    if (tr.docChanged) editor.view.dispatch(tr)
  }

  return (
    <aside className="side-panel" aria-label="Comments">
      <div className="side-panel-head">
        <h2>Comments</h2>
        <button type="button" className="btn ghost icon" onClick={onClose} aria-label="Close comments">
          <Icon name="close" />
        </button>
      </div>
      <div className="side-panel-body">
        <div className="comment-compose">
          {pending && (
            <blockquote className="comment-quote">
              {pending.quote}
              <button type="button" className="btn ghost icon tiny" onClick={clearPending} aria-label="Comment on the whole page instead">
                <Icon name="close" size={12} />
              </button>
            </blockquote>
          )}
          <textarea
            placeholder={pending ? 'Comment on the selected text' : 'Comment on this page'}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && send()}
            rows={3}
            autoFocus={!!pending}
            aria-label="New comment"
          />
          <button type="button" className="btn primary small" onClick={send} disabled={!text.trim()}>
            Comment
          </button>
          {claudeMention && <p className="muted small">Write @Claude in a comment or reply to ask Claude. It answers in the thread.</p>}
        </div>
        {open.length === 0 && <p className="muted small">No open comments.</p>}
        {open.map((t) => (
          <Thread
            key={t.id}
            thread={t}
            replies={list.filter((c) => c.thread_id === t.id)}
            pageId={pageId}
            userId={user.id}
            isOwner={user.role === 'owner'}
            unmark={unmark}
          />
        ))}
        {resolved.length > 0 && (
          <button type="button" className="btn ghost small" onClick={() => setShowResolved((v) => !v)}>
            {showResolved ? 'Hide' : 'Show'} {resolved.length} resolved
          </button>
        )}
        {showResolved &&
          resolved.map((t) => (
            <Thread
              key={t.id}
              thread={t}
              replies={list.filter((c) => c.thread_id === t.id)}
              pageId={pageId}
              userId={user.id}
              isOwner={user.role === 'owner'}
              unmark={unmark}
            />
          ))}
      </div>
    </aside>
  )
}

function Thread({
  thread,
  replies,
  pageId,
  userId,
  isOwner,
  unmark,
}: {
  thread: Comment
  replies: Comment[]
  pageId: string
  userId: string
  isOwner: boolean
  unmark: (id: string) => void
}) {
  const [reply, setReply] = useState('')
  const one = (c: Comment) => (
    <div className="comment" key={c.id}>
      <Avatar name={c.author ?? '?'} color={c.author_color ?? undefined} />
      <div className="grow">
        <div className="comment-meta">
          <strong>{c.author ?? 'Former member'}</strong>
          {c.via && <span className="comment-via">via {c.via}</span>} <span className="muted small">{timeAgo(c.created_at)}</span>
          {(c.created_by === userId || isOwner) && (
            <button
              type="button"
              className="btn ghost icon tiny"
              aria-label="Delete comment"
              title="Delete"
              onClick={async () => {
                if (!c.thread_id && replies.length && !confirm('Delete this comment and its replies?')) return
                await guard(del(`/comments/${c.id}`))
                if (!c.thread_id) unmark(c.id)
              }}
            >
              <Icon name="trash" size={12} />
            </button>
          )}
        </div>
        <div className="comment-body">{c.body}</div>
        {c.claude_state && (
          <div className={`comment-claude small ${c.claude_state === 'failed' ? 'failed' : 'muted'}`} role="status">
            {CLAUDE_STATE[c.claude_state]}
          </div>
        )}
      </div>
    </div>
  )
  return (
    <div className={`thread ${thread.resolved_at ? 'resolved' : ''}`}>
      {thread.quote && <blockquote className="comment-quote">{thread.quote}</blockquote>}
      {one(thread)}
      {replies.map(one)}
      <div className="thread-actions">
        <input
          placeholder="Reply"
          value={reply}
          aria-label="Reply"
          onChange={(e) => setReply(e.target.value)}
          onKeyDown={async (e) => {
            if (e.key !== 'Enter' || !reply.trim()) return
            await guard(post(`/pages/${pageId}/comments`, { body: reply, threadId: thread.id }))
            setReply('')
          }}
        />
        <button
          type="button"
          className="btn small"
          onClick={async () => {
            await guard(patch(`/comments/${thread.id}`, { resolved: !thread.resolved_at }))
            if (!thread.resolved_at) unmark(thread.id)
          }}
        >
          {thread.resolved_at ? 'Reopen' : 'Resolve'}
        </button>
      </div>
    </div>
  )
}
