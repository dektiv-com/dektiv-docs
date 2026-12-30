// Databases: properties, rows and views. A database is a page of kind "database";
// its rows are its child pages, with property values in pages.props keyed by property id.
import type { JSONContent } from '@tiptap/core'
import {
  applyView,
  defaultStatusOptions,
  displayValue,
  OPTION_COLORS,
  PROPERTY_TYPES,
  rawValue,
  VIEW_TYPES,
  type DateValue,
  type FilterGroup,
  type Person,
  type Property,
  type PropertyType,
  type Row,
  type Sort,
  type View,
  type ViewConfig,
} from '../shared/database.ts'
import { formulaError, runFormula, type FormulaValue } from '../shared/formula.ts'
import type { Ctx, User } from './context.ts'
import type { Queryable } from './db.ts'
import { badRequest, notFound } from './errors.ts'
import { newId } from './ids.ts'
import { loadPage, maySee, peopleFor, type Viewer } from './access.ts'
import { assertUnlocked, createPage, trashPage } from './pages.ts'

const shortId = () => newId().slice(0, 8)

interface DatabaseRecord {
  id: string
  title: string
  icon: string | null
  description: string
  properties: Property[]
  privateTo: string | null
  workspaceId: string
}

export async function loadDatabase(db: Queryable, viewer: Viewer, id: string): Promise<DatabaseRecord> {
  const page = await loadPage(db, viewer, id)
  const r = await db.query('select properties, description from databases where page_id = $1', [id])
  if (page.kind !== 'database' || !r.rows[0]) throw notFound('That database does not exist.')
  return {
    id,
    title: page.title,
    icon: page.icon,
    description: r.rows[0].description,
    properties: r.rows[0].properties,
    privateTo: page.private_to,
    workspaceId: page.workspace_id,
  }
}

export async function loadRows(db: Queryable, databaseId: string): Promise<Row[]> {
  const r = await db.query(
    `select id, title, icon, cover, props, position, created_at, created_by, updated_at, updated_by from pages
     where parent_id = $1 and is_row and deleted_at is null and not is_template order by position, created_at`,
    [databaseId],
  )
  return r.rows.map((x) => ({
    id: x.id,
    title: x.title,
    icon: x.icon,
    cover: x.cover,
    props: x.props ?? {},
    position: x.position,
    createdAt: x.created_at.toISOString(),
    createdBy: x.created_by,
    updatedAt: x.updated_at.toISOString(),
    updatedBy: x.updated_by,
  }))
}

// The ids of the people a database's rows name: in person properties, and as who made or last changed a row
// when the database has a property that shows it.
function namedPeople(properties: Property[], rows: Row[]): Set<string> {
  const ids = new Set<string>()
  const persons = properties.filter((p) => p.type === 'person')
  const makers = properties.some((p) => p.type === 'created_by')
  const editors = properties.some((p) => p.type === 'last_edited_by')
  for (const row of rows) {
    if (makers && row.createdBy) ids.add(row.createdBy)
    if (editors && row.updatedBy) ids.add(row.updatedBy)
    for (const p of persons) for (const id of [row.props[p.id]].flat()) if (typeof id === 'string') ids.add(id)
  }
  return ids
}

function formulaInput(row: Row, p: Property, people: Person[]): FormulaValue {
  const v = rawValue(row, p)
  if (v == null) return null
  if (p.type === 'number' || p.type === 'checkbox') return v as number | boolean
  if (p.type === 'date') return (v as DateValue).start
  if (p.type === 'formula' || p.type === 'rollup') return Array.isArray(v) ? v.join(', ') : (v as FormulaValue)
  return displayValue(row, p, { people })
}

function computeFormulas(properties: Property[], rows: Row[], people: Person[]) {
  const formulas = properties.filter((p) => p.type === 'formula' && p.formula)
  if (!formulas.length) return
  for (const row of rows) {
    row.computed ??= {}
    for (const f of formulas) {
      const seen = new Set<string>([f.id])
      const read = (name: string): FormulaValue => {
        const p = properties.find((x) => x.name === name)
        if (!p) return null
        if (p.type === 'formula') {
          // A formula may read another formula, but not itself through a loop.
          if (seen.has(p.id) || !p.formula) return null
          seen.add(p.id)
          const v = runFormula(p.formula, read)
          seen.delete(p.id)
          return v
        }
        return formulaInput(row, p, people)
      }
      row.computed[f.id] = runFormula(f.formula!, read)
    }
  }
}

function rollupValue(p: Property, values: unknown[], texts: string[]): unknown {
  const present = values.filter((v) => v != null && v !== '' && !(Array.isArray(v) && !v.length))
  const numbers = present.filter((v): v is number => typeof v === 'number')
  switch (p.rollup!.fn) {
    case 'count':
      return values.length
    case 'count_values':
      return present.length
    case 'sum':
      return numbers.reduce((a, b) => a + b, 0)
    case 'average':
      return numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : null
    case 'min':
      return numbers.length ? Math.min(...numbers) : null
    case 'max':
      return numbers.length ? Math.max(...numbers) : null
    case 'percent_checked':
      return values.length ? values.filter((v) => v === true).length / values.length : null
    default:
      return texts.filter(Boolean)
  }
}

// Fills in row.computed: formula results, rollups, and the titles of related rows.
// Rows of another database are read only when the viewer may open that database. Otherwise the relation
// shows no titles and its rollups are empty, as if the rows were gone.
export async function computeRows(db: Queryable, viewer: Viewer, properties: Property[], rows: Row[], people: Person[]) {
  const relations = properties.filter((p) => p.type === 'relation' && p.relation?.databaseId)
  const targets = new Map<string, { properties: Property[]; rows: Map<string, Row> }>()
  for (const databaseId of new Set(relations.map((p) => p.relation!.databaseId))) {
    if (!(await maySee(db, viewer, databaseId))) continue
    const d = await db.query('select properties from databases where page_id = $1', [databaseId])
    if (!d.rows[0]) continue
    const targetRows = await loadRows(db, databaseId)
    computeFormulas(d.rows[0].properties, targetRows, people)
    targets.set(databaseId, { properties: d.rows[0].properties, rows: new Map(targetRows.map((r) => [r.id, r])) })
  }
  for (const row of rows) {
    row.computed ??= {}
    for (const rel of relations) {
      const target = targets.get(rel.relation!.databaseId)
      const titles: Record<string, string> = {}
      for (const id of (row.props[rel.id] as string[] | undefined) ?? []) {
        const t = target?.rows.get(id)
        if (t) titles[id] = t.title
      }
      row.computed[`${rel.id}:titles`] = titles
    }
    for (const p of properties) {
      if (p.type !== 'rollup' || !p.rollup) continue
      const rel = relations.find((r) => r.id === p.rollup!.relationId)
      const target = rel && targets.get(rel.relation!.databaseId)
      const targetProp = target?.properties.find((x) => x.id === p.rollup!.targetId)
      if (!rel || !target || !targetProp) {
        row.computed[p.id] = null
        continue
      }
      const related = ((row.props[rel.id] as string[] | undefined) ?? []).map((id) => target.rows.get(id)).filter((r): r is Row => !!r)
      row.computed[p.id] = rollupValue(
        p,
        related.map((r) => rawValue(r, targetProp)),
        related.map((r) => displayValue(r, targetProp, { people })),
      )
    }
  }
  computeFormulas(properties, rows, people)
}

// The views of a database the viewer may open.
export async function listViews(db: Queryable, viewer: Viewer, databaseId: string): Promise<View[]> {
  await loadDatabase(db, viewer, databaseId)
  const r = await db.query('select id, name, type, config, position from views where database_id = $1 order by position', [databaseId])
  return r.rows
}

export async function getDatabase(ctx: Ctx, viewer: Viewer, id: string) {
  const database = await loadDatabase(ctx.db, viewer, id)
  const [rows, views] = await Promise.all([loadRows(ctx.db, id), listViews(ctx.db, viewer, id)])
  const people = await peopleFor(ctx.db, viewer, database.workspaceId, namedPeople(database.properties, rows))
  await computeRows(ctx.db, viewer, database.properties, rows, people)
  const templates = await ctx.db.query(
    'select id, title, icon from pages where parent_id = $1 and is_template and deleted_at is null order by title',
    [id],
  )
  return { ...database, views, rows, people, templates: templates.rows }
}

async function saveProperties(ctx: Ctx, id: string, properties: Property[]) {
  await ctx.db.query('update databases set properties = $2 where page_id = $1', [id, JSON.stringify(properties)])
  ctx.hub.emit({ type: 'database', id })
}

function cleanOptions(options: unknown, type: PropertyType) {
  if (!Array.isArray(options)) return undefined
  return options
    .filter((o) => o && String(o.name ?? '').trim())
    .map((o, i) => ({
      id: typeof o.id === 'string' && o.id ? o.id : shortId(),
      name: String(o.name).trim().slice(0, 100),
      color: OPTION_COLORS.includes(o.color) ? o.color : OPTION_COLORS[(i + 1) % OPTION_COLORS.length],
      ...(type === 'status' ? { group: ['todo', 'in_progress', 'done'].includes(o.group) ? o.group : 'todo' } : {}),
    }))
}

export interface PropertyInput {
  name?: string
  type?: PropertyType
  options?: Array<{ id?: string; name: string; color?: string; group?: string }>
  numberFormat?: Property['numberFormat']
  relation?: { databaseId: string }
  rollup?: Property['rollup']
  formula?: string
}

function uniqueName(properties: Property[], wanted: string, exceptId?: string): string {
  const base = wanted.trim().slice(0, 100) || 'Property'
  let name = base
  for (let i = 2; properties.some((p) => p.id !== exceptId && p.name.toLowerCase() === name.toLowerCase()); i++) name = `${base} ${i}`
  return name
}

async function applyTypeSettings(ctx: Ctx, user: User, workspaceId: string, p: Property, input: PropertyInput) {
  if (input.options !== undefined) p.options = cleanOptions(input.options, p.type)
  if (['select', 'multi_select'].includes(p.type)) p.options ??= []
  else if (p.type === 'status') {
    if (!p.options?.length) p.options = defaultStatusOptions(shortId)
    p.options = p.options.map((o) => ({ ...o, group: o.group ?? 'todo' }))
  } else delete p.options
  if (input.numberFormat !== undefined) p.numberFormat = input.numberFormat
  if (p.type === 'relation') {
    const target = input.relation?.databaseId ?? p.relation?.databaseId
    if (!target) throw badRequest('A relation needs the database it points to.')
    // Rows of the other database are shown to everyone who can read this one, so both must be in one workspace.
    // An older relation is left as it is, so a database that was moved can still be edited.
    const other = await loadDatabase(ctx.db, user, target)
    if (input.relation?.databaseId && other.workspaceId !== workspaceId)
      throw badRequest('A relation can only point to a database in the same workspace.')
    p.relation = { databaseId: target }
  } else delete p.relation
  if (p.type === 'rollup') {
    const r = input.rollup ?? p.rollup
    if (!r?.relationId || !r.targetId) throw badRequest('A rollup needs a relation and the property to read through it.')
    p.rollup = { relationId: r.relationId, targetId: r.targetId, fn: r.fn ?? 'show' }
  } else delete p.rollup
  if (p.type === 'formula') {
    const f = input.formula ?? p.formula ?? ''
    const err = f ? formulaError(f) : null
    if (err) throw badRequest(`The formula cannot be read: ${err}`)
    p.formula = f
  } else delete p.formula
}

export async function addProperty(ctx: Ctx, user: User, databaseId: string, input: PropertyInput): Promise<Property> {
  const d = await loadDatabase(ctx.db, user, databaseId)
  const type = input.type ?? 'text'
  if (!PROPERTY_TYPES.includes(type) || type === 'title') throw badRequest(`Unknown property type ${type}.`)
  const p: Property = { id: shortId(), name: uniqueName(d.properties, input.name ?? ''), type }
  await applyTypeSettings(ctx, user, d.workspaceId, p, input)
  await saveProperties(ctx, databaseId, [...d.properties, p])
  return p
}

// Values that still make sense after a type change are kept. The rest are dropped.
function convertValue(v: unknown, from: Property, to: Property, people: Person[]): unknown {
  if (v == null) return undefined
  const textual = ['text', 'url', 'email', 'phone']
  const asText = () => displayValue({ props: { [from.id]: v } } as unknown as Row, from, { people })
  if (textual.includes(to.type)) return asText() || undefined
  if (to.type === 'number') {
    const n = Number(asText().replace(/[,£$€%\s]/g, ''))
    return asText() && !Number.isNaN(n) ? n : undefined
  }
  if (to.type === 'checkbox') return v === true || ['yes', 'true', '1'].includes(asText().toLowerCase())
  if (['select', 'status', 'multi_select'].includes(to.type)) {
    const names = ['select', 'status', 'multi_select'].includes(from.type)
      ? ([] as string[])
          .concat(v as string | string[])
          .map((id) => from.options?.find((o) => o.id === id)?.name)
          .filter((n): n is string => !!n)
      : asText()
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
    const ids = names.map((name) => {
      let o = to.options!.find((x) => x.name.toLowerCase() === name.toLowerCase())
      if (!o) {
        o = {
          id: shortId(),
          name,
          color: OPTION_COLORS[to.options!.length % OPTION_COLORS.length],
          ...(to.type === 'status' ? { group: 'todo' as const } : {}),
        }
        to.options!.push(o)
      }
      return o.id
    })
    if (!ids.length) return undefined
    return to.type === 'multi_select' ? ids : ids[0]
  }
  if (to.type === 'date' && from.type === 'text' && /^\d{4}-\d{2}-\d{2}/.test(String(v))) return { start: String(v).slice(0, 10) }
  return undefined
}

export async function updateProperty(
  ctx: Ctx,
  user: User,
  databaseId: string,
  propertyId: string,
  input: PropertyInput,
): Promise<Property> {
  const d = await loadDatabase(ctx.db, user, databaseId)
  const current = d.properties.find((x) => x.id === propertyId)
  if (!current) throw notFound('That property does not exist.')
  const p: Property = structuredClone(current)
  if (input.name !== undefined) p.name = uniqueName(d.properties, input.name, p.id)
  const typeChanged = input.type !== undefined && input.type !== current.type
  if (typeChanged) {
    if (current.type === 'title' || input.type === 'title') throw badRequest('The title property cannot change type.')
    if (!PROPERTY_TYPES.includes(input.type!)) throw badRequest(`Unknown property type ${input.type}.`)
    p.type = input.type!
    const optionTypes = ['select', 'status', 'multi_select']
    if (!(optionTypes.includes(current.type) && optionTypes.includes(p.type))) delete p.options
  }
  await applyTypeSettings(ctx, user, d.workspaceId, p, input)
  if (typeChanged) {
    const people = await peopleFor(ctx.db, user, d.workspaceId)
    const rows = await ctx.db.query('select id, props from pages where parent_id = $1 and is_row', [databaseId])
    for (const row of rows.rows) {
      if (row.props?.[propertyId] === undefined) continue
      const next = convertValue(row.props[propertyId], current, p, people)
      const props = { ...row.props }
      if (next === undefined) delete props[propertyId]
      else props[propertyId] = next
      await ctx.db.query('update pages set props = $2 where id = $1', [row.id, JSON.stringify(props)])
    }
  } else if (input.options !== undefined && p.options) {
    // Options that were removed disappear from the rows too.
    const keep = new Set(p.options.map((o) => o.id))
    const gone = (current.options ?? []).filter((o) => !keep.has(o.id))
    if (gone.length) {
      const rows = await ctx.db.query('select id, props from pages where parent_id = $1 and is_row and props ? $2', [
        databaseId,
        propertyId,
      ])
      for (const row of rows.rows) {
        const v = row.props[propertyId]
        let next = Array.isArray(v) ? v.filter((id: string) => keep.has(id)) : keep.has(v) ? v : undefined
        if (Array.isArray(next) && !next.length) next = undefined
        const props = { ...row.props }
        if (next === undefined) delete props[propertyId]
        else props[propertyId] = next
        await ctx.db.query('update pages set props = $2 where id = $1', [row.id, JSON.stringify(props)])
      }
    }
  }
  await saveProperties(
    ctx,
    databaseId,
    d.properties.map((x) => (x.id === propertyId ? p : x)),
  )
  return p
}

export async function deleteProperty(ctx: Ctx, user: User, databaseId: string, propertyId: string) {
  const d = await loadDatabase(ctx.db, user, databaseId)
  const p = d.properties.find((x) => x.id === propertyId)
  if (!p) return
  if (p.type === 'title') throw badRequest('The title property cannot be deleted.')
  await ctx.db.query(`update pages set props = props - $2 where parent_id = $1 and is_row`, [databaseId, propertyId])
  await saveProperties(
    ctx,
    databaseId,
    d.properties.filter((x) => x.id !== propertyId),
  )
}

export async function reorderProperties(ctx: Ctx, user: User, databaseId: string, order: string[]) {
  const d = await loadDatabase(ctx.db, user, databaseId)
  const rank = (p: Property) => {
    const i = order.indexOf(p.id)
    return i < 0 ? order.length + d.properties.indexOf(p) : i
  }
  await saveProperties(
    ctx,
    databaseId,
    [...d.properties].sort((a, b) => rank(a) - rank(b)),
  )
}

export async function updateDatabase(ctx: Ctx, user: User, databaseId: string, input: { description?: string }) {
  await loadDatabase(ctx.db, user, databaseId)
  if (input.description !== undefined)
    await ctx.db.query('update databases set description = $2 where page_id = $1', [databaseId, String(input.description).slice(0, 2000)])
  ctx.hub.emit({ type: 'database', id: databaseId })
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})?)?$/

interface Normalizer {
  people: Array<Person & { email?: string }>
  // Set when a select value names an option that does not exist yet and one was added.
  changed: boolean
  // Titles of rows in related databases, loaded on demand.
  relatedByTitle: (databaseId: string, title: string) => Promise<string | null>
}

// Checks one property value and puts it in stored form. Options and people may be given by name.
async function normalizeValue(p: Property, value: unknown, n: Normalizer): Promise<unknown> {
  if (value === null || value === undefined || value === '') return undefined
  const option = (v: unknown): string => {
    const s = String(v).trim()
    let o = p.options?.find((x) => x.id === s) ?? p.options?.find((x) => x.name.toLowerCase() === s.toLowerCase())
    if (!o) {
      o = {
        id: shortId(),
        name: s.slice(0, 100),
        color: OPTION_COLORS[((p.options?.length ?? 0) + 1) % OPTION_COLORS.length],
        ...(p.type === 'status' ? { group: 'todo' as const } : {}),
      }
      p.options = [...(p.options ?? []), o]
      n.changed = true
    }
    return o.id
  }
  switch (p.type) {
    case 'text':
    case 'url':
    case 'email':
    case 'phone':
      return String(value).slice(0, 20000)
    case 'number': {
      const num = typeof value === 'number' ? value : Number(String(value).replace(/[,\s]/g, ''))
      if (Number.isNaN(num)) throw badRequest(`${p.name} needs a number.`)
      return num
    }
    case 'checkbox':
      return value === true || value === 'true' || value === 'yes'
    case 'select':
    case 'status':
      return option(Array.isArray(value) ? value[0] : value)
    case 'multi_select': {
      const list = Array.isArray(value) ? value : String(value).split(',')
      const ids = [
        ...new Set(
          list
            .map((v) => String(v).trim())
            .filter(Boolean)
            .map(option),
        ),
      ]
      return ids.length ? ids : undefined
    }
    case 'date': {
      const d = typeof value === 'string' ? { start: value } : (value as DateValue)
      if (!d?.start || !DATE_RE.test(d.start)) throw badRequest(`${p.name} needs a date such as 2027-01-31.`)
      if (d.end && !DATE_RE.test(d.end)) throw badRequest(`${p.name} has an end date that cannot be read.`)
      return d.end && d.end > d.start ? { start: d.start, end: d.end } : { start: d.start }
    }
    case 'person': {
      const list = Array.isArray(value) ? value : String(value).split(',')
      const ids = list.map((v) => {
        const s = String(v).trim().toLowerCase()
        const u = n.people.find((x) => x.id === s || x.name.toLowerCase() === s || x.email?.toLowerCase() === s)
        if (!u) throw badRequest(`${p.name}: there is no member called ${String(v).trim()}.`)
        return u.id
      })
      return ids.length ? [...new Set(ids)] : undefined
    }
    case 'relation': {
      const list = Array.isArray(value) ? value : [value]
      const ids: string[] = []
      for (const v of list) {
        const s = String(v).trim()
        const id = /^[0-9a-f]{24}$/.test(s) ? s : await n.relatedByTitle(p.relation!.databaseId, s)
        if (!id) throw badRequest(`${p.name}: no row called ${s} in the related database.`)
        ids.push(id)
      }
      return ids.length ? [...new Set(ids)] : undefined
    }
    case 'files': {
      if (!Array.isArray(value)) throw badRequest(`${p.name} needs a list of files.`)
      return value
        .filter((f) => f && typeof f.fileId === 'string')
        .map((f) => ({ fileId: f.fileId, name: String(f.name ?? 'File').slice(0, 200) }))
    }
    default:
      // Title, formulas, rollups and the created and edited fields are not stored in props.
      return undefined
  }
}

// Turns { property id or name: value } into stored props. Unknown names are an error, so a typo is not lost silently.
async function normalizeProps(ctx: Ctx, user: User, d: DatabaseRecord, input: Record<string, unknown>) {
  // A person given by name or email is looked for among the people this member may see here.
  const people = await peopleFor(ctx.db, user, d.workspaceId, [], { email: true })
  const n: Normalizer = {
    people,
    changed: false,
    relatedByTitle: async (databaseId, title) => {
      const r = await ctx.db.query(
        'select id from pages where parent_id = $1 and is_row and deleted_at is null and lower(title) = lower($2) limit 1',
        [databaseId, title],
      )
      return r.rows[0]?.id ?? null
    },
  }
  const properties = structuredClone(d.properties)
  const set: Record<string, unknown> = {}
  const unset: string[] = []
  let title: string | undefined
  for (const [key, value] of Object.entries(input)) {
    const p = properties.find((x) => x.id === key) ?? properties.find((x) => x.name.toLowerCase() === key.toLowerCase())
    if (!p) throw badRequest(`This database has no property called ${key}. It has: ${properties.map((x) => x.name).join(', ')}.`)
    if (p.type === 'title') {
      title = String(value ?? '')
      continue
    }
    const v = await normalizeValue(p, value, n)
    if (v === undefined) unset.push(p.id)
    else set[p.id] = v
  }
  if (n.changed) await ctx.db.query('update databases set properties = $2 where page_id = $1', [d.id, JSON.stringify(properties)])
  return { set, unset, title }
}

export interface RowInput {
  title?: string
  icon?: string | null
  props?: Record<string, unknown>
  content?: JSONContent
  templateId?: string
}

export async function createRow(ctx: Ctx, user: User, databaseId: string, input: RowInput): Promise<string> {
  const d = await loadDatabase(ctx.db, user, databaseId)
  const { set, title } = await normalizeProps(ctx, user, d, input.props ?? {})
  let content = input.content
  let icon = input.icon
  let props = set
  if (input.templateId) {
    const t = await ctx.db.query('select content, icon, props from pages where id = $1 and parent_id = $2 and is_template', [
      input.templateId,
      databaseId,
    ])
    if (t.rows[0]) {
      content ??=
        (ctx.collab.server.documents.has(input.templateId) ? await ctx.collab.getContent(input.templateId) : t.rows[0].content) ?? undefined
      icon ??= t.rows[0].icon
      props = { ...t.rows[0].props, ...set }
    }
  }
  return createPage(ctx, user, { parentId: databaseId, title: input.title ?? title ?? '', icon, props, content })
}

export async function updateRow(ctx: Ctx, user: User, rowId: string, input: RowInput) {
  const page = await loadPage(ctx.db, user, rowId)
  if (!page.is_row || !page.parent_id) throw badRequest('That page is not a database row.')
  assertUnlocked(page)
  const d = await loadDatabase(ctx.db, user, page.parent_id)
  const { set, unset, title } = await normalizeProps(ctx, user, d, input.props ?? {})
  const props = { ...page.props, ...set }
  for (const id of unset) delete props[id]
  const newTitle = input.title ?? title
  await ctx.db.query(
    `update pages set props = $2, title = coalesce($3, title), icon = case when $4 then $5 else icon end, updated_at = now(), updated_by = $6
     where id = $1`,
    [rowId, JSON.stringify(props), newTitle ?? null, input.icon !== undefined, input.icon ?? null, user.id],
  )
  ctx.hub.emit({ type: 'database', id: d.id })
  ctx.hub.emit({ type: 'page', id: rowId })
}

export async function deleteRow(ctx: Ctx, user: User, rowId: string) {
  await trashPage(ctx, user, rowId)
}

function cleanConfig(config: unknown): ViewConfig {
  const c = (config && typeof config === 'object' ? config : {}) as ViewConfig
  if (JSON.stringify(c).length > 50_000) throw badRequest('That view has too many settings.')
  return c
}

export async function createView(
  ctx: Ctx,
  user: User,
  databaseId: string,
  input: { name?: string; type?: string; config?: unknown },
): Promise<View> {
  const d = await loadDatabase(ctx.db, user, databaseId)
  const type = (input.type ?? 'table') as View['type']
  if (!VIEW_TYPES.includes(type)) throw badRequest(`Unknown view type ${type}. Use one of: ${VIEW_TYPES.join(', ')}.`)
  const config = cleanConfig(input.config)
  // A board groups by the first status or select property, and a calendar uses the first date, unless told otherwise.
  if (type === 'board' && !config.groupBy)
    config.groupBy = d.properties.find((p) => p.type === 'status')?.id ?? d.properties.find((p) => p.type === 'select')?.id
  if ((type === 'calendar' || type === 'timeline') && !config.dateProperty)
    config.dateProperty = d.properties.find((p) => p.type === 'date')?.id
  const r = await ctx.db.query('select coalesce(max(position), 0) + 1 as n from views where database_id = $1', [databaseId])
  const view: View = {
    id: newId(),
    name:
      String(input.name ?? '')
        .trim()
        .slice(0, 100) || type[0].toUpperCase() + type.slice(1),
    type,
    config,
    position: r.rows[0].n,
  }
  await ctx.db.query('insert into views (id, database_id, name, type, config, position) values ($1, $2, $3, $4, $5, $6)', [
    view.id,
    databaseId,
    view.name,
    view.type,
    JSON.stringify(view.config),
    view.position,
  ])
  ctx.hub.emit({ type: 'database', id: databaseId })
  return view
}

export async function updateView(
  ctx: Ctx,
  user: User,
  viewId: string,
  input: { name?: string; type?: string; config?: unknown; position?: number },
) {
  const v = await ctx.db.query('select database_id from views where id = $1', [viewId])
  if (!v.rows[0]) throw notFound('That view does not exist.')
  await loadDatabase(ctx.db, user, v.rows[0].database_id)
  if (input.type !== undefined && !VIEW_TYPES.includes(input.type as View['type'])) throw badRequest(`Unknown view type ${input.type}.`)
  await ctx.db.query(
    `update views set name = coalesce($2, name), type = coalesce($3, type), config = coalesce($4, config), position = coalesce($5, position)
     where id = $1`,
    [
      viewId,
      input.name?.trim().slice(0, 100) || null,
      input.type ?? null,
      input.config === undefined ? null : JSON.stringify(cleanConfig(input.config)),
      input.position ?? null,
    ],
  )
  ctx.hub.emit({ type: 'database', id: v.rows[0].database_id })
}

export async function deleteView(ctx: Ctx, user: User, viewId: string) {
  const v = await ctx.db.query('select database_id from views where id = $1', [viewId])
  if (!v.rows[0]) return
  await loadDatabase(ctx.db, user, v.rows[0].database_id)
  const count = await ctx.db.query('select count(*) as n from views where database_id = $1', [v.rows[0].database_id])
  if (count.rows[0].n <= 1) throw badRequest('A database keeps at least one view.')
  await ctx.db.query('delete from views where id = $1', [viewId])
  ctx.hub.emit({ type: 'database', id: v.rows[0].database_id })
}

export interface QueryInput {
  viewId?: string
  filter?: FilterGroup
  sorts?: Sort[]
  limit?: number
  offset?: number
}

// Rows as plain values keyed by property name, for the MCP tools and exports.
export async function queryDatabase(ctx: Ctx, user: User, databaseId: string, input: QueryInput = {}) {
  const d = await getDatabase(ctx, user, databaseId)
  let config: ViewConfig = {}
  if (input.viewId) {
    const view = d.views.find((v) => v.id === input.viewId || v.name.toLowerCase() === input.viewId!.toLowerCase())
    if (!view) throw notFound(`That view does not exist. Views: ${d.views.map((v) => v.name).join(', ')}.`)
    config = view.config
  }
  // Filters and sorts from the caller name properties; ids are looked up here.
  const byName = (key: string) =>
    d.properties.find((p) => p.id === key)?.id ?? d.properties.find((p) => p.name.toLowerCase() === key.toLowerCase())?.id
  const fixFilter = (f: FilterGroup): FilterGroup => ({
    op: f.op === 'or' ? 'or' : 'and',
    conditions: (f.conditions ?? []).map((c) => {
      if ('conditions' in c) return fixFilter(c)
      const key = (c as { property?: string }).property ?? c.propertyId
      const id = byName(String(key))
      if (!id) throw badRequest(`This database has no property called ${key}.`)
      const p = d.properties.find((x) => x.id === id)!
      let value = c.value
      // Option filters may name the option.
      if (typeof value === 'string' && p.options)
        value = p.options.find((o) => o.id === value || o.name.toLowerCase() === (value as string).toLowerCase())?.id ?? value
      if (typeof value === 'string' && ['person', 'created_by', 'last_edited_by'].includes(p.type))
        value = d.people.find((u) => u.id === value || u.name.toLowerCase() === (value as string).toLowerCase())?.id ?? value
      return { propertyId: id, operator: c.operator, value }
    }),
  })
  if (input.filter) config = { ...config, filter: fixFilter(input.filter) }
  if (input.sorts)
    config = {
      ...config,
      sorts: input.sorts.map((s) => {
        const key = (s as { property?: string }).property ?? s.propertyId
        const id = byName(String(key))
        if (!id) throw badRequest(`This database has no property called ${key}.`)
        return { propertyId: id, direction: s.direction === 'desc' ? 'desc' : 'asc' }
      }),
    }
  const ctxDisplay = { people: d.people }
  const all = applyView(d.rows, config, d.properties, ctxDisplay)
  const offset = Math.max(0, input.offset ?? 0)
  const limit = Math.min(Math.max(1, input.limit ?? 100), 500)
  const rows = all.slice(offset, offset + limit).map((row) => {
    const values: Record<string, string> = {}
    for (const p of d.properties) if (p.type !== 'title') values[p.name] = displayValue(row, p, ctxDisplay)
    return { id: row.id, title: row.title, icon: row.icon, properties: values, updatedAt: row.updatedAt }
  })
  return { database: d, total: all.length, rows }
}

function csvCell(s: string): string {
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export async function exportCsv(ctx: Ctx, user: User, databaseId: string, viewId?: string): Promise<string> {
  const d = await getDatabase(ctx, user, databaseId)
  const view = d.views.find((v) => v.id === viewId)
  const rows = applyView(d.rows, view?.config ?? {}, d.properties, { people: d.people })
  const lines = [d.properties.map((p) => csvCell(p.name)).join(',')]
  for (const row of rows) lines.push(d.properties.map((p) => csvCell(displayValue(row, p, { people: d.people }))).join(','))
  return lines.join('\r\n') + '\r\n'
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const src = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"'
        i++
      } else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === ',') {
      row.push(cell)
      cell = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      row.push(cell)
      cell = ''
      if (row.some((x) => x !== '')) rows.push(row)
      row = []
    } else cell += c
  }
  row.push(cell)
  if (row.some((x) => x !== '')) rows.push(row)
  return rows
}

// Notion writes dates in its CSV exports as "March 9, 2027", with " → " between the two ends of a range.
const WORD_DATE = /^[A-Z][a-z]+ \d{1,2}, \d{4}/
function csvDate(raw: string): DateValue | undefined {
  const one = (text: string): string | undefined => {
    const t = text.trim()
    if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10)
    const m = /^([A-Z][a-z]+) (\d{1,2}), (\d{4})/.exec(t)
    const month = m
      ? ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[1].slice(0, 3).toLowerCase())
      : -1
    if (!m || month < 0) return undefined
    return `${m[3]}-${String(month + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`
  }
  const [a, b] = raw.split('→')
  const start = one(a)
  if (!start) return undefined
  const end = b ? one(b) : undefined
  return end ? { start, end } : { start }
}

function guessType(values: string[]): PropertyType {
  const present = values.filter((v) => v.trim() !== '')
  if (!present.length) return 'text'
  if (present.every((v) => !Number.isNaN(Number(v.replace(/,/g, ''))))) return 'number'
  if (present.every((v) => /^\d{4}-\d{2}-\d{2}/.test(v) || WORD_DATE.test(v))) return 'date'
  if (present.every((v) => /^(yes|no|true|false)$/i.test(v))) return 'checkbox'
  if (present.every((v) => /^https?:\/\//.test(v))) return 'url'
  const distinct = new Set(present)
  if (present.length >= 4 && distinct.size <= Math.max(2, present.length / 3) && present.every((v) => v.length <= 40)) return 'select'
  // Short comma-separated lists that reuse a few values read as tags.
  const parts = present.flatMap((v) =>
    v
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
  )
  if (
    present.length >= 3 &&
    present.some((v) => v.includes(',')) &&
    parts.every((x) => x.length <= 30) &&
    new Set(parts).size <= Math.max(3, parts.length / 2)
  )
    return 'multi_select'
  return 'text'
}

// Makes a database from CSV text. The first column becomes the title; other column types are guessed.
export async function importCsv(
  ctx: Ctx,
  user: User,
  input: { parentId?: string | null; workspaceId?: string | null; title: string; csv: string; private?: boolean },
): Promise<string> {
  const table = parseCsv(input.csv)
  if (table.length < 1) throw badRequest('That file has no rows.')
  if (table.length > 5001) throw badRequest('That file has more than 5,000 rows. Split it first.')
  const [header, ...body] = table
  const databaseId = await createPage(ctx, user, {
    parentId: input.parentId,
    workspaceId: input.workspaceId,
    title: input.title,
    kind: 'database',
    private: input.private,
  })
  const columns: Array<{ index: number; property: Property }> = []
  for (let i = 1; i < header.length; i++) {
    const type = guessType(body.map((r) => r[i] ?? ''))
    const property = await addProperty(ctx, user, databaseId, { name: header[i] || `Column ${i + 1}`, type })
    columns.push({ index: i, property })
  }
  if (header[0]) await updateProperty(ctx, user, databaseId, 'title', { name: header[0] })
  for (const r of body) {
    const props: Record<string, unknown> = {}
    for (const c of columns) {
      const raw = (r[c.index] ?? '').trim()
      if (!raw) continue
      props[c.property.id] = c.property.type === 'checkbox' ? /^(yes|true)$/i.test(raw) : c.property.type === 'date' ? csvDate(raw) : raw
      if (props[c.property.id] === undefined) delete props[c.property.id]
    }
    await createRow(ctx, user, databaseId, { title: r[0] ?? '', props })
  }
  return databaseId
}
