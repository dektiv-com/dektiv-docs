// Editing a property (a column): its name, type, options and other settings.
import { useEffect, useState } from 'react'
import { OPTION_COLORS, type Property, type PropertyType, type RollupFn, type SelectOption } from '../../../shared/database.ts'
import { formulaError } from '../../../shared/formula.ts'
import { del, get, patch, post } from '../api.ts'
import { useStore } from '../store.ts'
import { guard, Icon, MenuDivider, MenuItem, MenuLabel, Popover, PopoverButton, type Anchor } from '../ui.tsx'
import { useDb } from './Database.tsx'

export const TYPE_ICONS: Record<PropertyType, string> = {
  title: 'Aa',
  text: '≡',
  number: '#',
  select: '◉',
  multi_select: '☰',
  status: '◔',
  date: '📅',
  person: '👤',
  checkbox: '☑',
  url: '🔗',
  email: '@',
  phone: '☎',
  files: '📎',
  relation: '↗',
  rollup: '∑',
  formula: 'ƒ',
  created_time: '🕒',
  created_by: '👤',
  last_edited_time: '🕒',
  last_edited_by: '👤',
}
export const TYPE_LABELS: Record<PropertyType, string> = {
  title: 'Title',
  text: 'Text',
  number: 'Number',
  select: 'Select',
  multi_select: 'Multi-select',
  status: 'Status',
  date: 'Date',
  person: 'Person',
  checkbox: 'Checkbox',
  url: 'URL',
  email: 'Email',
  phone: 'Phone',
  files: 'Files',
  relation: 'Relation',
  rollup: 'Rollup',
  formula: 'Formula',
  created_time: 'Created time',
  created_by: 'Created by',
  last_edited_time: 'Last edited time',
  last_edited_by: 'Last edited by',
}
const ADDABLE = (Object.keys(TYPE_LABELS) as PropertyType[]).filter((t) => t !== 'title')

export function NewPropertyButton({ compact }: { compact?: boolean }) {
  const db = useDb()
  const tree = useStore((s) => s.tree)
  return (
    <PopoverButton
      label={
        compact ? (
          <Icon name="plus" size={14} />
        ) : (
          <>
            <Icon name="plus" size={12} /> New property
          </>
        )
      }
      title="Add a property"
      className={compact ? 'btn ghost icon tiny' : 'btn small'}
      width={220}
    >
      {(close) => (
        <div className="scroll-menu">
          <MenuLabel>Property type</MenuLabel>
          {ADDABLE.map((t) => (
            <MenuItem
              key={t}
              icon={TYPE_ICONS[t]}
              onClick={async () => {
                close()
                const body: Record<string, unknown> = { name: TYPE_LABELS[t], type: t }
                if (t === 'relation') {
                  // A relation starts pointing at another database if there is one, otherwise at this one.
                  const other = tree.find((p) => p.kind === 'database' && p.id !== db.data.id)
                  body.relation = { databaseId: other?.id ?? db.data.id }
                }
                if (t === 'rollup') {
                  const rel = db.data.properties.find((p) => p.type === 'relation')
                  if (!rel)
                    return void guard(Promise.reject(new Error('Add a relation property first. A rollup reads values through a relation.')))
                  body.rollup = { relationId: rel.id, targetId: 'title', fn: 'count' }
                }
                const p = await guard(post(`/databases/${db.data.id}/properties`, body))
                if (p && db.view.config.visible) db.setConfig({ visible: [...db.view.config.visible, p.id] })
              }}
            >
              {TYPE_LABELS[t]}
            </MenuItem>
          ))}
        </div>
      )}
    </PopoverButton>
  )
}

export function PropertyMenu({ property, anchor, onClose }: { property: Property; anchor: Anchor; onClose: () => void }) {
  const db = useDb()
  const current = db.data.properties.find((p) => p.id === property.id) ?? property
  const [name, setName] = useState(current.name)
  const [typeOpen, setTypeOpen] = useState(false)
  const save = (body: Record<string, unknown>) => guard(patch(`/databases/${db.data.id}/properties/${current.id}`, body))
  const sorts = db.view.config.sorts ?? []
  const hide = () => {
    db.setConfig({ visible: db.visible.filter((p) => p.id !== current.id).map((p) => p.id) })
    onClose()
  }
  return (
    <Popover anchor={anchor} onClose={onClose} width={300}>
      <div className="pad-small">
        <input
          value={name}
          aria-label="Property name"
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() && name !== current.name && save({ name })}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
      </div>
      {current.type !== 'title' && (
        <MenuItem icon={TYPE_ICONS[current.type]} hint={TYPE_LABELS[current.type]} onClick={() => setTypeOpen((v) => !v)}>
          Type
        </MenuItem>
      )}
      {typeOpen && (
        <div className="scroll-menu nested">
          {ADDABLE.filter((t) => t !== 'relation' && t !== 'rollup').map((t) => (
            <MenuItem
              key={t}
              icon={TYPE_ICONS[t]}
              checked={current.type === t}
              onClick={() => {
                setTypeOpen(false)
                if (
                  t !== current.type &&
                  confirm(`Change “${current.name}” to ${TYPE_LABELS[t]}? Values that do not fit the new type are removed.`)
                )
                  save({ type: t })
              }}
            >
              {TYPE_LABELS[t]}
            </MenuItem>
          ))}
        </div>
      )}
      {['select', 'multi_select', 'status'].includes(current.type) && <OptionsEditor property={current} save={save} />}
      {current.type === 'number' && (
        <label className="option-row pad-small">
          <span>Format</span>
          <select value={current.numberFormat ?? 'number'} onChange={(e) => save({ numberFormat: e.target.value })}>
            <option value="number">Number</option>
            <option value="comma">With commas</option>
            <option value="percent">Percent</option>
            <option value="pound">Pounds</option>
            <option value="dollar">Dollars</option>
            <option value="euro">Euros</option>
          </select>
        </label>
      )}
      {current.type === 'formula' && <FormulaEditor property={current} save={save} />}
      {current.type === 'relation' && <RelationEditor property={current} save={save} />}
      {current.type === 'rollup' && <RollupEditor property={current} save={save} />}
      <MenuDivider />
      <MenuItem
        icon="sort"
        onClick={() => (
          db.setConfig({ sorts: [{ propertyId: current.id, direction: 'asc' }, ...sorts.filter((s) => s.propertyId !== current.id)] }),
          onClose()
        )}
      >
        Sort ascending
      </MenuItem>
      <MenuItem
        icon="sort"
        onClick={() => (
          db.setConfig({ sorts: [{ propertyId: current.id, direction: 'desc' }, ...sorts.filter((s) => s.propertyId !== current.id)] }),
          onClose()
        )}
      >
        Sort descending
      </MenuItem>
      {current.type !== 'title' && (
        <>
          <MenuItem icon="eye" onClick={hide}>
            Hide in this view
          </MenuItem>
          <MenuItem
            icon="trash"
            danger
            onClick={() => {
              if (!confirm(`Delete the property “${current.name}” and its values in every row? This cannot be undone.`)) return
              guard(del(`/databases/${db.data.id}/properties/${current.id}`))
              onClose()
            }}
          >
            Delete property
          </MenuItem>
        </>
      )}
    </Popover>
  )
}

function OptionsEditor({ property, save }: { property: Property; save: (b: Record<string, unknown>) => unknown }) {
  const [options, setOptions] = useState<SelectOption[]>(property.options ?? [])
  const [adding, setAdding] = useState('')
  useEffect(() => setOptions(property.options ?? []), [property.options])
  const commit = (next: SelectOption[]) => {
    setOptions(next)
    save({ options: next })
  }
  return (
    <div className="options-editor">
      <MenuLabel>Options</MenuLabel>
      {options.map((o, i) => (
        <div className="option-edit" key={o.id}>
          <select
            className={`color-select c-${o.color}`}
            value={o.color}
            aria-label={`Colour of ${o.name}`}
            onChange={(e) => commit(options.map((x) => (x.id === o.id ? { ...x, color: e.target.value } : x)))}
          >
            {OPTION_COLORS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <input
            value={o.name}
            aria-label="Option name"
            onChange={(e) => setOptions(options.map((x) => (x.id === o.id ? { ...x, name: e.target.value } : x)))}
            onBlur={() => o.name.trim() && o.name !== property.options?.find((x) => x.id === o.id)?.name && save({ options })}
          />
          {property.type === 'status' && (
            <select
              value={o.group ?? 'todo'}
              aria-label={`Group of ${o.name}`}
              onChange={(e) => commit(options.map((x) => (x.id === o.id ? { ...x, group: e.target.value as SelectOption['group'] } : x)))}
            >
              <option value="todo">To do</option>
              <option value="in_progress">In progress</option>
              <option value="done">Done</option>
            </select>
          )}
          <button
            type="button"
            className="btn ghost icon tiny"
            aria-label={`Move ${o.name} up`}
            disabled={i === 0}
            onClick={() => commit(options.map((x, j) => (j === i - 1 ? o : j === i ? options[i - 1] : x)))}
          >
            ↑
          </button>
          <button
            type="button"
            className="btn ghost icon tiny"
            aria-label={`Delete option ${o.name}`}
            onClick={() =>
              confirm(`Delete the option “${o.name}”? Rows that use it lose it.`) && commit(options.filter((x) => x.id !== o.id))
            }
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      ))}
      <form
        className="option-edit"
        onSubmit={(e) => {
          e.preventDefault()
          if (!adding.trim()) return
          commit([
            ...options,
            {
              id: '',
              name: adding.trim(),
              color: OPTION_COLORS[(options.length + 1) % OPTION_COLORS.length],
              ...(property.type === 'status' ? { group: 'todo' as const } : {}),
            },
          ])
          setAdding('')
        }}
      >
        <input placeholder="Add an option" aria-label="New option name" value={adding} onChange={(e) => setAdding(e.target.value)} />
        <button className="btn small">Add</button>
      </form>
    </div>
  )
}

function FormulaEditor({ property, save }: { property: Property; save: (b: Record<string, unknown>) => unknown }) {
  const db = useDb()
  const [text, setText] = useState(property.formula ?? '')
  const error = text ? formulaError(text) : null
  return (
    <div className="pad-small formula-editor">
      <textarea
        rows={3}
        value={text}
        spellCheck={false}
        aria-label="Formula"
        placeholder={'prop("Price") * prop("Quantity")'}
        onChange={(e) => setText(e.target.value)}
      />
      {error && <p className="error small">{error}</p>}
      <button
        type="button"
        className="btn small primary"
        disabled={!!error || text === (property.formula ?? '')}
        onClick={() => save({ formula: text })}
      >
        Save formula
      </button>
      <p className="muted small">
        Read a property with prop("Name"). Use + - * / and comparisons, and functions such as if(), concat(), round(), length(), contains(),
        empty(), today(), dateBetween(a, b) and dateAdd(date, days).
      </p>
      <p className="muted small">
        Properties:{' '}
        {db.data.properties
          .filter((p) => p.id !== property.id)
          .map((p) => p.name)
          .join(', ')}
      </p>
    </div>
  )
}

function RelationEditor({ property, save }: { property: Property; save: (b: Record<string, unknown>) => unknown }) {
  const tree = useStore((s) => s.tree)
  const databases = tree.filter((p) => p.kind === 'database')
  return (
    <label className="option-row pad-small">
      <span>Links to rows in</span>
      <select value={property.relation?.databaseId ?? ''} onChange={(e) => save({ relation: { databaseId: e.target.value } })}>
        {databases.map((d) => (
          <option key={d.id} value={d.id}>
            {d.title || 'Untitled'}
          </option>
        ))}
      </select>
    </label>
  )
}

const ROLLUP_LABELS: Record<RollupFn, string> = {
  show: 'Show the values',
  count: 'Count rows',
  count_values: 'Count values that are filled in',
  sum: 'Sum',
  average: 'Average',
  min: 'Smallest',
  max: 'Largest',
  percent_checked: 'Share that is checked',
}

function RollupEditor({ property, save }: { property: Property; save: (b: Record<string, unknown>) => unknown }) {
  const db = useDb()
  const relations = db.data.properties.filter((p) => p.type === 'relation')
  const r = property.rollup!
  const relation = relations.find((p) => p.id === r.relationId)
  const [targets, setTargets] = useState<Property[]>([])
  useEffect(() => {
    if (relation?.relation)
      get(`/databases/${relation.relation.databaseId}`).then(
        (d) => setTargets(d.properties),
        () => setTargets([]),
      )
  }, [relation?.relation?.databaseId])
  return (
    <div className="pad-small">
      <label className="option-row">
        <span>Relation</span>
        <select value={r.relationId} onChange={(e) => save({ rollup: { ...r, relationId: e.target.value, targetId: 'title' } })}>
          {relations.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label className="option-row">
        <span>Property</span>
        <select value={r.targetId} onChange={(e) => save({ rollup: { ...r, targetId: e.target.value } })}>
          {targets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label className="option-row">
        <span>Show</span>
        <select value={r.fn} onChange={(e) => save({ rollup: { ...r, fn: e.target.value } })}>
          {(Object.keys(ROLLUP_LABELS) as RollupFn[]).map((f) => (
            <option key={f} value={f}>
              {ROLLUP_LABELS[f]}
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}
