// Import and export: Markdown, CSV, HTML, and zip files of those (including a Notion export).
import { strToU8, unzipSync, zipSync, strFromU8 } from 'fflate'
import { marked } from 'marked'
import type { Ctx, User } from './context.ts'
import { docToMarkdown, markdownToDoc } from './content.ts'
import { exportCsv, importCsv } from './databases.ts'
import { badRequest } from './errors.ts'
import { saveFile } from './files.ts'
import { createPage, loadPage } from './pages.ts'

const safeName = (s: string) =>
  (s || 'Untitled')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .trim()
    .slice(0, 80) || 'Untitled'

export async function pageMarkdown(ctx: Ctx, user: User | null, id: string): Promise<{ title: string; markdown: string }> {
  const p = await loadPage(ctx.db, user, id)
  // In a file for people, a link to another page reads better as an ordinary link than as the
  // editor's own shortcode. The MCP tools keep the shortcode, which goes back in without loss.
  const body = docToMarkdown(await ctx.collab.getContent(id)).replace(
    /\[pageMention pageId="([0-9a-f]+)" label="([^"]*)"\]/g,
    (_, pageId: string, label: string) => `[${label || 'Page'}](${ctx.config.baseUrl}/p/${pageId})`,
  )
  return { title: p.title, markdown: `# ${p.title || 'Untitled'}\n\n${body}\n` }
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

export async function pageHtml(ctx: Ctx, user: User, id: string): Promise<{ title: string; html: string }> {
  const { title, markdown } = await pageMarkdown(ctx, user, id)
  const body = await marked.parse(markdown, { gfm: true })
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title || 'Untitled')}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:720px;margin:2rem auto;padding:0 1rem;color-scheme:light dark}
pre{overflow:auto;padding:1rem;border:1px solid #8884;border-radius:6px}table{border-collapse:collapse}td,th{border:1px solid #8886;padding:.3rem .6rem}
img{max-width:100%}blockquote{border-left:3px solid #8886;margin-left:0;padding-left:1rem}</style></head>
<body>${body}</body></html>`
  return { title, html }
}

// A page and everything under it as a zip: one .md per page, one .csv per database.
export async function exportZip(ctx: Ctx, user: User, id: string): Promise<{ name: string; data: Uint8Array }> {
  const root = await loadPage(ctx.db, user, id)
  const files: Record<string, Uint8Array> = {}
  const used = new Set<string>()
  const unique = (path: string, ext: string) => {
    let name = `${path}${ext}`
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${path} ${i}${ext}`
    used.add(name.toLowerCase())
    return name
  }
  const walk = async (pageId: string, dir: string) => {
    const p = await loadPage(ctx.db, user, pageId)
    const base = `${dir}${safeName(p.title)}`
    let file: string
    if (p.kind === 'database') {
      file = unique(base, '.csv')
      files[file] = strToU8(await exportCsv(ctx, user, pageId))
    } else {
      file = unique(base, '.md')
      files[file] = strToU8((await pageMarkdown(ctx, user, pageId)).markdown)
    }
    const children = await ctx.db.query('select id from pages where parent_id = $1 and deleted_at is null order by position, created_at', [
      pageId,
    ])
    for (const c of children.rows) await walk(c.id, `${file.replace(/\.(md|csv)$/, '')}/`)
  }
  await walk(id, '')
  return { name: `${safeName(root.title)}.zip`, data: zipSync(files, { level: 6 }) }
}

// Notion adds a 32 character id to every exported name.
const stripNotionId = (s: string) => s.replace(/\s[0-9a-f]{32}$/i, '').trim()

function splitTitle(markdown: string, fallback: string): { title: string; body: string } {
  const m = markdown.match(/^\s*#\s+(.+)\n?/)
  if (m) return { title: m[1].trim(), body: markdown.slice(m[0].length) }
  return { title: fallback, body: markdown }
}

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

export interface ImportInput {
  name: string
  data: Buffer
  parentId?: string | null
  workspaceId?: string | null
  private?: boolean
}

export async function importFile(ctx: Ctx, user: User, input: ImportInput): Promise<{ pageIds: string[]; count: number }> {
  const lower = input.name.toLowerCase()
  const base = stripNotionId(input.name.replace(/\.[^.]+$/, ''))
  if (lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.txt')) {
    const { title, body } = splitTitle(input.data.toString('utf8'), base)
    const id = await createPage(ctx, user, {
      parentId: input.parentId,
      workspaceId: input.workspaceId,
      private: input.private,
      title,
      content: markdownToDoc(body),
    })
    return { pageIds: [id], count: 1 }
  }
  if (lower.endsWith('.csv')) {
    const id = await importCsv(ctx, user, {
      parentId: input.parentId,
      workspaceId: input.workspaceId,
      private: input.private,
      title: base,
      csv: input.data.toString('utf8'),
    })
    return { pageIds: [id], count: 1 }
  }
  if (lower.endsWith('.zip')) return importZip(ctx, user, input)
  throw badRequest('Import takes .md, .csv and .zip files.')
}

async function importZip(ctx: Ctx, user: User, input: ImportInput): Promise<{ pageIds: string[]; count: number }> {
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(new Uint8Array(input.data))
  } catch {
    throw badRequest('That zip file could not be read.')
  }
  // A Notion export can hold one zip inside another.
  for (const [path, data] of Object.entries(entries)) {
    if (path.toLowerCase().endsWith('.zip')) {
      delete entries[path]
      try {
        Object.assign(entries, unzipSync(data))
      } catch {
        // Left out: not a readable zip.
      }
    }
  }
  const paths = Object.keys(entries)
    .filter((p) => !p.endsWith('/') && !p.split('/').some((s) => s.startsWith('.') || s === '__MACOSX'))
    .sort()
  if (paths.length > 3000) throw badRequest('That zip has more than 3,000 files. Import it in parts.')
  // path without extension -> the page made for it, so files in a same-named folder become its children.
  const made = new Map<string, string>()
  const roots: string[] = []
  let count = 0
  const parentFor = (path: string): string | null | undefined => {
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
    if (!dir) return input.parentId
    return made.get(dir) ?? parentFor(dir)
  }
  const docs = paths.filter((p) => /\.(md|markdown|csv)$/i.test(p) && !/_all\.csv$/i.test(p))
  // Shallow paths first, so a parent exists before its children.
  docs.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
  for (const path of docs) {
    const key = path.replace(/\.[^.]+$/, '')
    const name = stripNotionId(key.slice(key.lastIndexOf('/') + 1))
    const parentId = parentFor(path)
    const top = parentId === input.parentId
    let id: string
    if (/\.csv$/i.test(path)) {
      id = await importCsv(ctx, user, {
        parentId,
        workspaceId: input.workspaceId,
        private: top ? input.private : undefined,
        title: name,
        csv: strFromU8(entries[path]),
      })
    } else {
      const { title, body } = splitTitle(strFromU8(entries[path]), name)
      id = await createPage(ctx, user, { parentId, workspaceId: input.workspaceId, private: top ? input.private : undefined, title })
      const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : ''
      const withImages = await replaceImages(ctx, user, id, body, dir, entries)
      let content
      try {
        content = markdownToDoc(withImages)
      } catch {
        // A file that does not parse comes in as plain text, so nothing is lost.
        content = { type: 'doc', content: [{ type: 'codeBlock', content: [{ type: 'text', text: body }] }] }
      }
      await ctx.collab.setContent(id, content, user)
    }
    made.set(key, id)
    if (top) roots.push(id)
    count++
  }
  if (!count) throw badRequest('That zip has no .md or .csv files.')
  return { pageIds: roots, count }
}

// Uploads pictures the Markdown points at inside the zip and rewrites the links.
async function replaceImages(ctx: Ctx, user: User, pageId: string, markdown: string, dir: string, entries: Record<string, Uint8Array>) {
  const matches = [...markdown.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)]
  let out = markdown
  for (const m of matches) {
    const target = m[2]
    if (/^[a-z]+:/i.test(target)) continue
    let rel: string
    try {
      rel = decodeURIComponent(target)
    } catch {
      rel = target
    }
    const data = entries[dir + rel] ?? entries[rel]
    const ext = rel.split('.').pop()?.toLowerCase() ?? ''
    if (!data || !IMAGE_TYPES[ext]) continue
    const file = await saveFile(ctx, user, { name: rel.split('/').pop()!, mime: IMAGE_TYPES[ext], data: Buffer.from(data), pageId })
    out = out.split(m[0]).join(`![${m[1]}](${file.url})`)
  }
  return out
}
