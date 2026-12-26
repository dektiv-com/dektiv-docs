// The page editor. Content is a Yjs document synced over a WebSocket, so several people can type at once.
import { HocuspocusProvider } from '@hocuspocus/provider'
import type { JSONContent } from '@tiptap/core'
import Collaboration from '@tiptap/extension-collaboration'
import CollaborationCaret from '@tiptap/extension-collaboration-caret'
import DragHandle from '@tiptap/extension-drag-handle-react'
import type { Node as PmNode } from '@tiptap/pm/model'
import { NodeSelection } from '@tiptap/pm/state'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import * as Y from 'yjs'
import type { User } from '../store.ts'
import { anchorOf, Icon, MenuDivider, MenuItem, MenuLabel, Popover, type Anchor } from '../ui.tsx'
import { buildExtensions, insertFile, SuggestMenu, type SuggestBridge, type SuggestState } from './extensions.tsx'

const HIGHLIGHTS = ['yellow', 'green', 'blue', 'pink', 'purple', 'orange', 'gray']
const TEXT_COLORS = ['gray', 'brown', 'orange', 'green', 'blue', 'purple', 'red']

export interface CommentRequest {
  quote: string
  // Marks the quoted text once the thread exists.
  attach: (threadId: string) => void
}

export function PageEditor({
  pageId,
  user,
  editable,
  onComment,
  onReady,
}: {
  pageId: string
  user: User
  editable: boolean
  onComment?: (r: CommentRequest) => void
  onReady?: (editor: Editor) => void
}) {
  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected'>('connecting')
  const [synced, setSynced] = useState(false)
  const [slash, setSlash] = useState<SuggestState | null>(null)
  const [mention, setMention] = useState<SuggestState | null>(null)
  const slashBridge = useRef<SuggestBridge>({ set: setSlash, key: () => false }).current
  const mentionBridge = useRef<SuggestBridge>({ set: setMention, key: () => false }).current

  const { doc, provider } = useMemo(() => {
    const doc = new Y.Doc()
    const provider = new HocuspocusProvider({
      url: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/collab`,
      name: pageId,
      document: doc,
      token: 'session',
      onStatus: (e) => setStatus(e.status as 'connected'),
      onSynced: () => setSynced(true),
    })
    return { doc, provider }
  }, [pageId])
  useEffect(
    () => () => {
      provider.destroy()
      doc.destroy()
    },
    [provider, doc],
  )

  const editor = useEditor(
    {
      editable,
      extensions: [
        ...buildExtensions({
          env: { pageId },
          collaboration: true,
          slash: slashBridge,
          mention: mentionBridge,
          placeholder: "Write, or type '/' for blocks and '@' to link a page or person",
        }),
        Collaboration.configure({ document: doc }),
        CollaborationCaret.configure({ provider, user: { name: user.name, color: user.color } }),
      ],
      editorProps: {
        attributes: { class: 'doc', spellcheck: 'true' },
        handlePaste: (_view, event) => {
          const files = [...(event.clipboardData?.files ?? [])]
          if (!files.length) return false
          event.preventDefault()
          for (const f of files) insertFile(editorRef.current!, f, pageId)
          return true
        },
        handleDrop: (view, event, _slice, moved) => {
          const files = [...((event as DragEvent).dataTransfer?.files ?? [])]
          if (moved || !files.length) return false
          event.preventDefault()
          const pos = view.posAtCoords({ left: (event as DragEvent).clientX, top: (event as DragEvent).clientY })?.pos
          for (const f of files) insertFile(editorRef.current!, f, pageId, pos)
          return true
        },
      },
    },
    [pageId, provider],
  )
  const editorRef = useRef<Editor | null>(null)
  editorRef.current = editor
  useEffect(() => {
    editor?.setEditable(editable)
  }, [editor, editable])
  useEffect(() => {
    if (editor && onReady) onReady(editor)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor])

  if (!editor) return null
  return (
    <div className={`editor ${synced ? '' : 'loading'}`}>
      {status === 'disconnected' && synced && (
        <div className="offline-note">Offline. Your changes are kept and will be sent when the connection is back.</div>
      )}
      {editable && <BlockHandle editor={editor} />}
      <EditorContent editor={editor} />
      {editable && <BubbleToolbar editor={editor} onComment={onComment} />}
      {editable && <TableBar editor={editor} />}
      {slash && <SuggestMenu state={slash} bridge={slashBridge} />}
      {mention && <SuggestMenu state={mention} bridge={mentionBridge} />}
    </div>
  )
}

// Read-only content: shared links and the history preview.
export function StaticDoc({ content, pageId, share }: { content: JSONContent; pageId: string; share?: string }) {
  const editor = useEditor(
    {
      editable: false,
      content,
      extensions: buildExtensions({ env: { pageId, share }, collaboration: false }),
      editorProps: { attributes: { class: 'doc' } },
    },
    [pageId, content],
  )
  useEffect(() => {
    if (!editor || !share) return
    // Pictures on a shared page are fetched through the shared link.
    editor.view.dom.querySelectorAll<HTMLImageElement>('img[src^="/api/files/"]').forEach((img) => {
      if (!img.src.includes('share=')) img.src = `${img.getAttribute('src')}?share=${share}`
    })
  }, [editor, share, content])
  return (
    <div className="editor">
      <EditorContent editor={editor} />
    </div>
  )
}

function useEditorTick(editor: Editor) {
  const [, tick] = useState(0)
  useEffect(() => {
    const fn = () => tick((n) => n + 1)
    editor.on('selectionUpdate', fn)
    editor.on('transaction', fn)
    editor.on('blur', fn)
    editor.on('focus', fn)
    return () => {
      editor.off('selectionUpdate', fn)
      editor.off('transaction', fn)
      editor.off('blur', fn)
      editor.off('focus', fn)
    }
  }, [editor])
}

function BubbleToolbar({ editor, onComment }: { editor: Editor; onComment?: (r: CommentRequest) => void }) {
  useEditorTick(editor)
  const [panel, setPanel] = useState<'link' | 'color' | 'turn' | null>(null)
  const [url, setUrl] = useState('')
  const bar = useRef<HTMLDivElement>(null)
  const { from, to, empty } = editor.state.selection
  const isNode = editor.state.selection instanceof NodeSelection
  const inCode = editor.isActive('codeBlock')
  const show =
    !empty && !isNode && !inCode && editor.state.doc.textBetween(from, to, ' ').trim().length > 0 && (editor.isFocused || panel !== null)
  useEffect(() => {
    if (!show) setPanel(null)
  }, [show])
  if (!show) return null
  const start = editor.view.coordsAtPos(from)
  const end = editor.view.coordsAtPos(to)
  const top = Math.max(8, Math.min(start.top, end.top) - 44)
  const left = Math.max(8, Math.min(innerWidth - 380, (start.left + end.left) / 2 - 180))
  const btn = (label: string, title: string, active: boolean, run: () => void, cls = '') => (
    <button
      type="button"
      className={`bubble-btn ${active ? 'on' : ''} ${cls}`}
      title={title}
      aria-label={title}
      aria-pressed={active}
      onMouseDown={(e) => (e.preventDefault(), run())}
    >
      {label}
    </button>
  )
  const c = () => editor.chain().focus()
  const blockName = editor.isActive('heading', { level: 1 })
    ? 'Heading 1'
    : editor.isActive('heading', { level: 2 })
      ? 'Heading 2'
      : editor.isActive('heading', { level: 3 })
        ? 'Heading 3'
        : editor.isActive('bulletList')
          ? 'Bulleted list'
          : editor.isActive('orderedList')
            ? 'Numbered list'
            : editor.isActive('taskList')
              ? 'To-do list'
              : editor.isActive('blockquote')
                ? 'Quote'
                : 'Text'
  return (
    <div
      ref={bar}
      className="bubble"
      style={{ top, left }}
      onMouseDown={(e) => (e.target as Element).tagName !== 'INPUT' && e.preventDefault()}
    >
      <button
        type="button"
        className="bubble-btn wide"
        onMouseDown={(e) => (e.preventDefault(), setPanel(panel === 'turn' ? null : 'turn'))}
      >
        {blockName} <Icon name="down" size={12} />
      </button>
      <span className="bubble-sep" />
      {btn('B', 'Bold', editor.isActive('bold'), () => c().toggleBold().run(), 'b')}
      {btn('I', 'Italic', editor.isActive('italic'), () => c().toggleItalic().run(), 'i')}
      {btn('U', 'Underline', editor.isActive('underline'), () => c().toggleUnderline().run(), 'u')}
      {btn('S', 'Strikethrough', editor.isActive('strike'), () => c().toggleStrike().run(), 's')}
      {btn('</>', 'Code', editor.isActive('code'), () => c().toggleCode().run())}
      {btn('🔗', 'Link', editor.isActive('link'), () => {
        setUrl(editor.getAttributes('link').href ?? '')
        setPanel(panel === 'link' ? null : 'link')
      })}
      {btn(
        'A',
        'Text and highlight colour',
        editor.isActive('highlight') || !!editor.getAttributes('textStyle').color,
        () => setPanel(panel === 'color' ? null : 'color'),
        'color',
      )}
      {onComment && (
        <>
          <span className="bubble-sep" />
          {btn('💬', 'Comment', false, () => {
            const range = { from, to }
            onComment({
              quote: editor.state.doc.textBetween(from, to, ' ').slice(0, 300),
              attach: (threadId) => editor.chain().setTextSelection(range).setMark('comment', { threadId }).run(),
            })
          })}
        </>
      )}
      {panel === 'link' && (
        <form
          className="bubble-panel"
          onSubmit={(e) => {
            e.preventDefault()
            const href = url.trim()
            if (!href) c().unsetLink().run()
            else
              c()
                .extendMarkRange('link')
                .setLink({ href: /^[a-z]+:|^\//i.test(href) ? href : `https://${href}` })
                .run()
            setPanel(null)
          }}
        >
          <input autoFocus placeholder="Paste a link" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="Link address" />
          <button className="btn primary small">Save</button>
          {editor.isActive('link') && (
            <button type="button" className="btn small" onClick={() => (c().unsetLink().run(), setPanel(null))}>
              Remove
            </button>
          )}
        </form>
      )}
      {panel === 'color' && (
        <div className="bubble-panel column">
          <div className="menu-heading">Text</div>
          <div className="swatches">
            <button type="button" className="swatch" onClick={() => c().unsetColor().run()} title="Default">
              A
            </button>
            {TEXT_COLORS.map((k) => (
              <button type="button" key={k} className={`swatch text-${k}`} title={k} onClick={() => c().setColor(`var(--text-${k})`).run()}>
                A
              </button>
            ))}
          </div>
          <div className="menu-heading">Highlight</div>
          <div className="swatches">
            <button type="button" className="swatch" onClick={() => c().unsetHighlight().run()} title="None">
              ∅
            </button>
            {HIGHLIGHTS.map((k) => (
              <button
                type="button"
                key={k}
                className={`swatch hl-${k}`}
                title={k}
                onClick={() =>
                  c()
                    .setHighlight({ color: `var(--hl-${k})` })
                    .run()
                }
              >
                A
              </button>
            ))}
          </div>
        </div>
      )}
      {panel === 'turn' && (
        <div className="bubble-panel column">
          <TurnInto editor={editor} done={() => setPanel(null)} />
        </div>
      )}
    </div>
  )
}

function TurnInto({ editor, done }: { editor: Editor; done: () => void }) {
  const c = () => editor.chain().focus()
  const item = (label: string, icon: string, run: () => void) => (
    <MenuItem icon={icon} onClick={() => (run(), done())}>
      {label}
    </MenuItem>
  )
  return (
    <>
      {item('Text', '¶', () => c().clearNodes().run())}
      {item('Heading 1', 'H1', () => c().clearNodes().setHeading({ level: 1 }).run())}
      {item('Heading 2', 'H2', () => c().clearNodes().setHeading({ level: 2 }).run())}
      {item('Heading 3', 'H3', () => c().clearNodes().setHeading({ level: 3 }).run())}
      {item('Bulleted list', '•', () => c().clearNodes().toggleBulletList().run())}
      {item('Numbered list', '1.', () => c().clearNodes().toggleOrderedList().run())}
      {item('To-do list', '☑', () => c().clearNodes().toggleTaskList().run())}
      {item('Quote', '❝', () => c().clearNodes().toggleBlockquote().run())}
      {item('Code', '</>', () => c().clearNodes().toggleCodeBlock().run())}
    </>
  )
}

// The grip beside each block: drag to move it, click for actions.
function BlockHandle({ editor }: { editor: Editor }) {
  const current = useRef<{ node: PmNode | null; pos: number }>({ node: null, pos: -1 })
  const [menu, setMenu] = useState<{ anchor: Anchor; node: PmNode; pos: number } | null>(null)
  const align = (a: 'left' | 'center' | 'right') => editor.chain().focus().setTextAlign(a).run()
  return (
    <>
      <DragHandle editor={editor} onNodeChange={({ node, pos }) => (current.current = { node, pos })}>
        <div className="block-handle">
          <button
            type="button"
            title="Add a block below"
            aria-label="Add a block below"
            onClick={() => {
              const { node, pos } = current.current
              if (!node) return
              const at = pos + node.nodeSize
              editor
                .chain()
                .insertContentAt(at, { type: 'paragraph' })
                .focus(at + 1)
                .insertContent('/')
                .run()
            }}
          >
            <Icon name="plus" size={14} />
          </button>
          <button
            type="button"
            title="Drag to move, click for actions"
            aria-label="Block actions"
            onClick={(e) => {
              const { node, pos } = current.current
              if (node) setMenu({ anchor: anchorOf(e.currentTarget), node, pos })
            }}
          >
            <Icon name="grip" size={14} />
          </button>
        </div>
      </DragHandle>
      {menu && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={210}>
          <MenuItem
            icon="trash"
            onClick={() => {
              editor
                .chain()
                .focus()
                .deleteRange({ from: menu.pos, to: menu.pos + menu.node.nodeSize })
                .run()
              setMenu(null)
            }}
          >
            Delete
          </MenuItem>
          <MenuItem
            icon="duplicate"
            onClick={() => {
              editor
                .chain()
                .focus()
                .insertContentAt(menu.pos + menu.node.nodeSize, menu.node.toJSON())
                .run()
              setMenu(null)
            }}
          >
            Duplicate
          </MenuItem>
          {menu.node.isTextblock && (
            <>
              <MenuDivider />
              <MenuLabel>Turn into</MenuLabel>
              <div
                onMouseDown={() =>
                  editor
                    .chain()
                    .setTextSelection(menu.pos + 1)
                    .run()
                }
              >
                <TurnInto editor={editor} done={() => setMenu(null)} />
              </div>
              <MenuDivider />
              <MenuLabel>Align</MenuLabel>
              <div
                className="inline-buttons"
                onMouseDown={() =>
                  editor
                    .chain()
                    .setTextSelection(menu.pos + 1)
                    .run()
                }
              >
                <button type="button" className="btn small" onClick={() => (align('left'), setMenu(null))}>
                  Left
                </button>
                <button type="button" className="btn small" onClick={() => (align('center'), setMenu(null))}>
                  Centre
                </button>
                <button type="button" className="btn small" onClick={() => (align('right'), setMenu(null))}>
                  Right
                </button>
              </div>
            </>
          )}
        </Popover>
      )}
    </>
  )
}

// Row and column actions, shown above a table while the cursor is in it.
function TableBar({ editor }: { editor: Editor }) {
  useEditorTick(editor)
  if (!editor.isActive('table') || !editor.isFocused) return null
  const $from = editor.state.selection.$from
  let depth = $from.depth
  while (depth > 0 && $from.node(depth).type.name !== 'table') depth--
  if (depth === 0) return null
  const dom = editor.view.nodeDOM($from.before(depth)) as HTMLElement | null
  const r = dom?.getBoundingClientRect()
  if (!r) return null
  const c = () => editor.chain().focus()
  const b = (label: string, run: () => void) => (
    <button type="button" className="bubble-btn wide" onMouseDown={(e) => (e.preventDefault(), run())}>
      {label}
    </button>
  )
  return (
    <div className="bubble table-bar" style={{ top: Math.max(8, r.top - 40), left: Math.max(8, Math.min(r.left, innerWidth - 560)) }}>
      {b('+ Row', () => c().addRowAfter().run())}
      {b('+ Column', () => c().addColumnAfter().run())}
      {b('− Row', () => c().deleteRow().run())}
      {b('− Column', () => c().deleteColumn().run())}
      {b('Header row', () => c().toggleHeaderRow().run())}
      {b('Delete table', () => c().deleteTable().run())}
    </div>
  )
}
