// The property list at the top of a row's page.
import { useState } from 'react'
import type { Person, Property, Row } from '../../../shared/database.ts'
import { get, patch } from '../api.ts'
import { useLive } from '../store.ts'
import { guard } from '../ui.tsx'
import { EditableCell } from './cells.tsx'
import { TYPE_ICONS } from './PropertyMenu.tsx'

export function RowProperties({
  rowId,
  databaseId,
  readOnly,
  share,
}: {
  rowId: string
  databaseId: string
  readOnly?: boolean
  share?: string
}) {
  const [data, setData] = useState<{ properties: Property[]; rows: Row[]; people: Person[] } | null>(null)
  useLive('database', databaseId, () => get(share ? `/public-database/${share}/${databaseId}` : `/databases/${databaseId}`), setData, [
    databaseId,
    share,
  ])
  const row = data?.rows.find((r) => r.id === rowId)
  if (!data || !row) return null
  const setValue = (p: Property, value: unknown) => {
    const known =
      !['select', 'status', 'multi_select'].includes(p.type) ||
      ([] as unknown[]).concat(value ?? []).every((v) => p.options?.some((o) => o.id === v))
    if (known)
      setData({
        ...data,
        rows: data.rows.map((r) => {
          if (r.id !== rowId) return r
          const props = { ...r.props }
          if (value == null) delete props[p.id]
          else props[p.id] = value
          return { ...r, props }
        }),
      })
    guard(patch(`/rows/${rowId}`, { props: { [p.id]: value } }))
  }
  return (
    <dl className="row-props">
      {data.properties
        .filter((p) => p.type !== 'title')
        .map((p) => (
          <div className="row-prop" key={p.id}>
            <dt>
              <span className="menu-icon">{TYPE_ICONS[p.type]}</span> {p.name}
            </dt>
            <dd>
              <EditableCell
                row={row}
                property={p}
                ctx={{ people: data.people, share }}
                readOnly={readOnly || !!share}
                onChange={(v) => setValue(p, v)}
                placeholder={readOnly || share ? '' : 'Empty'}
              />
            </dd>
          </div>
        ))}
    </dl>
  )
}
