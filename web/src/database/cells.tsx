// How one property value is shown, and the small editors that change it.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  displayValue,
  formatNumber,
  OPTION_COLORS,
  rawValue,
  type DateValue,
  type Person,
  type Property,
  type Row,
  type SelectOption,
} from '../../../shared/database.ts'
import { get, upload } from '../api.ts'
import { anchorOf, guard, Icon, Popover, type Anchor } from '../ui.tsx'

export const Chip = ({ color, children, onRemove }: { color?: string; children: ReactNode; onRemove?: () => void }) => (
  <span className={`chip c-${color ?? 'gray'}`}>
    {children}
    {onRemove && (
      <button type="button" onClick={onRemove} aria-label="Remove">
        ×
      </button>
    )}
  </span>
)

export function formatDate(iso: string): string {
  const d = new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso)
  if (Number.isNaN(d.getTime())) return iso
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })
}

export interface CellContext {
  people: Person[]
  share?: string
}

export function CellDisplay({ row, property: p, ctx }: { row: Row; property: Property; ctx: CellContext }) {
  const v = rawValue(row, p)
  if (v == null || v === '' || (Array.isArray(v) && !v.length)) return null
  switch (p.type) {
    case 'select':
    case 'status': {
      const o = p.options?.find((x) => x.id === v)
      return o ? (
        <Chip color={o.color}>
          {p.type === 'status' && <span className="status-dot" />}
          {o.name}
        </Chip>
      ) : null
    }
    case 'multi_select':
      return (
        <span className="chips">
          {(v as string[]).map((id) => {
            const o = p.options?.find((x) => x.id === id)
            return o ? (
              <Chip key={id} color={o.color}>
                {o.name}
              </Chip>
            ) : null
          })}
        </span>
      )
    case 'person':
    case 'created_by':
    case 'last_edited_by':
      return (
        <span className="chips">
          {(v as string[]).map((id) => (
            <span key={id} className="person">
              <span className="person-dot">{(ctx.people.find((u) => u.id === id)?.name ?? '?').slice(0, 1).toUpperCase()}</span>
              {ctx.people.find((u) => u.id === id)?.name ?? 'Unknown'}
            </span>
          ))}
        </span>
      )
    case 'date': {
      const d = v as DateValue
      return (
        <span>
          {formatDate(d.start)}
          {d.end ? ` → ${formatDate(d.end)}` : ''}
        </span>
      )
    }
    case 'created_time':
    case 'last_edited_time':
      return (
        <span>
          {new Date(v as string).toLocaleString('en-GB', {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })}
        </span>
      )
    case 'checkbox':
      return <input type="checkbox" checked={v === true} readOnly aria-label={p.name} />
    case 'number':
      return <span className="num">{formatNumber(v as number, p.numberFormat)}</span>
    case 'url':
      return (
        <a
          href={/^https?:\/\//.test(String(v)) ? String(v) : `https://${v}`}
          target="_blank"
          rel="noopener noreferrer nofollow"
          onClick={(e) => e.stopPropagation()}
        >
          {String(v)}
        </a>
      )
    case 'email':
      return (
        <a href={`mailto:${v}`} onClick={(e) => e.stopPropagation()}>
          {String(v)}
        </a>
      )
    case 'relation': {
      const titles = (row.computed?.[`${p.id}:titles`] as Record<string, string>) ?? {}
      return (
        <span className="chips">
          {(v as string[]).map((id) => (
            <span key={id} className="relation-chip">
              ↗ {titles[id] || 'Untitled'}
            </span>
          ))}
        </span>
      )
    }
    case 'files':
      return (
        <span className="chips">
          {(v as Array<{ fileId: string; name: string }>).map((f) => (
            <a
              key={f.fileId}
              className="relation-chip"
              href={`/api/files/${f.fileId}${ctx.share ? `?share=${ctx.share}` : ''}`}
              onClick={(e) => e.stopPropagation()}
              download={f.name}
            >
              📎 {f.name}
            </a>
          ))}
        </span>
      )
    default:
      return <span>{displayValue(row, p, { people: ctx.people })}</span>
  }
}

export const READ_ONLY_TYPES = new Set(['formula', 'rollup', 'created_time', 'created_by', 'last_edited_time', 'last_edited_by'])
const TEXT_TYPES = new Set(['text', 'number', 'url', 'email', 'phone'])

// A cell that can be edited: text types edit in place, the others open a picker under the cell.
export function EditableCell({
  row,
  property: p,
  ctx,
  onChange,
  readOnly,
  placeholder,
}: {
  row: Row
  property: Property
  ctx: CellContext
  onChange: (value: unknown) => void
  readOnly?: boolean
  placeholder?: string
}) {
  const [editing, setEditing] = useState(false)
  const [anchor, setAnchor] = useState<Anchor | null>(null)
  const locked = readOnly || READ_ONLY_TYPES.has(p.type)
  const v = rawValue(row, p)

  if (p.type === 'checkbox')
    return (
      <div className="cell">
        <input type="checkbox" checked={v === true} disabled={locked} onChange={(e) => onChange(e.target.checked)} aria-label={p.name} />
      </div>
    )
  if (TEXT_TYPES.has(p.type) && editing)
    return (
      <TextEdit
        initial={v == null ? '' : String(v)}
        numeric={p.type === 'number'}
        multiline={p.type === 'text'}
        onDone={(text) => {
          setEditing(false)
          if (text === null) return
          const next = p.type === 'number' ? (text.trim() === '' ? null : Number(text.replace(/,/g, ''))) : text === '' ? null : text
          if (p.type === 'number' && next !== null && Number.isNaN(next)) return
          if (next !== (v ?? null)) onChange(next)
        }}
      />
    )
  const open = (e: React.MouseEvent | React.KeyboardEvent) => {
    if (locked) return
    if (TEXT_TYPES.has(p.type)) setEditing(true)
    else setAnchor(anchorOf(e.currentTarget as Element))
  }
  const shown = <CellDisplay row={row} property={p} ctx={ctx} />
  const isEmpty = v == null || v === '' || (Array.isArray(v) && !v.length)
  return (
    <>
      <div
        className={`cell ${locked ? 'locked' : 'editable'} ${p.type === 'number' ? 'right' : ''}`}
        tabIndex={locked ? undefined : 0}
        role={locked ? undefined : 'button'}
        aria-label={locked ? undefined : `${p.name}: ${displayValue(row, p, { people: ctx.people }) || 'empty'}`}
        onClick={open}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), open(e))}
      >
        {isEmpty && placeholder ? <span className="muted">{placeholder}</span> : shown}
      </div>
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)} width={p.type === 'date' ? 260 : 280}>
          <ValueEditor row={row} property={p} ctx={ctx} onChange={onChange} close={() => setAnchor(null)} />
        </Popover>
      )}
    </>
  )
}

function TextEdit({
  initial,
  onDone,
  numeric,
  multiline,
}: {
  initial: string
  onDone: (text: string | null) => void
  numeric?: boolean
  multiline?: boolean
}) {
  const [text, setText] = useState(initial)
  const ref = useRef<HTMLTextAreaElement & HTMLInputElement>(null)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  const common = {
    ref,
    className: 'cell-input',
    value: text,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setText(e.target.value),
    onBlur: () => onDone(text),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') onDone(null)
      if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), onDone(text))
    },
  }
  return multiline ? (
    <textarea {...common} rows={Math.min(6, Math.max(1, text.split('\n').length))} />
  ) : (
    <input {...common} inputMode={numeric ? 'decimal' : undefined} />
  )
}

export function ValueEditor({
  row,
  property: p,
  ctx,
  onChange,
  close,
}: {
  row: Row
  property: Property
  ctx: CellContext
  onChange: (v: unknown) => void
  close: () => void
}) {
  const v = rawValue(row, p)
  switch (p.type) {
    case 'select':
    case 'status':
      return (
        <OptionPicker
          options={p.options ?? []}
          selected={v ? [v as string] : []}
          allowCreate
          onPick={(id) => (onChange(id === v ? null : id), close())}
          onCreate={(name) => (onChange(name), close())}
        />
      )
    case 'multi_select': {
      const list = (v as string[]) ?? []
      return (
        <OptionPicker
          options={p.options ?? []}
          selected={list}
          allowCreate
          onPick={(id) => onChange(list.includes(id) ? list.filter((x) => x !== id) : [...list, id])}
          onCreate={(name) => onChange([...list, name])}
        />
      )
    }
    case 'person': {
      const list = (v as string[]) ?? []
      return (
        <OptionPicker
          options={ctx.people.map((u) => ({ id: u.id, name: u.name, color: 'gray' }))}
          selected={list}
          onPick={(id) => onChange(list.includes(id) ? list.filter((x) => x !== id) : [...list, id])}
        />
      )
    }
    case 'date':
      return <DateEditor value={v as DateValue | null} onChange={onChange} close={close} />
    case 'relation':
      return <RelationPicker property={p} selected={(v as string[]) ?? []} onChange={onChange} />
    case 'files':
      return <FilesEditor value={(v as Array<{ fileId: string; name: string }>) ?? []} rowId={row.id} onChange={onChange} />
    default:
      return null
  }
}

export function OptionPicker({
  options,
  selected,
  onPick,
  onCreate,
  allowCreate,
}: {
  options: SelectOption[]
  selected: string[]
  onPick: (id: string) => void
  onCreate?: (name: string) => void
  allowCreate?: boolean
}) {
  const [q, setQ] = useState('')
  const shown = options.filter((o) => o.name.toLowerCase().includes(q.toLowerCase()))
  const exact = options.some((o) => o.name.toLowerCase() === q.trim().toLowerCase())
  return (
    <div className="picker">
      <input
        autoFocus
        placeholder={allowCreate ? 'Search or add an option' : 'Search'}
        aria-label="Search options"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return
          if (shown.length === 1) onPick(shown[0].id)
          else if (allowCreate && q.trim() && !exact) (onCreate?.(q.trim()), setQ(''))
        }}
      />
      <div className="picker-list">
        {shown.map((o) => (
          <button type="button" key={o.id} className="menu-item" onClick={() => onPick(o.id)} aria-pressed={selected.includes(o.id)}>
            <Chip color={o.color}>{o.name}</Chip>
            <span className="grow" />
            {selected.includes(o.id) && <Icon name="check" size={14} />}
          </button>
        ))}
        {allowCreate && q.trim() && !exact && (
          <button type="button" className="menu-item" onClick={() => (onCreate?.(q.trim()), setQ(''))}>
            Add <Chip color={OPTION_COLORS[(options.length + 1) % OPTION_COLORS.length]}>{q.trim()}</Chip>
          </button>
        )}
        {!shown.length && !q && (
          <div className="menu-heading">{allowCreate ? 'Type a name to add the first option.' : 'Nothing to choose from.'}</div>
        )}
      </div>
    </div>
  )
}

function DateEditor({ value, onChange, close }: { value: DateValue | null; onChange: (v: unknown) => void; close: () => void }) {
  const [hasEnd, setHasEnd] = useState(!!value?.end)
  const start = value?.start?.slice(0, 10) ?? ''
  const end = value?.end?.slice(0, 10) ?? ''
  return (
    <div className="picker date-editor">
      <label>
        {hasEnd ? 'Start' : 'Date'}
        <input
          type="date"
          autoFocus
          value={start}
          onChange={(e) =>
            onChange(e.target.value ? { start: e.target.value, end: hasEnd && end > e.target.value ? end : undefined } : null)
          }
        />
      </label>
      {hasEnd && (
        <label>
          End
          <input
            type="date"
            value={end}
            min={start}
            disabled={!start}
            onChange={(e) => onChange({ start, end: e.target.value || undefined })}
          />
        </label>
      )}
      <label className="check-row">
        <input
          type="checkbox"
          checked={hasEnd}
          onChange={(e) => {
            setHasEnd(e.target.checked)
            if (!e.target.checked && start) onChange({ start })
          }}
        />
        End date
      </label>
      <div className="inline-buttons">
        <button type="button" className="btn small" onClick={() => onChange({ start: new Date().toISOString().slice(0, 10) })}>
          Today
        </button>
        <button type="button" className="btn small" onClick={() => (onChange(null), close())}>
          Clear
        </button>
      </div>
    </div>
  )
}

function RelationPicker({ property, selected, onChange }: { property: Property; selected: string[]; onChange: (v: unknown) => void }) {
  const [rows, setRows] = useState<Array<{ id: string; title: string }> | null>(null)
  useEffect(() => {
    get(`/databases/${property.relation!.databaseId}`).then(
      (d) => setRows(d.rows),
      () => setRows([]),
    )
  }, [property.relation?.databaseId])
  if (!rows) return <div className="menu-heading">Loading…</div>
  return (
    <OptionPicker
      options={rows.map((r) => ({ id: r.id, name: r.title || 'Untitled', color: 'gray' }))}
      selected={selected}
      onPick={(id) => {
        const next = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]
        onChange(next.length ? next : null)
      }}
    />
  )
}

function FilesEditor({
  value,
  rowId,
  onChange,
}: {
  value: Array<{ fileId: string; name: string }>
  rowId: string
  onChange: (v: unknown) => void
}) {
  const [busy, setBusy] = useState(false)
  return (
    <div className="picker">
      {value.map((f) => (
        <div key={f.fileId} className="menu-item">
          <a className="grow" href={`/api/files/${f.fileId}`} download={f.name}>
            📎 {f.name}
          </a>
          <button
            type="button"
            className="btn ghost icon tiny"
            aria-label={`Remove ${f.name}`}
            onClick={() => onChange(value.filter((x) => x.fileId !== f.fileId))}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      ))}
      <label className="btn small">
        {busy ? 'Uploading…' : 'Add a file'}
        <input
          type="file"
          hidden
          disabled={busy}
          onChange={async (e) => {
            const file = e.target.files?.[0]
            if (!file) return
            setBusy(true)
            const f = await guard(upload(file, rowId))
            setBusy(false)
            if (f) onChange([...value, { fileId: f.id, name: f.name }])
          }}
        />
      </label>
    </div>
  )
}
