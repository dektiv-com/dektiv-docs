// Document content on the server: the schema, Markdown in and out, and plain text for search.
import { getSchema, type JSONContent } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import { schemaExtensions } from '../shared/extensions.ts'
import { badRequest } from './errors.ts'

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
