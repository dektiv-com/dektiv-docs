// A database on screen: its views, the bar of filter, sort and layout controls, and the rows.
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import {
  applyView,
  isGroup,
  operatorKind,
  OPERATORS,
  visibleProperties,
  type FilterCondition,
  type FilterGroup,
  type Person,
  type Property,
  type Row,
  type View,
  type ViewConfig,
  type ViewType,
} from '../../../shared/database.ts'
import { del, get, patch, post } from '../api.ts'
import { PageView } from '../PageView.tsx'
import { navigate, pageTitle, useLive } from '../store.ts'
import { anchorOf, guard, Icon, MenuDivider, MenuItem, MenuLabel, Modal, Popover, PopoverButton, toast, type Anchor } from '../ui.tsx'
import { NewPropertyButton, PropertyMenu, TYPE_ICONS } from './PropertyMenu.tsx'
import { BoardView, CalendarView, GalleryView, ListView, TableView, TimelineView } from './views.tsx'

export interface DatabaseData {
  id: string
  title: string
  icon: string | null
  description: string
  properties: Property[]
  views: View[]
  rows: Row[]
  people: Person[]
  templates: Array<{ id: string; title: string; icon: string | null }>
}

export interface DatabaseApi {
  data: DatabaseData
  view: View
  readOnly: boolean
  share?: string
  // Rows after this view's filter, sort and search.
  rows: Row[]
  visible: Property[]
  setValue: (row: Row, property: Property, value: unknown) => void
  setTitle: (row: Row, title: string) => void
  addRow: (
    preset?: Record<string, unknown>,
    opts?: { open?: boolean; templateId?: string; afterId?: string },
  ) => Promise<string | undefined>
  deleteRow: (row: Row) => void
  openRow: (id: string) => void
  setConfig: (patch: Partial<ViewConfig>) => void
  reload: () => void
}

const Ctx = createContext<DatabaseApi | null>(null)
export const useDb = () => useContext(Ctx)!

export const VIEW_LABELS: Record<ViewType, string> = {
  table: 'Table',
  board: 'Board',
  list: 'List',
  gallery: 'Gallery',
  calendar: 'Calendar',
  timeline: 'Timeline',
}

// Values a new row needs so it shows up under the view's filter.
function presetFromFilter(filter: FilterGroup | undefined, properties: Property[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (!filter || filter.op !== 'and') return out
  for (const c of filter.conditions) {
    if (isGroup(c) || c.value == null || c.value === '') {
      if (!isGroup(c) && c.operator === 'checked') out[c.propertyId] = true
      continue
    }
    const p = properties.find((x) => x.id === c.propertyId)
    if (!p) continue
    if ((p.type === 'select' || p.type === 'status') && c.operator === 'is') out[p.id] = c.value
    if ((p.type === 'multi_select' || p.type === 'person') && c.operator === 'contains') out[p.id] = [c.value]
  }
  return out
}

export function DatabaseView({
  id,
  inline,
  readOnly,
  share,
  initialViewId,
}: {
  id: string
  inline?: boolean
  readOnly?: boolean
  share?: string
  initialViewId?: string | null
}) {
  const [data, setData] = useState<DatabaseData | null>(null)
  const [error, setError] = useState('')
  const [viewId, setViewId] = useState<string | null>(() => localStorage.getItem(`slate.view.${id}`) ?? initialViewId ?? null)
  const [peek, setPeek] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [tick, setTick] = useState(0)

  useLive(
    'database',
    id,
    () =>
      get<DatabaseData>(share ? `/public-database/${share}/${id}` : `/databases/${id}`).catch((e) => {
        setError(e.message)
        throw e
      }),
    (d) => (setData(d), setError('')),
    [id, share, tick],
  )
  const reload = useCallback(() => setTick((n) => n + 1), [])

  const view = data?.views.find((v) => v.id === viewId) ?? data?.views[0]
  const ctxDisplay = useMemo(() => ({ people: data?.people ?? [] }), [data?.people])
  const rows = useMemo(() => {
    if (!data || !view) return []
    let list = applyView(data.rows, view.config, data.properties, ctxDisplay)
    const q = query.trim().toLowerCase()
    if (q) list = list.filter((r) => r.title.toLowerCase().includes(q) || JSON.stringify(r.props).toLowerCase().includes(q))
    return list
  }, [data, view, query, ctxDisplay])

  if (error && !data) return <div className="muted pad">This database cannot be shown: {error}</div>
  if (!data || !view) return <div className="db-loading" />

  const locked = !!readOnly || !!share
  const patchRow = (rowId: string, fn: (r: Row) => Row) =>
    setData((d) => (d ? { ...d, rows: d.rows.map((r) => (r.id === rowId ? fn(r) : r)) } : d))

  const api: DatabaseApi = {
    data,
    view,
    readOnly: locked,
    share,
    rows,
    visible: visibleProperties(data.properties, view.config),
    reload,
    setValue: (row, p, value) => {
      // A select value given by name is a new option, which only the server can add.
      const isNewOption =
        ['select', 'status', 'multi_select'].includes(p.type) &&
        ([] as unknown[]).concat(value ?? []).some((v) => !p.options?.some((o) => o.id === v))
      if (!isNewOption)
        patchRow(row.id, (r) => {
          const props = { ...r.props }
          if (value == null) delete props[p.id]
          else props[p.id] = value
          return { ...r, props }
        })
      guard(patch(`/rows/${row.id}`, { props: { [p.id]: value } })).then((ok) => ok === undefined && reload())
    },
    setTitle: (row, title) => {
      patchRow(row.id, (r) => ({ ...r, title }))
      guard(patch(`/rows/${row.id}`, { title }))
    },
    addRow: async (preset = {}, opts = {}) => {
      const props = { ...presetFromFilter(view.config.filter, data.properties), ...preset }
      const r = await guard(post(`/databases/${id}/rows`, { title: '', props, templateId: opts.templateId, afterId: opts.afterId }))
      if (r && opts.open) setPeek(r.id)
      return r?.id
    },
    deleteRow: (row) => {
      setData((d) => (d ? { ...d, rows: d.rows.filter((r) => r.id !== row.id) } : d))
      guard(del(`/pages/${row.id}`)).then(() => toast('Row moved to the trash'))
    },
    openRow: (rowId) => (share ? navigate(`/s/${share}/${rowId}`) : setPeek(rowId)),
    setConfig: (p) => {
      const config = { ...view.config, ...p }
      setData((d) => (d ? { ...d, views: d.views.map((v) => (v.id === view.id ? { ...v, config } : v)) } : d))
      guard(patch(`/views/${view.id}`, { config }))
    },
  }

  const selectView = (v: string) => {
    setViewId(v)
    localStorage.setItem(`slate.view.${id}`, v)
  }
  const Body =
    { table: TableView, board: BoardView, list: ListView, gallery: GalleryView, calendar: CalendarView, timeline: TimelineView }[
      view.type
    ] ?? TableView
  const filterCount = view.config.filter?.conditions.length ?? 0
  const sortCount = view.config.sorts?.length ?? 0

  return (
    <Ctx.Provider value={api}>
      <div className={`database ${inline ? 'inline' : ''}`}>
        {inline && (
          <a
            className="db-inline-title"
            href={share ? `/s/${share}/${id}` : `/p/${id}`}
            onClick={(e) => {
              e.preventDefault()
              navigate(share ? `/s/${share}/${id}` : `/p/${id}`)
            }}
          >
            {data.icon ?? '🗂️'} {pageTitle(data)}
          </a>
        )}
        {!inline && !locked && <Description id={id} value={data.description} />}
        {!inline && locked && data.description && <p className="db-description static">{data.description}</p>}
        <div className="db-bar">
          <div className="db-tabs" role="tablist">
            {data.views.map((v) => (
              <ViewTab
                key={v.id}
                view={v}
                active={v.id === view.id}
                locked={locked}
                onSelect={() => selectView(v.id)}
                canDelete={data.views.length > 1}
              />
            ))}
            {!locked && (
              <PopoverButton label={<Icon name="plus" size={14} />} title="Add a view" className="btn ghost icon tiny" width={200}>
                {(close) => (
                  <>
                    <MenuLabel>New view</MenuLabel>
                    {(Object.keys(VIEW_LABELS) as ViewType[]).map((t) => (
                      <MenuItem
                        key={t}
                        icon={t}
                        onClick={async () => {
                          close()
                          const v = await guard(post(`/databases/${id}/views`, { type: t }))
                          if (v) selectView(v.id)
                        }}
                      >
                        {VIEW_LABELS[t]}
                      </MenuItem>
                    ))}
                  </>
                )}
              </PopoverButton>
            )}
          </div>
          <div className="db-tools">
            {!locked && (
              <>
                <PopoverButton
                  label={
                    <>
                      <Icon name="filter" size={14} /> Filter{filterCount ? ` (${filterCount})` : ''}
                    </>
                  }
                  className={`btn ghost small ${filterCount ? 'accent' : ''}`}
                  width={460}
                  align="end"
                >
                  {() => <FilterPanel />}
                </PopoverButton>
                <PopoverButton
                  label={
                    <>
                      <Icon name="sort" size={14} /> Sort{sortCount ? ` (${sortCount})` : ''}
                    </>
                  }
                  className={`btn ghost small ${sortCount ? 'accent' : ''}`}
                  width={340}
                  align="end"
                >
                  {() => <SortPanel />}
                </PopoverButton>
                <PopoverButton
                  label={
                    <>
                      <Icon name="settings" size={14} /> Options
                    </>
                  }
                  className="btn ghost small"
                  width={300}
                  align="end"
                >
                  {() => <OptionsPanel />}
                </PopoverButton>
              </>
            )}
            <input
              className="db-search"
              type="search"
              placeholder="Find in view"
              aria-label="Find in this view"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {!locked && (
              <span className="split-button">
                <button type="button" className="btn primary small" onClick={() => api.addRow({}, { open: true })}>
                  New
                </button>
                <PopoverButton
                  label={<Icon name="down" size={12} />}
                  title="New from a template"
                  className="btn primary small"
                  align="end"
                  width={260}
                >
                  {(close) => <TemplateMenu close={close} />}
                </PopoverButton>
              </span>
            )}
          </div>
        </div>
        <Body />
        {query && rows.length === 0 && <p className="muted pad">No row matches “{query}”.</p>}
      </div>
      {peek && (
        <Modal onClose={() => setPeek(null)} wide>
          <PageView id={peek} peek onClose={() => setPeek(null)} />
        </Modal>
      )}
    </Ctx.Provider>
  )
}

function Description({ id, value }: { id: string; value: string }) {
  const [text, setText] = useState(value)
  return (
    <input
      className="db-description"
      placeholder="Add a description"
      aria-label="Database description"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text !== value && guard(patch(`/databases/${id}`, { description: text }))}
    />
  )
}

function TemplateMenu({ close }: { close: () => void }) {
  const db = useDb()
  return (
    <>
      <MenuLabel>Templates for new rows</MenuLabel>
      {db.data.templates.length === 0 && (
        <p className="muted small pad">No templates yet. A template is a row page that new rows start as a copy of.</p>
      )}
      {db.data.templates.map((t) => (
        <div className="menu-row" key={t.id}>
          <MenuItem icon={t.icon ?? '📄'} onClick={() => (close(), db.addRow({}, { open: true, templateId: t.id }))}>
            {pageTitle(t)}
          </MenuItem>
          <button
            type="button"
            className="btn ghost icon tiny"
            title="Edit template"
            aria-label={`Edit template ${pageTitle(t)}`}
            onClick={() => (close(), db.openRow(t.id))}
          >
            <Icon name="settings" size={12} />
          </button>
        </div>
      ))}
      <MenuDivider />
      <MenuItem
        icon="plus"
        onClick={async () => {
          close()
          const r = await guard(post('/pages', { parentId: db.data.id, title: 'New template', isTemplate: true }))
          if (r) (db.reload(), db.openRow(r.id))
        }}
      >
        New template
      </MenuItem>
    </>
  )
}

function ViewTab({
  view,
  active,
  onSelect,
  locked,
  canDelete,
}: {
  view: View
  active: boolean
  onSelect: () => void
  locked: boolean
  canDelete: boolean
}) {
  const db = useDb()
  const [menu, setMenu] = useState<Anchor | null>(null)
  const [name, setName] = useState(view.name)
  return (
    <>
      <button
        type="button"
        role="tab"
        aria-selected={active}
        className={`db-tab ${active ? 'active' : ''}`}
        onClick={(e) => (active && !locked ? (setName(view.name), setMenu(anchorOf(e.currentTarget))) : onSelect())}
        title={active && !locked ? 'Click again for view settings' : undefined}
      >
        <Icon name={view.type} size={14} /> {view.name}
      </button>
      {menu && (
        <Popover anchor={menu} onClose={() => setMenu(null)} width={230}>
          <div className="pad-small">
            <input
              value={name}
              aria-label="View name"
              onChange={(e) => setName(e.target.value)}
              onBlur={() => name.trim() && name !== view.name && guard(patch(`/views/${view.id}`, { name }))}
              onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget.blur(), setMenu(null))}
            />
          </div>
          <MenuLabel>Layout</MenuLabel>
          {(Object.keys(VIEW_LABELS) as ViewType[]).map((t) => (
            <MenuItem
              key={t}
              icon={t}
              checked={view.type === t}
              onClick={() => {
                const config = { ...view.config }
                if (t === 'board' && !config.groupBy)
                  config.groupBy = (
                    db.data.properties.find((p) => p.type === 'status') ?? db.data.properties.find((p) => p.type === 'select')
                  )?.id
                if ((t === 'calendar' || t === 'timeline') && !config.dateProperty)
                  config.dateProperty = db.data.properties.find((p) => p.type === 'date')?.id
                guard(patch(`/views/${view.id}`, { type: t, config }))
                setMenu(null)
              }}
            >
              {VIEW_LABELS[t]}
            </MenuItem>
          ))}
          <MenuDivider />
          <MenuItem
            icon="duplicate"
            onClick={() => (
              setMenu(null),
              guard(post(`/databases/${db.data.id}/views`, { name: `${view.name} copy`, type: view.type, config: view.config }))
            )}
          >
            Duplicate view
          </MenuItem>
          <MenuItem
            icon="download"
            onClick={() => (setMenu(null), location.assign(`/api/pages/${db.data.id}/export?format=csv&view=${view.id}`))}
          >
            Export this view as CSV
          </MenuItem>
          {canDelete && (
            <MenuItem icon="trash" danger onClick={() => (setMenu(null), guard(del(`/views/${view.id}`)))}>
              Delete view
            </MenuItem>
          )}
        </Popover>
      )}
    </>
  )
}

function PropertySelect({
  value,
  onChange,
  properties,
  placeholder,
}: {
  value: string | undefined
  onChange: (id: string) => void
  properties: Property[]
  placeholder?: string
}) {
  return (
    <select value={value ?? ''} onChange={(e) => onChange(e.target.value)} aria-label="Property">
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {properties.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  )
}

function FilterPanel() {
  const db = useDb()
  const filter: FilterGroup = db.view.config.filter ?? { op: 'and', conditions: [] }
  const save = (f: FilterGroup) => db.setConfig({ filter: f.conditions.length ? f : undefined })
  const flat = filter.conditions.filter((c): c is FilterCondition => !isGroup(c))
  const nested = filter.conditions.filter(isGroup)
  const update = (i: number, patchC: Partial<FilterCondition>) =>
    save({ ...filter, conditions: [...flat.map((c, j) => (j === i ? { ...c, ...patchC } : c)), ...nested] })
  return (
    <div className="panel">
      <div className="panel-head">
        <span>Show rows that match</span>
        <select value={filter.op} onChange={(e) => save({ ...filter, op: e.target.value as 'and' | 'or' })} aria-label="Match all or any">
          <option value="and">all of these</option>
          <option value="or">any of these</option>
        </select>
      </div>
      {flat.map((c, i) => {
        const p = db.data.properties.find((x) => x.id === c.propertyId)
        if (!p) return null
        const kind = operatorKind(p)
        const ops = OPERATORS[kind]
        const op = ops.find((o) => o.id === c.operator) ?? ops[0]
        return (
          <div className="filter-row" key={i}>
            <PropertySelect
              value={c.propertyId}
              properties={db.data.properties}
              onChange={(id) => {
                const np = db.data.properties.find((x) => x.id === id)!
                update(i, { propertyId: id, operator: OPERATORS[operatorKind(np)][0].id, value: undefined })
              }}
            />
            <select value={op.id} onChange={(e) => update(i, { operator: e.target.value })} aria-label="Condition">
              {ops.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
            {!op.noValue && (
              <FilterValue property={p} kind={kind} value={c.value} people={db.data.people} onChange={(value) => update(i, { value })} />
            )}
            <button
              type="button"
              className="btn ghost icon tiny"
              aria-label="Remove this filter"
              onClick={() => save({ ...filter, conditions: [...flat.filter((_, j) => j !== i), ...nested] })}
            >
              <Icon name="close" size={12} />
            </button>
          </div>
        )
      })}
      {nested.length > 0 && (
        <p className="muted small">
          This view also has {nested.length} grouped {nested.length === 1 ? 'filter' : 'filters'} set through an AI app. They stay in place.
        </p>
      )}
      <div className="inline-buttons">
        <button
          type="button"
          className="btn small"
          onClick={() => {
            const p = db.data.properties[0]
            save({ ...filter, conditions: [...flat, { propertyId: p.id, operator: OPERATORS[operatorKind(p)][0].id }, ...nested] })
          }}
        >
          <Icon name="plus" size={12} /> Add a filter
        </button>
        {filter.conditions.length > 0 && (
          <button type="button" className="btn ghost small" onClick={() => db.setConfig({ filter: undefined })}>
            Clear all
          </button>
        )}
      </div>
    </div>
  )
}

function FilterValue({
  property: p,
  kind,
  value,
  onChange,
  people,
}: {
  property: Property
  kind: string
  value: unknown
  onChange: (v: unknown) => void
  people: Person[]
}) {
  if (kind === 'option' || (kind === 'list' && p.options))
    return (
      <select value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value || undefined)} aria-label="Value">
        <option value="">Choose…</option>
        {p.options?.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    )
  if (kind === 'list' && ['person', 'created_by', 'last_edited_by'].includes(p.type))
    return (
      <select value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value || undefined)} aria-label="Value">
        <option value="">Choose…</option>
        {people.map((u) => (
          <option key={u.id} value={u.id}>
            {u.name}
          </option>
        ))}
      </select>
    )
  if (kind === 'date')
    return (
      <span className="date-filter">
        <select
          value={value === 'today' ? 'today' : 'date'}
          onChange={(e) => onChange(e.target.value === 'today' ? 'today' : '')}
          aria-label="Today or a date"
        >
          <option value="today">today</option>
          <option value="date">a date</option>
        </select>
        {value !== 'today' && (
          <input type="date" value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value)} aria-label="Date" />
        )}
      </span>
    )
  return (
    <input
      type={kind === 'number' ? 'number' : 'text'}
      placeholder="Value"
      aria-label="Value"
      value={(value as string) ?? ''}
      onChange={(e) => onChange(e.target.value)}
    />
  )
}

function SortPanel() {
  const db = useDb()
  const sorts = db.view.config.sorts ?? []
  const save = (s: typeof sorts) => db.setConfig({ sorts: s.length ? s : undefined })
  const unused = db.data.properties.filter((p) => !sorts.some((s) => s.propertyId === p.id))
  return (
    <div className="panel">
      {sorts.length === 0 && (
        <p className="muted small">Rows are in the order you arranged them. Add a sort to order them by a property.</p>
      )}
      {sorts.map((s, i) => (
        <div className="filter-row" key={s.propertyId}>
          <PropertySelect
            value={s.propertyId}
            properties={db.data.properties}
            onChange={(id) => save(sorts.map((x, j) => (j === i ? { ...x, propertyId: id } : x)))}
          />
          <select
            value={s.direction}
            onChange={(e) => save(sorts.map((x, j) => (j === i ? { ...x, direction: e.target.value as 'asc' | 'desc' } : x)))}
            aria-label="Direction"
          >
            <option value="asc">Ascending</option>
            <option value="desc">Descending</option>
          </select>
          <button
            type="button"
            className="btn ghost icon tiny"
            aria-label="Remove this sort"
            onClick={() => save(sorts.filter((_, j) => j !== i))}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      ))}
      {unused.length > 0 && (
        <button type="button" className="btn small" onClick={() => save([...sorts, { propertyId: unused[0].id, direction: 'asc' }])}>
          <Icon name="plus" size={12} /> Add a sort
        </button>
      )}
    </div>
  )
}

const GROUPABLE = new Set(['select', 'status', 'multi_select', 'person', 'checkbox'])

function OptionsPanel() {
  const db = useDb()
  const { view, data } = db
  const [menu, setMenu] = useState<{ anchor: Anchor; property: Property } | null>(null)
  const shown = new Set(db.visible.map((p) => p.id))
  const order = [...db.visible, ...data.properties.filter((p) => !shown.has(p.id))]
  const setVisible = (ids: string[]) => db.setConfig({ visible: ids })
  const move = (id: string, by: number) => {
    const ids = db.visible.map((p) => p.id)
    const i = ids.indexOf(id)
    const j = i + by
    if (i < 0 || j < 0 || j >= ids.length) return
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    setVisible(ids)
  }
  const row = (label: string, control: ReactNode) => (
    <label className="option-row">
      <span>{label}</span>
      {control}
    </label>
  )
  return (
    <div className="panel">
      {(view.type === 'board' || view.type === 'table' || view.type === 'list') &&
        row(
          'Group by',
          <PropertySelect
            value={view.config.groupBy}
            placeholder={view.type === 'board' ? 'Choose…' : 'None'}
            properties={data.properties.filter((p) => GROUPABLE.has(p.type))}
            onChange={(id) => db.setConfig({ groupBy: id || undefined })}
          />,
        )}
      {view.config.groupBy &&
        row(
          'Hide empty groups',
          <input
            type="checkbox"
            checked={!!view.config.hideEmptyGroups}
            onChange={(e) => db.setConfig({ hideEmptyGroups: e.target.checked })}
          />,
        )}
      {(view.type === 'calendar' || view.type === 'timeline') &&
        row(
          'Place rows by',
          <PropertySelect
            value={view.config.dateProperty}
            placeholder="Choose…"
            properties={data.properties.filter((p) => p.type === 'date' || p.type === 'created_time' || p.type === 'last_edited_time')}
            onChange={(id) => db.setConfig({ dateProperty: id || undefined })}
          />,
        )}
      {view.type === 'table' &&
        row(
          'Wrap long text',
          <input type="checkbox" checked={!!view.config.wrap} onChange={(e) => db.setConfig({ wrap: e.target.checked })} />,
        )}
      {view.type === 'gallery' &&
        row(
          'Card picture',
          <select
            value={view.config.cardPreview ?? 'cover'}
            onChange={(e) => db.setConfig({ cardPreview: e.target.value as 'cover' | 'none' })}
          >
            <option value="cover">Page cover</option>
            <option value="none">None</option>
          </select>,
        )}
      <MenuLabel>Properties shown in this view</MenuLabel>
      <div className="prop-list">
        {order.map((p) => {
          const on = shown.has(p.id)
          return (
            <div className="prop-row" key={p.id}>
              <button
                type="button"
                className="prop-name"
                onClick={(e) => setMenu({ anchor: anchorOf(e.currentTarget), property: p })}
                title="Edit property"
              >
                <span className="menu-icon">{TYPE_ICONS[p.type]}</span> {p.name}
              </button>
              {on && p.type !== 'title' && (
                <>
                  <button type="button" className="btn ghost icon tiny" aria-label={`Move ${p.name} up`} onClick={() => move(p.id, -1)}>
                    ↑
                  </button>
                  <button type="button" className="btn ghost icon tiny" aria-label={`Move ${p.name} down`} onClick={() => move(p.id, 1)}>
                    ↓
                  </button>
                </>
              )}
              {p.type !== 'title' && (
                <button
                  type="button"
                  className={`btn ghost icon tiny ${on ? '' : 'dim'}`}
                  aria-label={on ? `Hide ${p.name}` : `Show ${p.name}`}
                  aria-pressed={on}
                  onClick={() =>
                    setVisible(on ? db.visible.filter((x) => x.id !== p.id).map((x) => x.id) : [...db.visible.map((x) => x.id), p.id])
                  }
                >
                  <Icon name="eye" size={14} />
                </button>
              )}
            </div>
          )
        })}
      </div>
      <NewPropertyButton />
      {menu && <PropertyMenu property={menu.property} anchor={menu.anchor} onClose={() => setMenu(null)} />}
    </div>
  )
}
