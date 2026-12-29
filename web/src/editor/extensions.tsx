// The browser side of the document schema: how custom blocks are drawn, and the "/" and "@" menus.
import { Extension, type AnyExtension, type Editor, type Range } from '@tiptap/core'
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight'
import Image from '@tiptap/extension-image'
import { Placeholder } from '@tiptap/extensions'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import Suggestion from '@tiptap/suggestion'
import { common, createLowlight } from 'lowlight'
import { useEffect, useState } from 'react'
import {
  Callout,
  DatabaseBlock,
  EmbedBlock,
  FileBlock,
  PageBlock,
  PageMention,
  schemaExtensions,
  TocBlock,
} from '../../../shared/extensions.ts'
import { linkTarget } from '../../../shared/links.ts'
import { post, upload } from '../api.ts'
import { DatabaseView } from '../database/Database.tsx'
import { getState, navigate, pageIcon, pageTitle, useStore } from '../store.ts'
import { anchorOf, EmojiPicker, guard, Icon, MenuItem, Popover, toast, type Anchor } from '../ui.tsx'

const lowlight = createLowlight(common)

// Set by the public viewer, so links and files resolve inside the shared link.
export interface EditorEnv {
  pageId: string
  share?: string
}

function CalloutView({ node, updateAttributes, editor }: NodeViewProps) {
  const [anchor, setAnchor] = useState<Anchor | null>(null)
  const tones = ['neutral', 'blue', 'green', 'yellow', 'red', 'purple']
  return (
    <NodeViewWrapper className={`callout tone-${node.attrs.tone}`}>
      <button
        type="button"
        className="callout-icon"
        contentEditable={false}
        disabled={!editor.isEditable}
        onClick={(e) => setAnchor(anchorOf(e.currentTarget))}
        aria-label="Change the callout icon and colour"
      >
        {node.attrs.icon}
      </button>
      <NodeViewContent className="callout-body" />
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)} width={320}>
          <div className="tone-row">
            {tones.map((t) => (
              <button
                type="button"
                key={t}
                className={`tone-swatch tone-${t} ${node.attrs.tone === t ? 'on' : ''}`}
                onClick={() => updateAttributes({ tone: t })}
                aria-label={`${t} background`}
              />
            ))}
          </div>
          <EmojiPicker onPick={(icon) => (updateAttributes({ icon }), setAnchor(null))} />
        </Popover>
      )}
    </NodeViewWrapper>
  )
}

function DatabaseBlockView({ node, editor, extension }: NodeViewProps) {
  const env = extension.options.env as EditorEnv
  return (
    <NodeViewWrapper className="database-block" contentEditable={false}>
      {node.attrs.databaseId ? (
        <DatabaseView
          id={node.attrs.databaseId}
          inline
          share={env?.share}
          readOnly={!editor.isEditable}
          initialViewId={node.attrs.viewId}
        />
      ) : (
        <div className="muted">This block points to no database.</div>
      )}
    </NodeViewWrapper>
  )
}

function PageBlockView({ node, extension }: NodeViewProps) {
  const env = extension.options.env as EditorEnv
  const page = useStore((s) => s.tree.find((p) => p.id === node.attrs.pageId))
  const href = env?.share ? `/s/${env.share}/${node.attrs.pageId}` : `/p/${node.attrs.pageId}`
  return (
    <NodeViewWrapper className="page-block" contentEditable={false}>
      <a
        href={href}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey) return
          e.preventDefault()
          navigate(href)
        }}
      >
        <span>{page ? pageIcon(page) : '📄'}</span>
        <span className="page-block-title">{page ? pageTitle(page) : env?.share ? 'Open page' : 'Page not found or in the trash'}</span>
      </a>
    </NodeViewWrapper>
  )
}

function PageMentionView({ node, extension }: NodeViewProps) {
  const env = extension.options.env as EditorEnv
  const page = useStore((s) => s.tree.find((p) => p.id === node.attrs.pageId))
  const href = env?.share ? `/s/${env.share}/${node.attrs.pageId}` : `/p/${node.attrs.pageId}`
  return (
    <NodeViewWrapper as="span" className="page-mention">
      <a
        href={href}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey) return
          e.preventDefault()
          navigate(href)
        }}
      >
        {page ? `${pageIcon(page)} ${pageTitle(page)}` : `📄 ${node.attrs.label || 'Page'}`}
      </a>
    </NodeViewWrapper>
  )
}

const fileSize = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

function FileBlockView({ node, extension }: NodeViewProps) {
  const env = extension.options.env as EditorEnv
  const href = `/api/files/${node.attrs.fileId}${env?.share ? `?share=${env.share}` : ''}`
  return (
    <NodeViewWrapper className="file-block" contentEditable={false}>
      <a href={href} download={node.attrs.name ?? true}>
        <Icon name="download" />
        <span className="grow">{node.attrs.name || 'File'}</span>
        {node.attrs.size && <span className="muted small">{fileSize(Number(node.attrs.size))}</span>}
      </a>
    </NodeViewWrapper>
  )
}

// Known video and design sites have an address made for embedding.
export function embedUrl(raw: string): string | null {
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:') return null
    const host = u.hostname.replace(/^www\./, '')
    if (host === 'youtube.com' && u.searchParams.get('v')) return `https://www.youtube-nocookie.com/embed/${u.searchParams.get('v')}`
    if (host === 'youtu.be') return `https://www.youtube-nocookie.com/embed${u.pathname}`
    if (host === 'vimeo.com' && /^\/\d+/.test(u.pathname)) return `https://player.vimeo.com/video${u.pathname}`
    if (host === 'loom.com' && u.pathname.startsWith('/share/')) return `https://www.loom.com/embed/${u.pathname.slice(7)}`
    if (host === 'figma.com') return `https://www.figma.com/embed?embed_host=slate&url=${encodeURIComponent(raw)}`
    return u.toString()
  } catch {
    return null
  }
}

function EmbedBlockView({ node }: NodeViewProps) {
  const src = embedUrl(node.attrs.url ?? '')
  return (
    <NodeViewWrapper className="embed-block" contentEditable={false}>
      {src ? (
        <>
          <iframe
            src={src}
            title="Embedded page"
            loading="lazy"
            sandbox="allow-scripts allow-same-origin allow-popups allow-forms allow-presentation"
            allowFullScreen
            referrerPolicy="no-referrer"
          />
          <a href={node.attrs.url} target="_blank" rel="noopener noreferrer nofollow" className="muted small">
            {node.attrs.url}
          </a>
        </>
      ) : (
        <div className="muted">Only https addresses can be embedded.</div>
      )}
    </NodeViewWrapper>
  )
}

function TocView({ editor }: NodeViewProps) {
  const [, tick] = useState(0)
  useEffect(() => {
    const fn = () => tick((n) => n + 1)
    editor.on('update', fn)
    return () => void editor.off('update', fn)
  }, [editor])
  const headings: Array<{ level: number; text: string; pos: number }> = []
  editor.state.doc.descendants((n, pos) => {
    if (n.type.name === 'heading') headings.push({ level: n.attrs.level, text: n.textContent, pos })
  })
  return (
    <NodeViewWrapper className="toc-block" contentEditable={false}>
      {headings.length === 0 && <div className="muted">Headings on this page will be listed here.</div>}
      {headings.map((h, i) => (
        <button
          type="button"
          key={i}
          style={{ paddingLeft: (h.level - 1) * 16 }}
          onClick={() => (editor.view.nodeDOM(h.pos) as HTMLElement | null)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
        >
          {h.text || 'Untitled'}
        </button>
      ))}
    </NodeViewWrapper>
  )
}

export interface SuggestItem {
  title: string
  hint?: string
  icon: string
  group?: string
  keywords?: string
  run: (editor: Editor, range: Range) => void
}
export interface SuggestState {
  items: SuggestItem[]
  rect: DOMRect | null
  pick: (item: SuggestItem) => void
}
// Carries menu state from the editor plugin to the React component that draws the menu.
export interface SuggestBridge {
  set: (s: SuggestState | null) => void
  key: (e: KeyboardEvent) => boolean
}

function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.onchange = () => resolve(input.files?.[0] ?? null)
    input.oncancel = () => resolve(null)
    input.click()
  })
}

export async function insertFile(editor: Editor, file: File, pageId: string, pos?: number) {
  const f = await guard(upload(file, pageId))
  if (!f) return
  const node =
    file.type.startsWith('image/') && !file.type.includes('svg')
      ? { type: 'image', attrs: { src: f.url, alt: file.name } }
      : { type: 'fileBlock', attrs: { fileId: f.id, name: f.name, size: String(f.size) } }
  if (pos !== undefined) editor.chain().focus().insertContentAt(pos, node).run()
  else editor.chain().focus().insertContent(node).run()
}

function slashItems(env: EditorEnv): SuggestItem[] {
  const block = (
    title: string,
    icon: string,
    hint: string,
    keywords: string,
    apply: (c: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>,
    group = 'Basic',
  ): SuggestItem => ({
    title,
    icon,
    hint,
    keywords,
    group,
    run: (editor, range) => void apply(editor.chain().focus().deleteRange(range)).run(),
  })
  const database = (title: string, icon: string, type: string): SuggestItem => ({
    title,
    icon,
    hint: `A database shown as a ${type}`,
    keywords: `database ${type} table kanban`,
    group: 'Database',
    run: async (editor, range) => {
      editor.chain().focus().deleteRange(range).run()
      const page = await guard(post('/pages', { parentId: env.pageId, kind: 'database', title: '' }))
      if (!page) return
      let viewId: string | null = null
      if (type !== 'table') {
        // The new database gets the views it needs for this layout: a status to group by, or a date to place rows.
        if (type === 'board') await post(`/databases/${page.id}/properties`, { name: 'Status', type: 'status' })
        if (type === 'calendar' || type === 'timeline') await post(`/databases/${page.id}/properties`, { name: 'Date', type: 'date' })
        const v = await guard(post(`/databases/${page.id}/views`, { type }))
        viewId = v?.id ?? null
      }
      editor
        .chain()
        .focus()
        .insertContent({ type: 'databaseBlock', attrs: { databaseId: page.id, viewId } })
        .run()
    },
  })
  return [
    block('Text', '¶', 'Plain paragraph', 'paragraph plain', (c) => c.setParagraph()),
    block('Heading 1', 'H1', 'Large section heading', 'h1 title', (c) => c.setHeading({ level: 1 })),
    block('Heading 2', 'H2', 'Medium section heading', 'h2 subtitle', (c) => c.setHeading({ level: 2 })),
    block('Heading 3', 'H3', 'Small section heading', 'h3', (c) => c.setHeading({ level: 3 })),
    block('Bulleted list', '•', 'A simple list', 'ul unordered bullet', (c) => c.toggleBulletList()),
    block('Numbered list', '1.', 'A list with numbers', 'ol ordered', (c) => c.toggleOrderedList()),
    block('To-do list', '☑', 'Tasks with checkboxes', 'todo task checkbox', (c) => c.toggleTaskList()),
    block('Toggle', '▸', 'Hide and show content', 'details collapse expand', (c) => c.setDetails()),
    block('Quote', '❝', 'A quotation', 'blockquote', (c) => c.toggleBlockquote()),
    block('Callout', '💡', 'Make text stand out', 'note info warning box', (c) =>
      c.insertContent({ type: 'callout', content: [{ type: 'paragraph' }] }),
    ),
    block('Divider', '—', 'A line between sections', 'hr rule separator', (c) => c.setHorizontalRule()),
    block('Code', '</>', 'Code with highlighting', 'codeblock snippet pre', (c) => c.toggleCodeBlock()),
    block('Table', '▦', 'A simple table of text', 'grid rows columns', (c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true })),
    block(
      '2 columns',
      '▥',
      'Two blocks side by side',
      'columns layout',
      (c) => c.insertContent({ type: 'columns', content: [1, 2].map(() => ({ type: 'column', content: [{ type: 'paragraph' }] })) }),
      'Layout',
    ),
    block(
      '3 columns',
      '▥',
      'Three blocks side by side',
      'columns layout',
      (c) => c.insertContent({ type: 'columns', content: [1, 2, 3].map(() => ({ type: 'column', content: [{ type: 'paragraph' }] })) }),
      'Layout',
    ),
    block(
      'Table of contents',
      '☰',
      'Links to the headings on this page',
      'toc outline',
      (c) => c.insertContent({ type: 'tocBlock' }),
      'Layout',
    ),
    {
      title: 'Page',
      icon: '📄',
      hint: 'A new sub page',
      keywords: 'subpage child new',
      group: 'Pages',
      run: async (editor, range) => {
        editor.chain().focus().deleteRange(range).run()
        const page = await guard(post('/pages', { parentId: env.pageId, title: '' }))
        if (!page) return
        editor
          .chain()
          .focus()
          .insertContent({ type: 'pageBlock', attrs: { pageId: page.id } })
          .run()
        navigate(`/p/${page.id}`)
      },
    },
    database('Table database', '▦', 'table'),
    database('Board database', '▤', 'board'),
    database('Calendar database', '📅', 'calendar'),
    database('List database', '☰', 'list'),
    database('Gallery database', '▣', 'gallery'),
    database('Timeline database', '⟷', 'timeline'),
    {
      title: 'Image',
      icon: '🖼',
      hint: 'Upload a picture',
      keywords: 'picture photo upload',
      group: 'Media',
      run: async (editor, range) => {
        editor.chain().focus().deleteRange(range).run()
        const file = await pickFile('image/png,image/jpeg,image/gif,image/webp')
        if (file) await insertFile(editor, file, env.pageId)
      },
    },
    {
      title: 'File',
      icon: '📎',
      hint: 'Upload any file',
      keywords: 'attachment upload pdf',
      group: 'Media',
      run: async (editor, range) => {
        editor.chain().focus().deleteRange(range).run()
        const file = await pickFile('*/*')
        if (file) await insertFile(editor, file, env.pageId)
      },
    },
    {
      title: 'Embed',
      icon: '⧉',
      hint: 'A video or web page by its address',
      keywords: 'iframe youtube vimeo figma loom video bookmark',
      group: 'Media',
      run: (editor, range) => {
        editor.chain().focus().deleteRange(range).run()
        const url = window.prompt('Paste the address to embed (https)')
        if (!url) return
        if (!embedUrl(url.trim())) return toast('Only https addresses can be embedded.')
        editor
          .chain()
          .focus()
          .insertContent({ type: 'embedBlock', attrs: { url: url.trim() } })
          .run()
      },
    },
  ]
}

function mentionItems(query: string): SuggestItem[] {
  const q = query.toLowerCase()
  const s = getState()
  const out: SuggestItem[] = []
  const today = new Date()
  const dates: Array<[string, Date]> = [
    ['Today', today],
    ['Tomorrow', new Date(today.getTime() + 86400000)],
  ]
  for (const [label, d] of dates)
    if (label.toLowerCase().startsWith(q) && q)
      out.push({
        title: label,
        icon: '📅',
        group: 'Date',
        hint: d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }),
        run: (editor, range) =>
          void editor
            .chain()
            .focus()
            .deleteRange(range)
            .insertContent(d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) + ' ')
            .run(),
      })
  for (const m of s.members.filter((m) => !m.deactivated_at && m.name.toLowerCase().includes(q)).slice(0, 5))
    out.push({
      title: m.name,
      icon: '👤',
      group: 'People',
      run: (editor, range) =>
        void editor
          .chain()
          .focus()
          .deleteRange(range)
          .insertContent([
            { type: 'mention', attrs: { id: m.id, label: m.name } },
            { type: 'text', text: ' ' },
          ])
          .run(),
    })
  for (const p of s.tree.filter((p) => pageTitle(p).toLowerCase().includes(q)).slice(0, 8))
    out.push({
      title: pageTitle(p),
      icon: pageIcon(p),
      group: 'Link to page',
      run: (editor, range) =>
        void editor
          .chain()
          .focus()
          .deleteRange(range)
          .insertContent([
            { type: 'pageMention', attrs: { pageId: p.id, label: pageTitle(p) } },
            { type: 'text', text: ' ' },
          ])
          .run(),
    })
  return out
}

function suggest(name: string, char: string, bridge: SuggestBridge, items: (query: string) => SuggestItem[]) {
  return Extension.create({
    name,
    addProseMirrorPlugins() {
      return [
        Suggestion<SuggestItem, SuggestItem>({
          editor: this.editor,
          char,
          pluginKey: new PluginKey(name),
          allow: ({ state, range }) => !state.doc.resolve(range.from).parent.type.spec.code,
          items: ({ query }) => items(query),
          command: ({ editor, range, props }) => props.run(editor, range),
          render: () => ({
            onStart: (p) => bridge.set({ items: p.items, rect: p.clientRect?.() ?? null, pick: p.command }),
            onUpdate: (p) => bridge.set({ items: p.items, rect: p.clientRect?.() ?? null, pick: p.command }),
            onExit: () => bridge.set(null),
            onKeyDown: ({ event }) => {
              if (event.key === 'Escape') {
                bridge.set(null)
                return true
              }
              return bridge.key(event)
            },
          }),
        }),
      ]
    },
  })
}

// Opens a link in the text when it is clicked. The editor itself only places the cursor, and a click on a link
// did nothing. A page of this app opens in place, anything else in a new tab. Ctrl or Cmd click always opens a new tab.
function openLinks(env: EditorEnv) {
  return Extension.create({
    name: 'openLinks',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey('openLinks'),
          props: {
            handleDOMEvents: {
              click(view, event) {
                if (event.button !== 0 || event.defaultPrevented) return false
                const a = (event.target as HTMLElement | null)?.closest?.('a')
                if (!a || !view.dom.contains(a)) return false
                // Only links written in the text. Blocks such as a page link or a file open themselves.
                let href: string | null = null
                try {
                  const marks = view.state.doc.nodeAt(view.posAtDOM(a, 0))?.marks ?? []
                  href = marks.find((m) => m.type.name === 'link')?.attrs.href ?? null
                } catch {
                  return false
                }
                if (href === null) return false
                // A drag over a link selects its text and should not open it. Ctrl click selects the whole
                // block in the editor, which is not a text selection, so it still opens.
                const sel = view.state.selection
                if (view.editable && sel instanceof TextSelection && !sel.empty) return false
                event.preventDefault()
                const target = linkTarget(href, location.origin, env.share)
                if (!target) return true
                if (target.kind === 'inside' && !(event.metaKey || event.ctrlKey || event.shiftKey)) navigate(target.path)
                else window.open(target.kind === 'inside' ? target.path : target.url, '_blank', 'noopener,noreferrer')
                return true
              },
            },
          },
        }),
      ]
    },
  })
}

export function buildExtensions(opts: {
  env: EditorEnv
  collaboration: boolean
  slash?: SuggestBridge
  mention?: SuggestBridge
  placeholder?: string
}): AnyExtension[] {
  const view = (base: AnyExtension, component: React.ComponentType<any>) =>
    (base as typeof Callout).extend({
      addOptions() {
        return { ...(this.parent?.() as object), env: opts.env }
      },
      addNodeView() {
        return ReactNodeViewRenderer(component)
      },
    })
  const all = slashItems(opts.env)
  const list = schemaExtensions({
    collaboration: opts.collaboration,
    codeBlock: CodeBlockLowlight.configure({ lowlight }),
    overrides: {
      callout: view(Callout, CalloutView),
      databaseBlock: view(DatabaseBlock, DatabaseBlockView),
      pageBlock: view(PageBlock, PageBlockView),
      pageMention: view(PageMention, PageMentionView),
      fileBlock: view(FileBlock, FileBlockView),
      embedBlock: view(EmbedBlock, EmbedBlockView),
      tocBlock: view(TocBlock, TocView),
      image: Image.configure({
        allowBase64: false,
        resize: { enabled: true, minWidth: 80, minHeight: 40, alwaysPreserveAspectRatio: true },
      }),
    },
  })
  list.push(
    openLinks(opts.env),
    Placeholder.configure({
      placeholder: ({ node }) =>
        node.type.name === 'heading' ? `Heading ${node.attrs.level}` : node.type.name === 'paragraph' ? (opts.placeholder ?? '') : '',
      includeChildren: true,
    }),
  )
  if (opts.slash)
    list.push(
      suggest('slash', '/', opts.slash, (query) => {
        const q = query.toLowerCase()
        return all.filter((i) => `${i.title} ${i.keywords ?? ''}`.toLowerCase().includes(q))
      }),
    )
  if (opts.mention) list.push(suggest('at', '@', opts.mention, mentionItems))
  return list
}

export function SuggestMenu({ state, bridge }: { state: SuggestState; bridge: SuggestBridge }) {
  const [index, setIndex] = useState(0)
  useEffect(() => setIndex(0), [state.items])
  useEffect(() => {
    bridge.key = (e) => {
      if (!state.items.length) return false
      if (e.key === 'ArrowDown') return (setIndex((i) => (i + 1) % state.items.length), true)
      if (e.key === 'ArrowUp') return (setIndex((i) => (i - 1 + state.items.length) % state.items.length), true)
      if (e.key === 'Enter' || e.key === 'Tab') return (state.pick(state.items[index]), true)
      return false
    }
    return () => {
      bridge.key = () => false
    }
  }, [state, index, bridge])
  useEffect(() => {
    document.querySelector('.suggest-menu .menu-item.selected')?.scrollIntoView({ block: 'nearest' })
  }, [index])
  if (!state.rect) return null
  const anchor = { x: state.rect.left, y: state.rect.top, w: state.rect.width, h: state.rect.height }
  let lastGroup = ''
  return (
    <Popover anchor={anchor} onClose={() => bridge.set(null)} className="suggest-menu" width={290}>
      {state.items.length === 0 && <div className="menu-heading">Nothing matches</div>}
      {state.items.map((item, i) => {
        const heading = item.group && item.group !== lastGroup ? <div className="menu-heading">{item.group}</div> : null
        lastGroup = item.group ?? lastGroup
        return (
          <div key={`${item.group}-${item.title}`}>
            {heading}
            <div className={i === index ? 'selected-wrap' : ''} onMouseEnter={() => setIndex(i)}>
              <button
                type="button"
                className={`menu-item ${i === index ? 'selected' : ''}`}
                onMouseDown={(e) => (e.preventDefault(), state.pick(item))}
              >
                <span className="menu-icon boxed">{item.icon}</span>
                <span className="menu-label">
                  {item.title}
                  {item.hint && <span className="menu-sub">{item.hint}</span>}
                </span>
              </button>
            </div>
          </div>
        )
      })}
    </Popover>
  )
}

export { MenuItem }
