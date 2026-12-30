// Document content on the server: the schema, Markdown in and out, and plain text for search.
import { getSchema, type JSONContent } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import { schemaExtensions } from '../shared/extensions.ts'
import { badRequest } from './errors.ts'
import { keepUntouched } from './merge.ts'

const extensions = schemaExtensions()
export const schema = getSchema(extensions)
const markdown = new MarkdownManager({ extensions })

export const EMPTY_DOC: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] }

export function markdownToDoc(md: string): JSONContent {
  const text = md.replace(/\r\n/g, '\n')
  if (!text.trim()) return EMPTY_DOC
  let json: JSONContent
  try {
    json = markdown.parse(text)
    if (!json.content?.length) json = EMPTY_DOC
    // Throws when the content does not fit the schema.
    schema.nodeFromJSON(json).check()
  } catch (e) {
    throw badRequest(`That Markdown could not be turned into a document: ${(e as Error).message}`)
  }
  return json
}

export function docToMarkdown(doc: JSONContent | null | undefined): string {
  if (!doc?.content?.length) return ''
  return markdown.serialize(doc).trim()
}

// A change to a page's content, as the MCP tools give it.
export type ContentChange =
  // New Markdown for the whole page.
  | { markdown: string }
  // Markdown added after what is there.
  | { append: string }
  // Exact pieces of the page's Markdown to replace.
  | { edits: Array<{ old_text: string; new_text: string }> }

// The page's content after a change. A change to part of the page (append, edits) leaves the rest exactly as
// it is stored, including what Markdown cannot carry: see merge.ts. New Markdown for the whole page drops that.
export function changeContent(current: JSONContent | null | undefined, change: ContentChange): JSONContent {
  if ('markdown' in change) return markdownToDoc(change.markdown)
  const before = docToMarkdown(current)
  let after: string
  if ('append' in change) after = before ? `${before}\n\n${change.append}` : change.append
  else {
    after = before
    for (const e of change.edits) {
      const count = after.split(e.old_text).length - 1
      if (count !== 1) throw badRequest(`old_text must appear exactly once, but this appears ${count} times: ${e.old_text.slice(0, 80)}`)
      after = after.replace(e.old_text, () => e.new_text)
    }
  }
  const next = markdownToDoc(after)
  if (!current?.content?.length) return next
  // A merged block that does not fit the schema is given up for the tool's own, so an edit is never refused
  // because what was stored could not be carried over.
  return keepUntouched(current, markdownToDoc(before), next, fits)
}

function fits(node: JSONContent): boolean {
  try {
    schema.nodeFromJSON(node).check()
    return true
  } catch {
    return false
  }
}

const BLOCK_BREAK = new Set(['paragraph', 'heading', 'listItem', 'taskItem', 'codeBlock', 'tableRow', 'blockquote', 'detailsSummary'])

export function docToText(doc: JSONContent | null | undefined): string {
  const out: string[] = []
  const walk = (n: JSONContent) => {
    if (n.type === 'text') out.push(n.text ?? '')
    else if (n.type === 'pageMention' || n.type === 'mention') out.push(String(n.attrs?.label ?? ''))
    else if (n.type === 'fileBlock') out.push(String(n.attrs?.name ?? ''), '\n')
    else if (n.type === 'tableCell' || n.type === 'tableHeader') {
      n.content?.forEach(walk)
      out.push(' ')
      return
    }
    n.content?.forEach(walk)
    if (n.type && BLOCK_BREAK.has(n.type)) out.push('\n')
  }
  if (doc) walk(doc)
  return out
    .join('')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

// Ids of the databases and pages a document points at, so copies and exports can follow them.
export function referencedIds(doc: JSONContent | null | undefined): { databases: string[]; files: string[] } {
  const databases: string[] = []
  const files: string[] = []
  const walk = (n: JSONContent) => {
    if (n.type === 'databaseBlock' && n.attrs?.databaseId) databases.push(n.attrs.databaseId)
    if (n.type === 'fileBlock' && n.attrs?.fileId) files.push(n.attrs.fileId)
    n.content?.forEach(walk)
  }
  if (doc) walk(doc)
  return { databases, files }
}
