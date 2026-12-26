// The document schema, shared by the browser editor and the server.
// The server needs it to turn Markdown from the MCP tools into document content and back.
// Nothing here may touch the DOM at import time.
import {
  Mark,
  Node,
  mergeAttributes,
  createBlockMarkdownSpec,
  createAtomBlockMarkdownSpec,
  createInlineMarkdownSpec,
  type AnyExtension,
} from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TaskList, TaskItem } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import Image from '@tiptap/extension-image'
import Highlight from '@tiptap/extension-highlight'
import { TextStyle, Color } from '@tiptap/extension-text-style'
import TextAlign from '@tiptap/extension-text-align'
import { Details, DetailsSummary, DetailsContent } from '@tiptap/extension-details'
import Mention from '@tiptap/extension-mention'

export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      icon: { default: '💡', parseHTML: (el) => el.getAttribute('data-icon') || '💡' },
      tone: { default: 'neutral', parseHTML: (el) => el.getAttribute('data-tone') || 'neutral' },
    }
  },
  parseHTML() {
    return [{ tag: 'div[data-type="callout"]' }]
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-type': 'callout',
        'data-icon': node.attrs.icon,
        'data-tone': node.attrs.tone,
        class: `callout tone-${node.attrs.tone}`,
      }),
      ['span', { class: 'callout-icon', contenteditable: 'false' }, node.attrs.icon],
      ['div', { class: 'callout-body' }, 0],
    ]
  },
  ...createBlockMarkdownSpec({ nodeName: 'callout', content: 'block', allowedAttributes: ['icon', 'tone'] }),
})

export const Column = Node.create({
  name: 'column',
  content: 'block+',
  isolating: true,
  parseHTML() {
    return [{ tag: 'div[data-type="column"]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'column', class: 'column' }), 0]
  },
  ...createBlockMarkdownSpec({ nodeName: 'column', content: 'block' }),
})

export const Columns = Node.create({
  name: 'columns',
  group: 'block',
  content: 'column{2,4}',
  isolating: true,
  parseHTML() {
    return [{ tag: 'div[data-type="columns"]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'columns', class: 'columns' }), 0]
  },
  ...createBlockMarkdownSpec({ nodeName: 'columns', content: 'block' }),
})

function atomBlock(name: string, attrs: string[]) {
  return Node.create({
    name,
    group: 'block',
    atom: true,
    draggable: true,
    selectable: true,
    addAttributes() {
      return Object.fromEntries(
        attrs.map((a) => [a, { default: null, parseHTML: (el: HTMLElement) => el.getAttribute(`data-${a.toLowerCase()}`) }]),
      )
    },
    parseHTML() {
      return [{ tag: `div[data-type="${name}"]` }]
    },
    renderHTML({ node, HTMLAttributes }) {
      const data: Record<string, string> = { 'data-type': name }
      for (const a of attrs) if (node.attrs[a] != null) data[`data-${a.toLowerCase()}`] = String(node.attrs[a])
      return ['div', mergeAttributes(HTMLAttributes, data)]
    },
    ...createAtomBlockMarkdownSpec({ nodeName: name, allowedAttributes: attrs }),
  })
}

// A database shown inside a page. The database is a child page of kind "database".
export const DatabaseBlock = atomBlock('databaseBlock', ['databaseId', 'viewId'])
// A link to a sub page, shown as a row with the page's icon and title.
export const PageBlock = atomBlock('pageBlock', ['pageId'])
export const FileBlock = atomBlock('fileBlock', ['fileId', 'name', 'size'])
export const EmbedBlock = atomBlock('embedBlock', ['url'])
export const TocBlock = atomBlock('tocBlock', [])

// An inline link to another page. The title is looked up when it is shown.
export const PageMention = Node.create({
  name: 'pageMention',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes() {
    return {
      pageId: { default: null, parseHTML: (el) => el.getAttribute('data-pageid') },
      label: { default: null, parseHTML: (el) => el.getAttribute('data-label') },
    }
  },
  parseHTML() {
    return [{ tag: 'span[data-type="pageMention"]' }]
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-type': 'pageMention',
        'data-pageid': node.attrs.pageId,
        'data-label': node.attrs.label,
        class: 'page-mention',
      }),
      node.attrs.label || 'Page',
    ]
  },
  renderText({ node }) {
    return node.attrs.label || 'Page'
  },
  ...createInlineMarkdownSpec({ nodeName: 'pageMention', selfClosing: true, allowedAttributes: ['pageId', 'label'] }),
})

// Marks the text an inline comment thread is about.
export const CommentMark = Mark.create({
  name: 'comment',
  inclusive: false,
  excludes: '',
  addAttributes() {
    return { threadId: { default: null, parseHTML: (el) => el.getAttribute('data-thread') } }
  },
  parseHTML() {
    return [{ tag: 'span[data-thread]' }]
  },
  renderHTML({ mark, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-thread': mark.attrs.threadId, class: 'comment-mark' }), 0]
  },
})

export const UserMention = Mention.configure({
  HTMLAttributes: { class: 'user-mention' },
  renderText: ({ node }) => `@${node.attrs.label ?? node.attrs.id}`,
})

// Extensions that define the schema. The browser adds editing behaviour on top (see web/src/editor).
export function schemaExtensions(
  opts: { collaboration?: boolean; codeBlock?: AnyExtension; overrides?: Record<string, AnyExtension> } = {},
): AnyExtension[] {
  const list: AnyExtension[] = [
    StarterKit.configure({
      undoRedo: opts.collaboration ? false : {},
      ...(opts.codeBlock ? { codeBlock: false as const } : {}),
      link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: 'noopener noreferrer nofollow' } },
      dropcursor: { width: 2 },
    }),
    ...(opts.codeBlock ? [opts.codeBlock] : []),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: true } }),
    Image.configure({ allowBase64: false }),
    Highlight.configure({ multicolor: true }),
    TextStyle,
    Color,
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    Details.configure({ persist: true, HTMLAttributes: { class: 'details' } }),
    DetailsSummary,
    DetailsContent,
    Callout,
    Columns,
    Column,
    DatabaseBlock,
    PageBlock,
    FileBlock,
    EmbedBlock,
    TocBlock,
    PageMention,
    UserMention,
    CommentMark,
  ]
  // The browser swaps in versions of some nodes that draw themselves with React.
  return list.map((e) => opts.overrides?.[e.name] ?? e)
}
