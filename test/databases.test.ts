import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyView, groupRows } from '../shared/database.ts'
import { runFormula } from '../shared/formula.ts'
import { Client, harness, owner, type Harness } from './helpers.ts'

let h: Harness
let ada: Client

beforeAll(async () => {
  h = await harness()
  ada = await owner(h)
})
afterAll(() => h.close())

describe('formulas', () => {
  const props: Record<string, any> = { Price: 4, Qty: 3, Name: 'Tea', Done: false, Due: '2027-01-10' }
  const run = (src: string) => runFormula(src, (n) => props[n] ?? null, new Date('2027-01-01T00:00:00Z'))
  it('does arithmetic, text and conditions', () => {
    expect(run('prop("Price") * prop("Qty") + 1')).toBe(13)
    expect(run('concat(prop("Name"), " x", prop("Qty"))')).toBe('Tea x3')
    expect(run('if(prop("Done"), "Closed", "Open")')).toBe('Open')
    expect(run('dateBetween(prop("Due"), today())')).toBe(9)
    expect(run('1 / 0')).toBeNull()
  })
  it('returns nothing for a broken formula, and never runs code', () => {
    expect(run('prop("Price") *')).toBeNull()
    expect(run('process.exit(1)')).toBeNull()
    expect(run('constructor("return 1")()')).toBeNull()
  })
})

describe('databases', () => {
  let dbId: string
  let status: any
  let tags: any
  let price: any

  it('builds a database with properties, rows and views', async () => {
    dbId = (await ada.post('/api/pages', { title: 'Tasks', kind: 'database' })).id
    status = await ada.post(`/api/databases/${dbId}/properties`, { name: 'Status', type: 'status' })
    tags = await ada.post(`/api/databases/${dbId}/properties`, { name: 'Tags', type: 'multi_select' })
    price = await ada.post(`/api/databases/${dbId}/properties`, { name: 'Price', type: 'number' })
    await ada.post(`/api/databases/${dbId}/properties`, { name: 'Due', type: 'date' })
    await ada.post(`/api/databases/${dbId}/properties`, { name: 'Double', type: 'formula', formula: 'prop("Price") * 2' })
    expect(status.options.map((o: any) => o.name)).toEqual(['Not started', 'In progress', 'Done'])
    // Values may be given by property name and option name. A new option name is added.
    await ada.post(`/api/databases/${dbId}/rows`, {
      title: 'Write',
      props: { Status: 'Done', Tags: ['urgent', 'docs'], Price: 5, Due: '2027-01-05' },
    })
    await ada.post(`/api/databases/${dbId}/rows`, { title: 'Review', props: { Status: 'In progress', Tags: 'docs', Price: 2 } })
    await ada.post(`/api/databases/${dbId}/rows`, { title: 'Plan' })
    const d = await ada.get(`/api/databases/${dbId}`)
    expect(d.rows).toHaveLength(3)
    expect(d.properties.find((p: any) => p.name === 'Tags').options.map((o: any) => o.name)).toEqual(['urgent', 'docs'])
    const write = d.rows.find((r: any) => r.title === 'Write')
    expect(write.computed[d.properties.find((p: any) => p.name === 'Double').id]).toBe(10)
    expect((await ada.raw('POST', `/api/databases/${dbId}/rows`, { title: 'Bad', props: { Nope: 1 } })).status).toBe(400)
    expect((await ada.raw('POST', `/api/databases/${dbId}/rows`, { title: 'Bad', props: { Price: 'abc' } })).status).toBe(400)
  })

  it('filters, sorts and groups the same way everywhere', async () => {
    const d = await ada.get(`/api/databases/${dbId}`)
    const ctx = { people: d.people }
    const done = d.properties.find((p: any) => p.name === 'Status').options.find((o: any) => o.name === 'Done').id
    const filtered = applyView(
      d.rows,
      { filter: { op: 'and', conditions: [{ propertyId: status.id, operator: 'is_not', value: done }] } },
      d.properties,
      ctx,
    )
    expect(filtered.map((r: any) => r.title).sort()).toEqual(['Plan', 'Review'])
    const sorted = applyView(d.rows, { sorts: [{ propertyId: price.id, direction: 'desc' }] }, d.properties, ctx)
    // Rows with no value go last.
    expect(sorted.map((r: any) => r.title)).toEqual(['Write', 'Review', 'Plan'])
    const groups = groupRows(
      d.rows,
      d.properties.find((p: any) => p.id === status.id),
      ctx,
    )
    expect(groups.map((g) => [g.label, g.rows.length])).toEqual([
      ['Not started', 1],
      ['In progress', 1],
      ['Done', 1],
    ])
    const docs = d.properties.find((p: any) => p.id === tags.id).options.find((o: any) => o.name === 'docs').id
    const tagged = applyView(
      d.rows,
      { filter: { op: 'or', conditions: [{ propertyId: tags.id, operator: 'contains', value: docs }] } },
      d.properties,
      ctx,
    )
    expect(tagged).toHaveLength(2)
  })

  it('keeps values that still fit when a property changes type, and drops removed options', async () => {
    await ada.patch(`/api/databases/${dbId}/properties/${price.id}`, { type: 'text' })
    let d = await ada.get(`/api/databases/${dbId}`)
    expect(d.rows.find((r: any) => r.title === 'Write').props[price.id]).toBe('5')
    await ada.patch(`/api/databases/${dbId}/properties/${price.id}`, { type: 'number' })
    d = await ada.get(`/api/databases/${dbId}`)
    expect(d.rows.find((r: any) => r.title === 'Write').props[price.id]).toBe(5)
    const t = d.properties.find((p: any) => p.id === tags.id)
    await ada.patch(`/api/databases/${dbId}/properties/${tags.id}`, { options: t.options.filter((o: any) => o.name !== 'docs') })
    d = await ada.get(`/api/databases/${dbId}`)
    expect(d.rows.find((r: any) => r.title === 'Review').props[tags.id]).toBeUndefined()
    expect(d.rows.find((r: any) => r.title === 'Write').props[tags.id]).toHaveLength(1)
  })

  it('makes board and calendar views with sensible defaults, and keeps one view', async () => {
    const board = await ada.post(`/api/databases/${dbId}/views`, { name: 'Board', type: 'board' })
    expect(board.config.groupBy).toBe(status.id)
    const cal = await ada.post(`/api/databases/${dbId}/views`, { type: 'calendar' })
    expect(cal.config.dateProperty).toBeTruthy()
    const d = await ada.get(`/api/databases/${dbId}`)
    await ada.del(`/api/views/${d.views[1].id}`)
    await ada.del(`/api/views/${d.views[2].id}`)
    expect((await ada.raw('DELETE', `/api/views/${d.views[0].id}`)).status).toBe(400)
  })

  it('links databases with relations and rollups', async () => {
    const projects = (await ada.post('/api/pages', { title: 'Projects', kind: 'database' })).id
    const rel = await ada.post(`/api/databases/${projects}/properties`, { name: 'Tasks', type: 'relation', relation: { databaseId: dbId } })
    const total = await ada.post(`/api/databases/${projects}/properties`, {
      name: 'Total',
      type: 'rollup',
      rollup: { relationId: rel.id, targetId: price.id, fn: 'sum' },
    })
    await ada.post(`/api/databases/${projects}/rows`, { title: 'Launch', props: { Tasks: ['Write', 'Review'] } })
    const d = await ada.get(`/api/databases/${projects}`)
    expect(d.rows[0].computed[total.id]).toBe(7)
    expect(Object.values(d.rows[0].computed[`${rel.id}:titles`]).sort()).toEqual(['Review', 'Write'])
  })

  it('exports and imports CSV', async () => {
    const csv = await (await ada.raw('GET', `/api/pages/${dbId}/export?format=csv`)).text()
    expect(csv.split('\r\n')[0]).toBe('Name,Status,Tags,Price,Due,Double')
    const res = await ada.raw(
      'POST',
      '/api/import?name=People.csv',
      new TextEncoder().encode('Who,Age,Team\n"Smith, J",41,Red\nLee,29,Blue\nKim,35,Red\nOdo,52,Blue\n'),
      {
        'Content-Type': 'text/csv',
      },
    )
    const { pageIds } = await res.json()
    const d = await ada.get(`/api/databases/${pageIds[0]}`)
    expect(d.properties.map((p: any) => [p.name, p.type])).toEqual([
      ['Who', 'title'],
      ['Age', 'number'],
      ['Team', 'select'],
    ])
    expect(d.rows[0].title).toBe('Smith, J')
  })

  it('reads Notion style dates and tag lists from CSV', async () => {
    const res = await ada.raw(
      'POST',
      '/api/import?name=Posts.csv',
      new TextEncoder().encode(
        'Idea,Publish date,Channel\nIntro,"March 2, 2027","LinkedIn, X"\nTip,"March 5, 2027 → March 8, 2027",LinkedIn\nNote,,\nStory,"April 1, 2027","LinkedIn, X"\n',
      ),
      { 'Content-Type': 'text/csv' },
    )
    const { pageIds } = await res.json()
    const d = await ada.get(`/api/databases/${pageIds[0]}`)
    const [, date, channel] = d.properties
    expect([date.type, channel.type]).toEqual(['date', 'multi_select'])
    expect(d.rows[0].props[date.id]).toEqual({ start: '2027-03-02' })
    expect(d.rows[1].props[date.id]).toEqual({ start: '2027-03-05', end: '2027-03-08' })
    expect(d.rows[2].props[date.id]).toBeUndefined()
    expect(d.rows[0].props[channel.id]).toHaveLength(2)
  })
})
