// The six layouts of a database view.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { groupRows, rawValue, titleProperty, type DateValue, type Group, type Property, type Row } from '../../../shared/database.ts'
import { patch, post } from '../api.ts'
import { anchorOf, guard, Icon, MenuItem, Popover, type Anchor } from '../ui.tsx'
import { CellDisplay, Chip, EditableCell } from './cells.tsx'
import { useDb } from './Database.tsx'
import { NewPropertyButton, PropertyMenu, TYPE_ICONS } from './PropertyMenu.tsx'

const DRAG = 'application/x-slate-row'

function useGroups(): Group[] {
  const db = useDb()
  const p = db.data.properties.find((x) => x.id === db.view.config.groupBy)
  const groups = groupRows(db.rows, p, { people: db.data.people })
  return db.view.config.hideEmptyGroups ? groups.filter((g) => g.rows.length) : groups
}

// The value that puts a row into a group, for new rows and for cards dropped on a column.
function groupValue(p: Property | undefined, key: string): unknown {
  if (!p) return undefined
  if (p.type === 'checkbox') return key === 'true'
  if (p.type === 'multi_select' || p.type === 'person') return key ? [key] : null
  return key || null
}

function RowMenu({ row, anchor, onClose }: { row: Row; anchor: Anchor; onClose: () => void }) {
  const db = useDb()
  return (
    <Popover anchor={anchor} onClose={onClose} width={200}>
      <MenuItem icon="expand" onClick={() => (onClose(), db.openRow(row.id))}>
        Open
      </MenuItem>
      <MenuItem icon="duplicate" onClick={() => (onClose(), guard(post(`/pages/${row.id}/duplicate`)))}>
        Duplicate
      </MenuItem>
      <MenuItem icon="trash" danger onClick={() => (onClose(), db.deleteRow(row))}>
        Delete
      </MenuItem>
    </Popover>
  )
}

// A row just added from the table starts with its title being edited, whether the row
// reaches the table before or after the request that made it answers.
let pendingEdit: string | null = null
const EDIT_EVENT = 'dd-edit-row'
function editNewRow(id: string | undefined) {
  if (!id) return
  pendingEdit = id
  window.dispatchEvent(new CustomEvent(EDIT_EVENT, { detail: id }))
}

function TitleCell({ row }: { row: Row }) {
  const db = useDb()
  const [editing, setEditing] = useState(() => pendingEdit === row.id)
  const [text, setText] = useState(row.title)
  useEffect(() => {
    if (pendingEdit === row.id) pendingEdit = null
    const on = (e: Event) => {
      if ((e as CustomEvent).detail !== row.id) return
      pendingEdit = null
      setText(row.title)
      setEditing(true)
    }
    window.addEventListener(EDIT_EVENT, on)
    return () => window.removeEventListener(EDIT_EVENT, on)
  }, [row.id, row.title])
  if (editing)
    return (
      <input
        className="cell-input"
        autoFocus
        value={text}
        aria-label="Row title"
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          setEditing(false)
          if (text !== row.title) db.setTitle(row, text)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') (setText(row.title), setEditing(false))
        }}
      />
    )
  return (
    <div className="cell title-cell">
      <span
        className={`title-text ${db.readOnly ? '' : 'editable'}`}
        onClick={() => (db.readOnly ? db.openRow(row.id) : (setText(row.title), setEditing(true)))}
        tabIndex={0}
        role="button"
        onKeyDown={(e) => e.key === 'Enter' && (db.readOnly ? db.openRow(row.id) : (setText(row.title), setEditing(true)))}
      >
        {row.icon && <span>{row.icon} </span>}
        {row.title || <span className="muted">Untitled</span>}
      </span>
      <button type="button" className="open-btn" onClick={() => db.openRow(row.id)}>
        Open
      </button>
    </div>
  )
}

export function TableView() {
  const db = useDb()
  const groups = useGroups()
  const [menu, setMenu] = useState<{ anchor: Anchor; property: Property } | null>(null)
  const [rowMenu, setRowMenu] = useState<{ anchor: Anchor; row: Row } | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const widths = db.view.config.widths ?? {}
  const widthOf = (p: Property) => widths[p.id] ?? (p.type === 'title' ? 280 : p.type === 'checkbox' ? 90 : 170)
  const canReorder = !db.readOnly && !(db.view.config.sorts?.length ?? 0)
  const grouped = !!db.view.config.groupBy
  const groupProp = db.data.properties.find((p) => p.id === db.view.config.groupBy)
  const ctx = { people: db.data.people, share: db.share }

  const startResize = (e: React.MouseEvent, p: Property) => {
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const start = widthOf(p)
    const th = (e.currentTarget as HTMLElement).parentElement!
    let w = start
    const move = (ev: MouseEvent) => {
      w = Math.max(70, start + ev.clientX - startX)
      th.style.width = th.style.minWidth = `${w}px`
    }
    const up = () => {
      document.removeEventListener('mousemove', move)
      document.removeEventListener('mouseup', up)
      db.setConfig({ widths: { ...widths, [p.id]: Math.round(w) } })
    }
    document.addEventListener('mousemove', move)
    document.addEventListener('mouseup', up)
  }

  const numberColumns = db.visible.filter((p) => p.type === 'number')
  const body = (rows: Row[]) =>
    rows.map((row) => (
      <tr
        key={row.id}
        className={over === row.id ? 'drop-before' : ''}
        onDragOver={(e) => canReorder && e.dataTransfer.types.includes(DRAG) && (e.preventDefault(), setOver(row.id))}
        onDragLeave={() => setOver(null)}
        onDrop={(e) => {
          setOver(null)
          const id = e.dataTransfer.getData(DRAG)
          if (!id || id === row.id) return
          e.preventDefault()
          guard(post(`/pages/${id}/move`, { beforeId: row.id }))
        }}
      >
        <td className="row-tools">
          {!db.readOnly && (
            <button
              type="button"
              draggable={canReorder}
              onDragStart={(e) => e.dataTransfer.setData(DRAG, row.id)}
              onClick={(e) => setRowMenu({ anchor: anchorOf(e.currentTarget), row })}
              aria-label="Row actions"
              title={canReorder ? 'Drag to reorder, click for actions' : 'Row actions'}
            >
              <Icon name="grip" size={14} />
            </button>
          )}
        </td>
        {db.visible.map((p) => (
          <td
            key={p.id}
            style={{ width: widthOf(p), minWidth: widthOf(p), maxWidth: widthOf(p) }}
            className={db.view.config.wrap ? 'wrap' : ''}
          >
            {p.type === 'title' ? (
              <TitleCell row={row} />
            ) : (
              <EditableCell row={row} property={p} ctx={ctx} readOnly={db.readOnly} onChange={(v) => db.setValue(row, p, v)} />
            )}
          </td>
        ))}
        <td />
      </tr>
    ))

  return (
    <div className="table-wrap">
      <table className="db-table">
        <thead>
          <tr>
            <th className="row-tools" />
            {db.visible.map((p) => (
              <th key={p.id} style={{ width: widthOf(p), minWidth: widthOf(p) }}>
                <button
                  type="button"
                  className="th-button"
                  disabled={db.readOnly}
                  onClick={(e) => setMenu({ anchor: anchorOf(e.currentTarget), property: p })}
                >
                  <span className="menu-icon">{TYPE_ICONS[p.type]}</span> {p.name}
                </button>
                {!db.readOnly && <span className="col-resize" onMouseDown={(e) => startResize(e, p)} />}
              </th>
            ))}
            <th className="add-col">{!db.readOnly && <NewPropertyButton compact />}</th>
          </tr>
        </thead>
        {groups.map((g) => (
          <tbody key={g.key}>
            {grouped && (
              <tr className="group-row">
                <td colSpan={db.visible.length + 2}>
                  {g.color ? <Chip color={g.color}>{g.label}</Chip> : <strong>{g.label}</strong>}{' '}
                  <span className="muted small">{g.rows.length}</span>
                </td>
              </tr>
            )}
            {body(g.rows)}
            {!db.readOnly && (
              <tr className="new-row">
                <td />
                <td colSpan={db.visible.length + 1}>
                  <button
                    type="button"
                    onClick={() => db.addRow(grouped && groupProp ? { [groupProp.id]: groupValue(groupProp, g.key) } : {}).then(editNewRow)}
                  >
                    <Icon name="plus" size={14} /> New row
                  </button>
                </td>
              </tr>
            )}
          </tbody>
        ))}
        <tfoot>
          <tr>
            <td />
            {db.visible.map((p, i) => (
              <td key={p.id} className="muted small">
                {i === 0 && `${db.rows.length} ${db.rows.length === 1 ? 'row' : 'rows'}`}
                {numberColumns.includes(p) &&
                  `Sum ${Math.round(db.rows.reduce((n, r) => n + (typeof r.props[p.id] === 'number' ? (r.props[p.id] as number) : 0), 0) * 100) / 100}`}
              </td>
            ))}
            <td />
          </tr>
        </tfoot>
      </table>
      {menu && <PropertyMenu property={menu.property} anchor={menu.anchor} onClose={() => setMenu(null)} />}
      {rowMenu && <RowMenu row={rowMenu.row} anchor={rowMenu.anchor} onClose={() => setRowMenu(null)} />}
    </div>
  )
}

// The properties of a row shown on a card or list line, leaving out empty ones and the title.
function CardProps({ row, skip }: { row: Row; skip?: string }) {
  const db = useDb()
  const ctx = { people: db.data.people, share: db.share }
  const shown = db.visible.filter((p) => {
    if (p.type === 'title' || p.id === skip) return false
    const v = rawValue(row, p)
    return !(v == null || v === '' || v === false || (Array.isArray(v) && !v.length))
  })
  if (!shown.length) return null
  return (
    <div className="card-props">
      {shown.map((p) => (
        <div key={p.id} className="card-prop" title={p.name}>
          <CellDisplay row={row} property={p} ctx={ctx} />
        </div>
      ))}
    </div>
  )
}

export function BoardView() {
  const db = useDb()
  const groups = useGroups()
  const p = db.data.properties.find((x) => x.id === db.view.config.groupBy)
  const [over, setOver] = useState<string | null>(null)
  const [adding, setAdding] = useState('')
  if (!p)
    return (
      <div className="empty-view">
        <p>A board needs a property to group by, such as a status or a select.</p>
        {!db.readOnly && <p className="muted small">Open Options and choose “Group by”, or add a Status property.</p>}
        {!db.readOnly && (
          <button
            type="button"
            className="btn"
            onClick={async () => {
              const s = await guard(post(`/databases/${db.data.id}/properties`, { name: 'Status', type: 'status' }))
              if (s) db.setConfig({ groupBy: s.id })
            }}
          >
            Add a Status property
          </button>
        )}
      </div>
    )
  const canAddGroup = !db.readOnly && ['select', 'multi_select', 'status'].includes(p.type)
  return (
    <div className="board">
      {groups.map((g) => (
        <div
          key={g.key}
          className={`board-col ${over === g.key ? 'over' : ''}`}
          onDragOver={(e) => !db.readOnly && e.dataTransfer.types.includes(DRAG) && (e.preventDefault(), setOver(g.key))}
          onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}
          onDrop={(e) => {
            setOver(null)
            const row = db.rows.find((r) => r.id === e.dataTransfer.getData(DRAG))
            if (!row) return
            e.preventDefault()
            db.setValue(row, p, groupValue(p, g.key))
          }}
        >
          <div className="board-col-head">
            {g.color ? <Chip color={g.color}>{g.label}</Chip> : <strong>{g.label}</strong>}
            <span className="muted small">{g.rows.length}</span>
          </div>
          {g.rows.map((row) => (
            <div
              key={row.id}
              className="card"
              draggable={!db.readOnly}
              onDragStart={(e) => e.dataTransfer.setData(DRAG, row.id)}
              onClick={() => db.openRow(row.id)}
              tabIndex={0}
              role="button"
              onKeyDown={(e) => e.key === 'Enter' && db.openRow(row.id)}
            >
              <div className="card-title">
                {row.icon && <span>{row.icon} </span>}
                {row.title || <span className="muted">Untitled</span>}
              </div>
              <CardProps row={row} skip={p.id} />
            </div>
          ))}
          {!db.readOnly && (
            <button type="button" className="board-add" onClick={() => db.addRow({ [p.id]: groupValue(p, g.key) }, { open: true })}>
              <Icon name="plus" size={14} /> New
            </button>
          )}
        </div>
      ))}
      {canAddGroup && (
        <form
          className="board-col ghost"
          onSubmit={(e) => {
            e.preventDefault()
            if (!adding.trim()) return
            guard(patch(`/databases/${db.data.id}/properties/${p.id}`, { options: [...(p.options ?? []), { name: adding.trim() }] }))
            setAdding('')
          }}
        >
          <input placeholder="+ Add a group" aria-label="New group name" value={adding} onChange={(e) => setAdding(e.target.value)} />
        </form>
      )}
    </div>
  )
}

export function ListView() {
  const db = useDb()
  const groups = useGroups()
  const grouped = !!db.view.config.groupBy
  const groupProp = db.data.properties.find((p) => p.id === db.view.config.groupBy)
  return (
    <div className="db-list">
      {groups.map((g) => (
        <div key={g.key}>
          {grouped && (
            <div className="list-group">
              {g.color ? <Chip color={g.color}>{g.label}</Chip> : <strong>{g.label}</strong>}{' '}
              <span className="muted small">{g.rows.length}</span>
            </div>
          )}
          {g.rows.map((row) => (
            <div
              key={row.id}
              className="list-row"
              onClick={() => db.openRow(row.id)}
              tabIndex={0}
              role="button"
              onKeyDown={(e) => e.key === 'Enter' && db.openRow(row.id)}
            >
              <span className="list-title">
                {row.icon ?? '📄'} {row.title || <span className="muted">Untitled</span>}
              </span>
              <CardProps row={row} skip={groupProp?.id} />
            </div>
          ))}
          {!db.readOnly && (
            <button
              type="button"
              className="list-add"
              onClick={() => db.addRow(groupProp ? { [groupProp.id]: groupValue(groupProp, g.key) } : {}, { open: true })}
            >
              <Icon name="plus" size={14} /> New
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

export function GalleryView() {
  const db = useDb()
  const preview = db.view.config.cardPreview ?? 'cover'
  return (
    <div className="gallery">
      {db.rows.map((row) => {
        const cover = row.cover ? (row.cover.startsWith('/') ? `${row.cover}${db.share ? `?share=${db.share}` : ''}` : row.cover) : null
        return (
          <div
            key={row.id}
            className="card gallery-card"
            onClick={() => db.openRow(row.id)}
            tabIndex={0}
            role="button"
            onKeyDown={(e) => e.key === 'Enter' && db.openRow(row.id)}
          >
            {preview === 'cover' && (
              <div
                className={`gallery-cover ${cover && !cover.startsWith('/') ? `cover-${cover}` : ''}`}
                style={cover?.startsWith('/') ? { backgroundImage: `url(${cover})` } : undefined}
              >
                {!cover && <span>{row.icon ?? '📄'}</span>}
              </div>
            )}
            <div className="card-title">
              {row.icon && <span>{row.icon} </span>}
              {row.title || <span className="muted">Untitled</span>}
            </div>
            <CardProps row={row} />
          </div>
        )
      })}
      {!db.readOnly && (
        <button type="button" className="card gallery-card gallery-add" onClick={() => db.addRow({}, { open: true })}>
          <Icon name="plus" /> New
        </button>
      )}
    </div>
  )
}

const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const parseDay = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00`)

function rowDates(row: Row, p: Property): { start: string; end: string } | null {
  const v = rawValue(row, p)
  if (!v) return null
  if (typeof v === 'string') return { start: dayKey(new Date(v)), end: dayKey(new Date(v)) }
  const d = v as DateValue
  const start = d.start.slice(0, 10)
  return { start, end: d.end ? d.end.slice(0, 10) : start }
}

function NeedsDate({ what }: { what: string }) {
  const db = useDb()
  return (
    <div className="empty-view">
      <p>A {what} needs a date property to place rows by.</p>
      {!db.readOnly && (
        <button
          type="button"
          className="btn"
          onClick={async () => {
            const d = await guard(post(`/databases/${db.data.id}/properties`, { name: 'Date', type: 'date' }))
            if (d) db.setConfig({ dateProperty: d.id })
          }}
        >
          Add a Date property
        </button>
      )}
    </div>
  )
}

function MonthNav({ label, onMove, children }: { label: string; onMove: (by: number) => void; children?: ReactNode }) {
  return (
    <div className="cal-nav">
      <strong>{label}</strong>
      <span className="grow" />
      {children}
      <button type="button" className="btn small" onClick={() => onMove(-1)} aria-label="Earlier">
        ‹
      </button>
      <button type="button" className="btn small" onClick={() => onMove(0)}>
        Today
      </button>
      <button type="button" className="btn small" onClick={() => onMove(1)} aria-label="Later">
        ›
      </button>
    </div>
  )
}

// Where a calendar or timeline opens: today when rows fall in the window around it,
// otherwise the row date nearest to today, so a plan for another month is not an empty grid.
function openingDay(rows: Row[], p: Property | undefined, before: number, after: number): Date {
  const now = new Date()
  if (!p) return now
  const lo = dayKey(addDays(now, -before))
  const hi = dayKey(addDays(now, after))
  const all = rows.map((r) => rowDates(r, p)).filter((d): d is { start: string; end: string } => !!d)
  if (!all.length || all.some((d) => d.end >= lo && d.start <= hi)) return now
  const t = now.getTime()
  const nearest = all.reduce((a, b) => (Math.abs(parseDay(a.start).getTime() - t) <= Math.abs(parseDay(b.start).getTime() - t) ? a : b))
  return parseDay(nearest.start)
}

export function CalendarView() {
  const db = useDb()
  const p = db.data.properties.find((x) => x.id === db.view.config.dateProperty)
  const [month, setMonth] = useState(() => {
    const now = new Date()
    const d = openingDay(db.rows, p, now.getDate() - 1, 31 - now.getDate())
    return new Date(d.getFullYear(), d.getMonth(), 1)
  })
  const [over, setOver] = useState<string | null>(null)
  if (!p) return <NeedsDate what="calendar" />
  const editable = !db.readOnly && p.type === 'date'
  // Weeks start on Monday.
  const first = addDays(month, -((month.getDay() + 6) % 7))
  const days = Array.from({ length: 42 }, (_, i) => addDays(first, i))
  const weeks = days[35].getMonth() === month.getMonth() ? 6 : 5
  const today = dayKey(new Date())
  const byDay = new Map<string, Row[]>()
  for (const row of db.rows) {
    const d = rowDates(row, p)
    if (!d) continue
    for (let day = parseDay(d.start), n = 0; dayKey(day) <= d.end && n < 370; day = addDays(day, 1), n++) {
      const k = dayKey(day)
      byDay.set(k, [...(byDay.get(k) ?? []), row])
    }
  }
  const undated = db.rows.filter((r) => !rowDates(r, p))
  const moveTo = (row: Row, day: string) => {
    const d = rowDates(row, p)
    if (!d || d.end === d.start) return db.setValue(row, p, { start: day })
    const span = Math.round((parseDay(d.end).getTime() - parseDay(d.start).getTime()) / 86400000)
    db.setValue(row, p, { start: day, end: dayKey(addDays(parseDay(day), span)) })
  }
  return (
    <div className="calendar">
      <MonthNav
        label={month.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}
        onMove={(by) =>
          setMonth(
            by === 0
              ? new Date(new Date().getFullYear(), new Date().getMonth(), 1)
              : new Date(month.getFullYear(), month.getMonth() + by, 1),
          )
        }
      />
      <div className="cal-grid cal-head">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
          <div key={d}>{d}</div>
        ))}
      </div>
      <div className="cal-grid">
        {days.slice(0, weeks * 7).map((d) => {
          const k = dayKey(d)
          return (
            <div
              key={k}
              className={`cal-day ${d.getMonth() === month.getMonth() ? '' : 'other'} ${k === today ? 'today' : ''} ${over === k ? 'over' : ''}`}
              onDragOver={(e) => editable && e.dataTransfer.types.includes(DRAG) && (e.preventDefault(), setOver(k))}
              onDragLeave={() => setOver(null)}
              onDrop={(e) => {
                setOver(null)
                const row = db.data.rows.find((r) => r.id === e.dataTransfer.getData(DRAG))
                if (row) (e.preventDefault(), moveTo(row, k))
              }}
            >
              <div className="cal-day-head">
                <span className="cal-num">{d.getDate()}</span>
                {editable && (
                  <button
                    type="button"
                    className="cal-add"
                    aria-label={`Add a row on ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}`}
                    onClick={() => db.addRow({ [p.id]: { start: k } }, { open: true })}
                  >
                    +
                  </button>
                )}
              </div>
              {(byDay.get(k) ?? []).map((row) => (
                <button
                  type="button"
                  key={row.id}
                  className="cal-item"
                  draggable={editable}
                  onDragStart={(e) => e.dataTransfer.setData(DRAG, row.id)}
                  onClick={() => db.openRow(row.id)}
                >
                  {row.icon && <span>{row.icon} </span>}
                  {row.title || 'Untitled'}
                </button>
              ))}
            </div>
          )
        })}
      </div>
      {undated.length > 0 && (
        <div className="cal-undated">
          <span className="muted small">No date ({undated.length}):</span>
          {undated.slice(0, 30).map((row) => (
            <button
              type="button"
              key={row.id}
              className="cal-item"
              draggable={editable}
              onDragStart={(e) => e.dataTransfer.setData(DRAG, row.id)}
              onClick={() => db.openRow(row.id)}
            >
              {row.title || 'Untitled'}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function TimelineView() {
  const db = useDb()
  const p = db.data.properties.find((x) => x.id === db.view.config.dateProperty)
  const [start, setStart] = useState(() => addDays(openingDay(db.rows, p, 7, 34), -7))
  const drag = useRef<{ row: Row; startX: number; d: { start: string; end: string } } | null>(null)
  const [shift, setShift] = useState<{ id: string; days: number } | null>(null)
  if (!p) return <NeedsDate what="timeline" />
  const DAYS = 42
  const W = 34
  const days = Array.from({ length: DAYS }, (_, i) => addDays(new Date(start.getFullYear(), start.getMonth(), start.getDate()), i))
  const first = dayKey(days[0])
  const last = dayKey(days[DAYS - 1])
  const today = dayKey(new Date())
  const editable = !db.readOnly && p.type === 'date'
  const index = (k: string) => Math.round((parseDay(k).getTime() - parseDay(first).getTime()) / 86400000)
  const title = titleProperty(db.data.properties)
  const dated = db.rows.map((row) => ({ row, d: rowDates(row, p) }))
  return (
    <div className="timeline">
      <MonthNav
        label={`${days[0].toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} to ${days[DAYS - 1].toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`}
        onMove={(by) => setStart(by === 0 ? addDays(new Date(), -7) : addDays(start, by * 28))}
      />
      <div className="tl-scroll">
        <div className="tl-grid" style={{ gridTemplateColumns: `200px repeat(${DAYS}, ${W}px)` }}>
          <div className="tl-corner">{title.name}</div>
          {days.map((d) => (
            <div
              key={dayKey(d)}
              className={`tl-day ${dayKey(d) === today ? 'today' : ''} ${d.getDay() === 0 || d.getDay() === 6 ? 'weekend' : ''}`}
            >
              <span className="muted small">
                {d.getDate() === 1 || d === days[0] ? d.toLocaleDateString('en-GB', { month: 'short' }) : ''}
              </span>
              {d.getDate()}
            </div>
          ))}
          {dated.map(({ row, d }) => {
            const moved = shift && shift.id === row.id ? shift.days : 0
            const visible = d && d.end >= first && d.start <= last
            const from = d ? Math.max(0, index(d.start) + moved) : 0
            const to = d ? Math.min(DAYS - 1, index(d.end) + moved) : 0
            return (
              <div className="tl-row" key={row.id} style={{ gridColumn: `1 / span ${DAYS + 1}`, gridTemplateColumns: 'subgrid' }}>
                <button type="button" className="tl-name" onClick={() => db.openRow(row.id)}>
                  {row.icon && <span>{row.icon} </span>}
                  {row.title || 'Untitled'}
                </button>
                {visible && to >= from ? (
                  <button
                    type="button"
                    className="tl-bar"
                    style={{ gridColumn: `${from + 2} / ${to + 3}` }}
                    title={`${d!.start}${d!.end !== d!.start ? ` to ${d!.end}` : ''}`}
                    onMouseDown={(e) => {
                      if (!editable) return
                      drag.current = { row, startX: e.clientX, d: d! }
                      const move = (ev: MouseEvent) => setShift({ id: row.id, days: Math.round((ev.clientX - drag.current!.startX) / W) })
                      const up = (ev: MouseEvent) => {
                        document.removeEventListener('mousemove', move)
                        document.removeEventListener('mouseup', up)
                        const by = Math.round((ev.clientX - drag.current!.startX) / W)
                        const g = drag.current!
                        drag.current = null
                        setShift(null)
                        if (by === 0) return db.openRow(row.id)
                        const s = dayKey(addDays(parseDay(g.d.start), by))
                        db.setValue(
                          row,
                          p,
                          g.d.end === g.d.start ? { start: s } : { start: s, end: dayKey(addDays(parseDay(g.d.end), by)) },
                        )
                      }
                      document.addEventListener('mousemove', move)
                      document.addEventListener('mouseup', up)
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && db.openRow(row.id)}
                  >
                    {row.title || 'Untitled'}
                  </button>
                ) : (
                  <span className="tl-none muted small" style={{ gridColumn: `2 / span 8` }}>
                    {d ? (d.end < first ? `← ${d.start}` : `${d.start} →`) : 'No date'}
                  </span>
                )}
              </div>
            )
          })}
        </div>
      </div>
      {!db.readOnly && (
        <button type="button" className="list-add" onClick={() => db.addRow(editable ? { [p.id]: { start: today } } : {}, { open: true })}>
          <Icon name="plus" size={14} /> New
        </button>
      )}
    </div>
  )
}
