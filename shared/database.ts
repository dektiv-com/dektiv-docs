// Database types and the filter, sort and group rules.
// The browser and the server both use this file, so a view shows the same rows
// in the app and through the MCP tools.

export const PROPERTY_TYPES = [
  'title',
  'text',
  'number',
  'select',
  'multi_select',
  'status',
  'date',
  'person',
  'checkbox',
  'url',
  'email',
  'phone',
  'files',
  'relation',
  'rollup',
  'formula',
  'created_time',
  'created_by',
  'last_edited_time',
  'last_edited_by',
] as const
export type PropertyType = (typeof PROPERTY_TYPES)[number]

export const OPTION_COLORS = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'] as const

export interface SelectOption {
  id: string
  name: string
  color: string
  // Status options belong to one of three groups.
  group?: 'todo' | 'in_progress' | 'done'
}

export interface Property {
  id: string
  name: string
  type: PropertyType
  options?: SelectOption[]
  numberFormat?: 'number' | 'comma' | 'percent' | 'pound' | 'dollar' | 'euro'
  relation?: { databaseId: string }
  rollup?: { relationId: string; targetId: string; fn: RollupFn }
  formula?: string
}

export type RollupFn = 'show' | 'count' | 'count_values' | 'sum' | 'average' | 'min' | 'max' | 'percent_checked'

export const VIEW_TYPES = ['table', 'board', 'list', 'gallery', 'calendar', 'timeline'] as const
export type ViewType = (typeof VIEW_TYPES)[number]

export interface FilterCondition {
  propertyId: string
  operator: string
  value?: unknown
}
export interface FilterGroup {
  op: 'and' | 'or'
  conditions: Array<FilterCondition | FilterGroup>
}
export interface Sort {
  propertyId: string
  direction: 'asc' | 'desc'
}
export interface ViewConfig {
  filter?: FilterGroup
  sorts?: Sort[]
  // Property ids in display order. Missing means every property.
  visible?: string[]
  widths?: Record<string, number>
  groupBy?: string
  // Calendar and timeline: which date property places a row.
  dateProperty?: string
  hideEmptyGroups?: boolean
  wrap?: boolean
  // Gallery: what the card preview shows.
  cardPreview?: 'none' | 'cover' | 'content'
}
export interface View {
  id: string
  name: string
  type: ViewType
  config: ViewConfig
  position: number
}

export interface DateValue {
  start: string
  end?: string | null
}

export interface Row {
  id: string
  title: string
  icon: string | null
  cover?: string | null
  props: Record<string, unknown>
  // Values the server works out: formulas, rollups, and the titles behind relations.
  computed?: Record<string, unknown>
  position: number
  createdAt: string
  createdBy: string | null
  updatedAt: string
  updatedBy: string | null
}

export interface Person {
  id: string
  name: string
}

export function isGroup(c: FilterCondition | FilterGroup): c is FilterGroup {
  return (c as FilterGroup).conditions !== undefined
}

export function titleProperty(props: Property[]): Property {
  return props.find((p) => p.type === 'title')!
}

// The stored or computed value of a property on a row.
export function rawValue(row: Row, p: Property): unknown {
  switch (p.type) {
    case 'title':
      return row.title
    case 'created_time':
      return row.createdAt
    case 'last_edited_time':
      return row.updatedAt
    case 'created_by':
      return row.createdBy ? [row.createdBy] : []
    case 'last_edited_by':
      return row.updatedBy ? [row.updatedBy] : []
    case 'formula':
    case 'rollup':
      return row.computed?.[p.id] ?? null
    default:
      return row.props[p.id] ?? null
  }
}

export interface DisplayContext {
  people: Person[]
  // Titles of related rows, by row id.
  titles?: Record<string, string>
}

// A property value as plain text, for lists, export and the MCP tools.
export function displayValue(row: Row, p: Property, ctx: DisplayContext): string {
  const v = rawValue(row, p)
  if (v == null || v === '') return ''
  switch (p.type) {
    case 'select':
    case 'status':
      return p.options?.find((o) => o.id === v)?.name ?? ''
    case 'multi_select':
      return (v as string[])
        .map((id) => p.options?.find((o) => o.id === id)?.name)
        .filter(Boolean)
        .join(', ')
    case 'person':
    case 'created_by':
    case 'last_edited_by':
      return (v as string[]).map((id) => ctx.people.find((u) => u.id === id)?.name ?? 'Unknown').join(', ')
    case 'date': {
      const d = v as DateValue
      return d.end ? `${d.start} → ${d.end}` : d.start
    }
    case 'created_time':
    case 'last_edited_time':
      return String(v).slice(0, 16).replace('T', ' ')
    case 'checkbox':
      return v ? 'Yes' : 'No'
    case 'number':
      return formatNumber(v as number, p.numberFormat)
    case 'relation': {
      const titles = (row.computed?.[`${p.id}:titles`] as Record<string, string> | undefined) ?? ctx.titles ?? {}
      return (v as string[]).map((id) => titles[id] || 'Untitled').join(', ')
    }
    case 'files':
      return (v as Array<{ name: string }>).map((f) => f.name).join(', ')
    case 'rollup':
    case 'formula':
      if (Array.isArray(v)) return v.map((x) => String(x)).join(', ')
      if (typeof v === 'number') return formatNumber(v, p.numberFormat)
      if (typeof v === 'boolean') return v ? 'Yes' : 'No'
      return String(v)
    default:
      return String(v)
  }
}

export function formatNumber(n: number, format?: Property['numberFormat']): string {
  if (typeof n !== 'number' || Number.isNaN(n)) return ''
  const fixed = (x: number) => (Number.isInteger(x) ? String(x) : String(Math.round(x * 100) / 100))
  switch (format) {
    case 'comma':
      return n.toLocaleString('en-GB', { maximumFractionDigits: 2 })
    case 'percent':
      return `${fixed(n * 100)}%`
    case 'pound':
      return `£${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    case 'dollar':
      return `$${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    case 'euro':
      return `€${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    default:
      return fixed(n)
  }
}

export const OPERATORS: Record<string, Array<{ id: string; label: string; noValue?: boolean }>> = {
  text: [
    { id: 'contains', label: 'contains' },
    { id: 'not_contains', label: 'does not contain' },
    { id: 'is', label: 'is' },
    { id: 'is_not', label: 'is not' },
    { id: 'starts_with', label: 'starts with' },
    { id: 'ends_with', label: 'ends with' },
    { id: 'is_empty', label: 'is empty', noValue: true },
    { id: 'is_not_empty', label: 'is not empty', noValue: true },
  ],
  number: [
    { id: 'eq', label: '=' },
    { id: 'neq', label: '≠' },
    { id: 'gt', label: '>' },
    { id: 'lt', label: '<' },
    { id: 'gte', label: '≥' },
    { id: 'lte', label: '≤' },
    { id: 'is_empty', label: 'is empty', noValue: true },
    { id: 'is_not_empty', label: 'is not empty', noValue: true },
  ],
  option: [
    { id: 'is', label: 'is' },
    { id: 'is_not', label: 'is not' },
    { id: 'is_empty', label: 'is empty', noValue: true },
    { id: 'is_not_empty', label: 'is not empty', noValue: true },
  ],
  list: [
    { id: 'contains', label: 'contains' },
    { id: 'not_contains', label: 'does not contain' },
    { id: 'is_empty', label: 'is empty', noValue: true },
    { id: 'is_not_empty', label: 'is not empty', noValue: true },
  ],
  date: [
    { id: 'is', label: 'is' },
    { id: 'before', label: 'is before' },
    { id: 'after', label: 'is after' },
    { id: 'on_or_before', label: 'is on or before' },
    { id: 'on_or_after', label: 'is on or after' },
    { id: 'past_week', label: 'is in the past week', noValue: true },
    { id: 'past_month', label: 'is in the past month', noValue: true },
    { id: 'next_week', label: 'is in the next week', noValue: true },
    { id: 'next_month', label: 'is in the next month', noValue: true },
    { id: 'is_empty', label: 'is empty', noValue: true },
    { id: 'is_not_empty', label: 'is not empty', noValue: true },
  ],
  checkbox: [
    { id: 'checked', label: 'is checked', noValue: true },
    { id: 'unchecked', label: 'is not checked', noValue: true },
  ],
}

export function operatorKind(p: Property): keyof typeof OPERATORS {
  switch (p.type) {
    case 'number':
      return 'number'
    case 'select':
    case 'status':
      return 'option'
    case 'multi_select':
    case 'person':
    case 'relation':
    case 'created_by':
    case 'last_edited_by':
    case 'files':
      return 'list'
    case 'date':
    case 'created_time':
    case 'last_edited_time':
      return 'date'
    case 'checkbox':
      return 'checkbox'
    default:
      return 'text'
  }
}

const isEmpty = (v: unknown) => v == null || v === '' || (Array.isArray(v) && v.length === 0)

function dateStart(v: unknown): string | null {
  if (!v) return null
  if (typeof v === 'string') return v.slice(0, 10)
  return ((v as DateValue).start || '').slice(0, 10) || null
}

export function today(now = new Date()): string {
  return now.toISOString().slice(0, 10)
}
function shiftDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export function matchesCondition(row: Row, c: FilterCondition, props: Property[], ctx: DisplayContext, now = new Date()): boolean {
  const p = props.find((x) => x.id === c.propertyId)
  if (!p) return true
  const v = rawValue(row, p)
  const kind = operatorKind(p)
  if (c.operator === 'is_empty') return isEmpty(v)
  if (c.operator === 'is_not_empty') return !isEmpty(v)
  switch (kind) {
    case 'checkbox':
      return c.operator === 'checked' ? v === true : v !== true
    case 'number': {
      const target = Number(c.value)
      if (c.value == null || c.value === '' || Number.isNaN(target)) return true
      if (typeof v !== 'number') return false
      return { eq: v === target, neq: v !== target, gt: v > target, lt: v < target, gte: v >= target, lte: v <= target }[
        c.operator
      ] as boolean
    }
    case 'option':
      if (isEmpty(c.value)) return true
      return c.operator === 'is' ? v === c.value : v !== c.value
    case 'list': {
      if (isEmpty(c.value)) return true
      const ids = ((v as unknown[]) ?? []).map((x) => (typeof x === 'object' && x ? (x as { name: string }).name : x))
      const has = ids.includes(c.value as string)
      return c.operator === 'contains' ? has : !has
    }
    case 'date': {
      const d = dateStart(v)
      const t = today(now)
      const range = (from: string, to: string) => !!d && d >= from && d <= to
      if (c.operator === 'past_week') return range(shiftDays(t, -7), t)
      if (c.operator === 'past_month') return range(shiftDays(t, -30), t)
      if (c.operator === 'next_week') return range(t, shiftDays(t, 7))
      if (c.operator === 'next_month') return range(t, shiftDays(t, 30))
      let target = String(c.value ?? '')
      if (target === 'today') target = t
      if (!target) return true
      if (!d) return false
      return {
        is: d === target,
        before: d < target,
        after: d > target,
        on_or_before: d <= target,
        on_or_after: d >= target,
      }[c.operator] as boolean
    }
    default: {
      const text = displayValue(row, p, ctx).toLowerCase()
      const target = String(c.value ?? '').toLowerCase()
      if (!target) return true
      return {
        contains: text.includes(target),
        not_contains: !text.includes(target),
        is: text === target,
        is_not: text !== target,
        starts_with: text.startsWith(target),
        ends_with: text.endsWith(target),
      }[c.operator] as boolean
    }
  }
}

export function matchesFilter(row: Row, f: FilterGroup | undefined, props: Property[], ctx: DisplayContext, now = new Date()): boolean {
  if (!f || f.conditions.length === 0) return true
  const test = (c: FilterCondition | FilterGroup) =>
    isGroup(c) ? matchesFilter(row, c, props, ctx, now) : matchesCondition(row, c, props, ctx, now)
  return f.op === 'or' ? f.conditions.some(test) : f.conditions.every(test)
}

function sortKey(row: Row, p: Property, ctx: DisplayContext): string | number | null {
  const v = rawValue(row, p)
  if (isEmpty(v)) return null
  switch (p.type) {
    case 'number':
      return v as number
    case 'checkbox':
      return v ? 1 : 0
    case 'select':
    case 'status': {
      // Options sort in the order they are listed, as the board shows them.
      const i = p.options?.findIndex((o) => o.id === v) ?? -1
      return i < 0 ? null : i
    }
    case 'date':
      return (v as DateValue).start
    case 'formula':
    case 'rollup':
      if (typeof v === 'number') return v
      return displayValue(row, p, ctx).toLowerCase()
    default:
      return displayValue(row, p, ctx).toLowerCase()
  }
}

export function sortRows(rows: Row[], sorts: Sort[] | undefined, props: Property[], ctx: DisplayContext): Row[] {
  const active = (sorts ?? [])
    .map((s) => ({ s, p: props.find((x) => x.id === s.propertyId) }))
    .filter((x): x is { s: Sort; p: Property } => !!x.p)
  const out = [...rows]
  out.sort((a, b) => {
    for (const { s, p } of active) {
      const ka = sortKey(a, p, ctx)
      const kb = sortKey(b, p, ctx)
      if (ka === kb) continue
      // Empty values go last in both directions.
      if (ka === null) return 1
      if (kb === null) return -1
      const cmp = typeof ka === 'number' && typeof kb === 'number' ? ka - kb : String(ka).localeCompare(String(kb))
      if (cmp !== 0) return s.direction === 'desc' ? -cmp : cmp
    }
    return a.position - b.position
  })
  return out
}

export function applyView(rows: Row[], config: ViewConfig, props: Property[], ctx: DisplayContext, now = new Date()): Row[] {
  return sortRows(
    rows.filter((r) => matchesFilter(r, config.filter, props, ctx, now)),
    config.sorts,
    props,
    ctx,
  )
}

export interface Group {
  key: string
  label: string
  color?: string
  rows: Row[]
}

export function groupRows(rows: Row[], p: Property | undefined, ctx: DisplayContext): Group[] {
  if (!p) return [{ key: '', label: '', rows }]
  const groups: Group[] = []
  const byKey = new Map<string, Group>()
  const add = (key: string, label: string, color?: string) => {
    const g = { key, label, color, rows: [] as Row[] }
    groups.push(g)
    byKey.set(key, g)
    return g
  }
  if (p.type === 'select' || p.type === 'status' || p.type === 'multi_select') {
    if (p.type !== 'status') add('', `No ${p.name}`)
    for (const o of p.options ?? []) add(o.id, o.name, o.color)
  } else if (p.type === 'person') {
    add('', `No ${p.name}`)
    for (const u of ctx.people) add(u.id, u.name)
  } else if (p.type === 'checkbox') {
    add('false', 'Not checked')
    add('true', 'Checked')
  }
  for (const row of rows) {
    const v = rawValue(row, p)
    let keys: string[]
    if (p.type === 'checkbox') keys = [v ? 'true' : 'false']
    else if (Array.isArray(v)) keys = v.length ? (v as string[]) : ['']
    else if (p.type === 'select' || p.type === 'status') keys = [(v as string) ?? '']
    else keys = [displayValue(row, p, ctx)]
    for (const key of keys) {
      let g = byKey.get(key)
      if (!g) {
        // A status row with no value sits in the first option, as Notion shows it.
        if (p.type === 'status' && key === '' && groups.length) g = groups[0]
        else g = add(key, key || `No ${p.name}`)
      }
      g.rows.push(row)
    }
  }
  return groups
}

export function defaultProperties(newId: () => string): Property[] {
  return [{ id: 'title', name: 'Name', type: 'title' }]
}

export function defaultStatusOptions(newId: () => string): SelectOption[] {
  return [
    { id: newId(), name: 'Not started', color: 'gray', group: 'todo' },
    { id: newId(), name: 'In progress', color: 'blue', group: 'in_progress' },
    { id: newId(), name: 'Done', color: 'green', group: 'done' },
  ]
}

export function visibleProperties(props: Property[], config: ViewConfig): Property[] {
  if (!config.visible) return props
  const out: Property[] = []
  for (const id of config.visible) {
    const p = props.find((x) => x.id === id)
    if (p) out.push(p)
  }
  // The title always shows.
  if (!out.some((p) => p.type === 'title')) out.unshift(titleProperty(props))
  return out
}
