// What a page keeps when it goes to Markdown and back, and what a tool's partial edit keeps.
// These tests need no database.
import type { JSONContent } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { changeContent, docToMarkdown, markdownToDoc, schema } from '../server/content.ts'

type Mark = NonNullable<JSONContent['marks']>[number]
const t = (text: string, ...marks: Mark[]): JSONContent => ({ type: 'text', text, ...(marks.length ? { marks } : {}) })
const p = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content })
const doc = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content })
const id = (c: string) => c.repeat(24)
// The same document with every default filled in, so two documents that mean the same compare equal.
const full = (d: JSONContent) => schema.nodeFromJSON(d).toJSON()
const roundTrip = (d: JSONContent) => full(markdownToDoc(docToMarkdown(d)))

const comment: Mark = { type: 'comment', attrs: { threadId: id('c') } }
const red: Mark = { type: 'textStyle', attrs: { color: '#b91c1c' } }
const yellow: Mark = { type: 'highlight', attrs: { color: '#fde68a' } }
const cell = (type: string, text: string, attrs?: Record<string, unknown>): JSONContent => ({
  type,
  ...(attrs ? { attrs } : {}),
  content: [p(t(text))],
})

// One entry for every block and mark of the schema. survives says whether Markdown carries it in full.
const CASES: Array<{ name: string; covers: string[]; node: JSONContent; survives: boolean }> = [
  { name: 'paragraph', covers: ['paragraph', 'text', 'doc'], node: p(t('Plain words.')), survives: true },
  { name: 'heading', covers: ['heading'], node: { type: 'heading', attrs: { level: 2 }, content: [t('Plan')] }, survives: true },
  { name: 'bold', covers: ['bold'], node: p(t('a '), t('b', { type: 'bold' }), t(' c')), survives: true },
  { name: 'italic', covers: ['italic'], node: p(t('a '), t('b', { type: 'italic' }), t(' c')), survives: true },
  { name: 'strike', covers: ['strike'], node: p(t('a '), t('b', { type: 'strike' }), t(' c')), survives: true },
  { name: 'underline', covers: ['underline'], node: p(t('a '), t('b', { type: 'underline' }), t(' c')), survives: true },
  { name: 'inline code', covers: ['code'], node: p(t('a '), t('b', { type: 'code' }), t(' c')), survives: true },
  {
    name: 'link',
    covers: ['link'],
    node: p(t('a '), t('b', { type: 'link', attrs: { href: 'https://example.com/' } }), t(' c')),
    survives: true,
  },
  { name: 'highlight without a colour', covers: ['highlight'], node: p(t('a '), t('b', { type: 'highlight' }), t(' c')), survives: true },
  { name: 'highlight colour', covers: ['highlight'], node: p(t('a '), t('b', yellow), t(' c')), survives: false },
  { name: 'text colour', covers: ['textStyle'], node: p(t('a '), t('b', red), t(' c')), survives: false },
  { name: 'comment mark', covers: ['comment'], node: p(t('a '), t('b', comment), t(' c')), survives: false },
  {
    name: 'aligned paragraph',
    covers: ['paragraph'],
    node: { type: 'paragraph', attrs: { textAlign: 'center' }, content: [t('Middle')] },
    survives: false,
  },
  {
    name: 'aligned heading',
    covers: ['heading'],
    node: { type: 'heading', attrs: { level: 2, textAlign: 'right' }, content: [t('Right')] },
    survives: false,
  },
  {
    name: 'bullet list',
    covers: ['bulletList', 'listItem'],
    node: {
      type: 'bulletList',
      content: [
        { type: 'listItem', content: [p(t('one'))] },
        { type: 'listItem', content: [p(t('two'))] },
      ],
    },
    survives: true,
  },
  {
    name: 'numbered list',
    covers: ['orderedList'],
    node: { type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [p(t('three'))] }] },
    survives: true,
  },
  {
    name: 'task list',
    covers: ['taskList', 'taskItem'],
    node: {
      type: 'taskList',
      content: [
        { type: 'taskItem', attrs: { checked: true }, content: [p(t('done'))] },
        { type: 'taskItem', attrs: { checked: false }, content: [p(t('to do'))] },
      ],
    },
    survives: true,
  },
  { name: 'quote', covers: ['blockquote'], node: { type: 'blockquote', content: [p(t('Said once.'))] }, survives: true },
  {
    name: 'code block',
    covers: ['codeBlock'],
    node: { type: 'codeBlock', attrs: { language: 'ts' }, content: [t('const a = 1')] },
    survives: true,
  },
  { name: 'divider', covers: ['horizontalRule'], node: { type: 'horizontalRule' }, survives: true },
  { name: 'line break', covers: ['hardBreak'], node: p(t('a'), { type: 'hardBreak' }, t('b')), survives: true },
  {
    name: 'picture',
    covers: ['image'],
    node: { type: 'image', attrs: { src: 'https://example.com/a.png', alt: 'A chart', title: 'Chart' } },
    survives: true,
  },
  {
    name: 'picture size',
    covers: ['image'],
    node: { type: 'image', attrs: { src: 'https://example.com/a.png', alt: 'A chart', width: 200, height: 100 } },
    survives: false,
  },
  {
    name: 'table',
    covers: ['table', 'tableRow', 'tableHeader', 'tableCell'],
    node: {
      type: 'table',
      content: [
        { type: 'tableRow', content: [cell('tableHeader', 'Name'), cell('tableHeader', 'Role')] },
        { type: 'tableRow', content: [cell('tableCell', 'Ada'), cell('tableCell', 'Owner')] },
      ],
    },
    survives: true,
  },
  {
    name: 'table column width',
    covers: ['table'],
    node: {
      type: 'table',
      content: [
        { type: 'tableRow', content: [cell('tableHeader', 'Name', { colwidth: [240] })] },
        { type: 'tableRow', content: [cell('tableCell', 'Ada', { colwidth: [240] })] },
      ],
    },
    survives: false,
  },
  {
    name: 'callout',
    covers: ['callout'],
    node: { type: 'callout', attrs: { icon: '⚠️', tone: 'warning' }, content: [p(t('Careful.'))] },
    survives: true,
  },
  {
    name: 'columns',
    covers: ['columns', 'column'],
    node: {
      type: 'columns',
      content: [
        { type: 'column', content: [p(t('Left'))] },
        { type: 'column', content: [p(t('Right'))] },
      ],
    },
    survives: true,
  },
  {
    name: 'toggle',
    covers: ['details', 'detailsSummary', 'detailsContent'],
    node: {
      type: 'details',
      attrs: { open: true },
      content: [
        { type: 'detailsSummary', content: [t('More')] },
        { type: 'detailsContent', content: [p(t('Inside.'))] },
      ],
    },
    survives: true,
  },
  {
    name: 'database block',
    covers: ['databaseBlock'],
    node: { type: 'databaseBlock', attrs: { databaseId: id('a'), viewId: id('b') } },
    survives: true,
  },
  { name: 'sub page block', covers: ['pageBlock'], node: { type: 'pageBlock', attrs: { pageId: id('a') } }, survives: true },
  {
    name: 'file block',
    covers: ['fileBlock'],
    node: { type: 'fileBlock', attrs: { fileId: id('a'), name: 'plan v2.pdf', size: '1234' } },
    survives: true,
  },
  {
    name: 'embed block',
    covers: ['embedBlock'],
    node: { type: 'embedBlock', attrs: { url: 'https://example.com/v?x=1&y=2' } },
    survives: true,
  },
  { name: 'table of contents', covers: ['tocBlock'], node: { type: 'tocBlock' }, survives: true },
  {
    name: 'page mention',
    covers: ['pageMention'],
    node: p(t('See '), { type: 'pageMention', attrs: { pageId: id('a'), label: 'Road map' } }, t(' first.')),
    survives: true,
  },
  {
    name: 'person mention',
    covers: ['mention'],
    node: p(t('Ask '), { type: 'mention', attrs: { id: id('d'), label: 'Ben Member' } }, t(' today.')),
    survives: true,
  },
]

describe('Markdown round trip', () => {
  for (const c of CASES)
    it(`${c.survives ? 'keeps' : 'loses'} ${c.name}`, () => {
      const before = full(doc(c.node))
      if (c.survives) expect(roundTrip(doc(c.node))).toEqual(before)
      // The losses are listed in the README. When one of these starts to survive, move it and update the list.
      else expect(roundTrip(doc(c.node))).not.toEqual(before)
    })

  it('has a case for every block and mark of the schema', () => {
    const covered = new Set(CASES.flatMap((c) => c.covers))
    const names = [...Object.keys(schema.nodes), ...Object.keys(schema.marks)]
    expect(names.filter((n) => !covered.has(n))).toEqual([])
  })
})

describe('a partial edit', () => {
  // A page that holds everything Markdown loses, away from where the edits below land.
  const lossy = [
    p(t('The launch is '), t('planned for March', comment), t('.')),
    p(t('Budget is '), t('over', red), t(' and '), t('needs a look', yellow), t('.')),
    { type: 'paragraph', attrs: { textAlign: 'center' }, content: [t('Centred line')] },
    { type: 'heading', attrs: { level: 2, textAlign: 'right' }, content: [t('Right heading')] },
    { type: 'image', attrs: { src: 'https://example.com/a.png', alt: 'A chart', width: 200, height: 100 } },
    {
      type: 'table',
      content: [
        { type: 'tableRow', content: [cell('tableHeader', 'Name', { colwidth: [240] })] },
        { type: 'tableRow', content: [cell('tableCell', 'Ada', { colwidth: [240] })] },
      ],
    },
  ] satisfies JSONContent[]
  const page = doc(...lossy, p(t('Notes go here.')))

  it('keeps every other block exactly when Markdown is appended', () => {
    const out = full(changeContent(page, { append: 'Added by a tool.' }))
    expect(out.content.slice(0, lossy.length)).toEqual(full(doc(...lossy)).content)
    expect(out.content.at(-1)).toEqual(full(doc(p(t('Added by a tool.')))).content[0])
    expect(out.content).toHaveLength(lossy.length + 2)
  })

  it('keeps every other block exactly when a piece is replaced', () => {
    const out = full(changeContent(page, { edits: [{ old_text: 'Notes go here.', new_text: 'Notes go **here**.\n\nAnd here.' }] }))
    expect(out.content.slice(0, lossy.length)).toEqual(full(doc(...lossy)).content)
    expect(docToMarkdown(out)).toContain('Notes go **here**.\n\nAnd here.')
  })

  it('keeps a comment, colours and alignment in the paragraph it edits', () => {
    const one = doc({
      type: 'paragraph',
      attrs: { textAlign: 'center' },
      content: [t('The launch is '), t('planned for March', comment), t(' and the budget is '), t('over', red), t('.')],
    })
    const out = full(changeContent(one, { edits: [{ old_text: 'the budget', new_text: 'the **whole** budget' }] }))
    expect(out).toEqual(
      full(
        doc({
          type: 'paragraph',
          attrs: { textAlign: 'center' },
          content: [
            t('The launch is '),
            t('planned for March', comment),
            t(' and the '),
            t('whole', { type: 'bold' }),
            t(' budget is '),
            t('over', red),
            t('.'),
          ],
        }),
      ),
    )
  })

  it('keeps a comment on text that the edit makes bold or adds words inside', () => {
    const one = doc(p(t('The launch is '), t('planned for March', comment), t('.')))
    const bold = full(changeContent(one, { edits: [{ old_text: 'planned for March', new_text: '**planned for March**' }] }))
    expect(bold).toEqual(full(doc(p(t('The launch is '), t('planned for March', { type: 'bold' }, comment), t('.')))))
    const inside = full(changeContent(one, { edits: [{ old_text: 'planned for', new_text: 'planned for late' }] }))
    expect(inside).toEqual(full(doc(p(t('The launch is '), t('planned for late March', comment), t('.')))))
  })

  it('drops the comment mark only from the words the edit replaces', () => {
    const one = doc(p(t('The launch is '), t('planned for March', comment), t('.')), p(t('Other '), t('words', comment), t('.')))
    const out = full(changeContent(one, { edits: [{ old_text: 'planned for March', new_text: 'set for April' }] }))
    expect(out).toEqual(full(doc(p(t('The launch is set for April.')), p(t('Other '), t('words', comment), t('.')))))
  })

  it('keeps comments in the list items and callout paragraphs the edit does not touch', () => {
    const item = (...c: JSONContent[]): JSONContent => ({ type: 'listItem', content: [p(...c)] })
    const one = doc(
      {
        type: 'bulletList',
        content: [item(t('first '), t('point', comment)), item(t('second point')), item(t('third '), t('point', red))],
      },
      {
        type: 'callout',
        attrs: { icon: '💡', tone: 'neutral' },
        content: [p(t('Keep '), t('this', yellow), t('.')), p(t('Change this.'))],
      },
    )
    const out = full(
      changeContent(one, {
        edits: [
          { old_text: '- second point', new_text: '- second point, now longer\n- a new point' },
          { old_text: 'Change this.', new_text: 'Changed.' },
        ],
      }),
    )
    expect(out).toEqual(
      full(
        doc(
          {
            type: 'bulletList',
            content: [
              item(t('first '), t('point', comment)),
              item(t('second point, now longer')),
              item(t('a new point')),
              item(t('third '), t('point', red)),
            ],
          },
          {
            type: 'callout',
            attrs: { icon: '💡', tone: 'neutral' },
            content: [p(t('Keep '), t('this', yellow), t('.')), p(t('Changed.'))],
          },
        ),
      ),
    )
  })

  it('keeps the rest when a block is removed or one is put in the middle', () => {
    const removed = full(changeContent(page, { edits: [{ old_text: '\n\nCentred line', new_text: '' }] }))
    expect(removed.content).toEqual(full(doc(...lossy.filter((_, i) => i !== 2), p(t('Notes go here.')))).content)
    const added = full(changeContent(page, { edits: [{ old_text: 'Centred line', new_text: 'Centred line\n\nA new line' }] }))
    expect(added.content).toEqual(full(doc(...lossy.slice(0, 3), p(t('A new line')), ...lossy.slice(3), p(t('Notes go here.')))).content)
  })

  it('lets the tool change what it names: a new link target, a ticked task', () => {
    const one = doc(p(t('Read '), t('the guide', { type: 'link', attrs: { href: 'https://example.com/old' } }, comment), t('.')), {
      type: 'taskList',
      content: [{ type: 'taskItem', attrs: { checked: false }, content: [p(t('ship '), t('it', red))] }],
    })
    const out = full(
      changeContent(one, {
        edits: [
          { old_text: 'https://example.com/old', new_text: 'https://example.com/new' },
          { old_text: '- [ ] ship', new_text: '- [x] ship' },
        ],
      }),
    )
    expect(out).toEqual(
      full(
        doc(p(t('Read '), t('the guide', { type: 'link', attrs: { href: 'https://example.com/new' } }, comment), t('.')), {
          type: 'taskList',
          content: [{ type: 'taskItem', attrs: { checked: true }, content: [p(t('ship '), t('it', red))] }],
        }),
      ),
    )
  })

  it('keeps the stored blocks where Markdown reads the page back in another shape', () => {
    const list = (...c: JSONContent[]): JSONContent => ({ type: 'bulletList', content: [{ type: 'listItem', content: [p(...c)] }] })
    // Two lists side by side read back as one list, and empty paragraphs are not all read back.
    const blocks = [
      p(t('Opening '), t('words', comment), t('.')),
      { type: 'paragraph' },
      { type: 'paragraph' },
      list(t('first', comment)),
      list(t('second', red)),
      { type: 'codeBlock', attrs: { language: null }, content: [t('x = 1')] },
      p(t('Closing '), t('words', yellow), t('.')),
      { type: 'paragraph' },
    ] satisfies JSONContent[]
    const one = doc(...blocks)
    const appended = full(changeContent(one, { append: 'Added by a tool.' }))
    expect(appended.content).toEqual(full(doc(...blocks, p(t('Added by a tool.')))).content)
    const edited = full(changeContent(one, { edits: [{ old_text: 'x = 1', new_text: 'x = 2' }] }))
    const code = { type: 'codeBlock', attrs: { language: null }, content: [t('x = 2')] }
    expect(edited.content).toEqual(full(doc(...blocks.slice(0, 5), code, ...blocks.slice(6))).content)
  })

  it('still drops them when the whole page is replaced', () => {
    const out = full(changeContent(page, { markdown: docToMarkdown(page) }))
    expect(JSON.stringify(out)).not.toContain('"comment"')
    expect(JSON.stringify(out)).not.toContain('center')
  })

  it('refuses an old_text that is missing or appears twice', () => {
    expect(() => changeContent(page, { edits: [{ old_text: 'not there', new_text: 'x' }] })).toThrow(/exactly once/)
    expect(() => changeContent(page, { edits: [{ old_text: 'is', new_text: 'x' }] })).toThrow(/exactly once/)
  })
})
