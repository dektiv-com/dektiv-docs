// Keeps what Markdown cannot carry when a tool changes part of a page.
//
// A tool reads a page as Markdown and sends back a changed piece. Markdown has no form for a comment's
// anchor, text colour, highlight colour, alignment, picture sizes or column widths, so writing the parsed
// Markdown back would drop them from the whole page. Instead three documents are compared:
//   original  the page as it is stored
//   base      the page's Markdown parsed back, before the tool's change
//   next      the changed Markdown parsed back
// Whatever is the same in base and next was not touched by the tool, so it is taken from original.
// Only what differs between base and next comes from next.
import type { JSONContent } from '@tiptap/core'

type Node = JSONContent
type Marks = NonNullable<JSONContent['marks']>

const same = (a: unknown, b: unknown) => a === b || canonical(a) === canonical(b)

// JSON with object keys in order and empty values left out, so two nodes that mean the same compare equal.
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    const keys = Object.keys(o)
      .filter((k) => o[k] != null && !(Array.isArray(o[k]) && !(o[k] as unknown[]).length))
      .sort()
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`
  }
  return JSON.stringify(v ?? null)
}

const INLINE_ATOMS = new Set(['hardBreak', 'pageMention', 'mention'])
const isInline = (n: Node) => n.type === 'text' || INLINE_ATOMS.has(n.type ?? '')

function plainText(n: Node): string {
  if (n.type === 'text') return n.text ?? ''
  if (!n.content) return n.attrs ? canonical(n.attrs) : ''
  return n.content.map(plainText).join('\u0001')
}

// Says whether a block fits the schema. A merged block that does not is given up for what the tool sent.
type Valid = (node: Node) => boolean

export function keepUntouched(original: Node, base: Node, next: Node, valid: Valid): Node {
  return merge(original, base, next, valid)
}

function merge(o: Node, b: Node, n: Node, valid: Valid): Node {
  if (same(b, n)) return o
  if (o.type !== b.type || b.type !== n.type) return n
  const out: Node = { ...n }
  const attrs = mergeAttrs(o.attrs, b.attrs, n.attrs)
  if (attrs) out.attrs = attrs
  else delete out.attrs
  const inline = (c: Node[] | undefined) => !c?.length || c.every(isInline)
  if (inline(o.content) && inline(b.content) && inline(n.content)) {
    if (n.content?.length) out.content = mergeInline(o.content ?? [], b.content ?? [], n.content)
  } else {
    const content = mergeChildren(o.content ?? [], b.content ?? [], n.content ?? [], valid)
    if (content.length) out.content = content
    else delete out.content
  }
  return valid(out) ? out : n
}

// An attribute the tool did not change keeps its stored value.
function mergeAttrs(o: Node['attrs'], b: Node['attrs'], n: Node['attrs']): Node['attrs'] {
  if (!o && !n) return undefined
  const out: Record<string, unknown> = {}
  for (const k of new Set([...Object.keys(o ?? {}), ...Object.keys(n ?? {})])) {
    const v = same(b?.[k], n?.[k]) ? o?.[k] : n?.[k]
    if (v !== undefined) out[k] = v
  }
  return out
}

// Pairs of indexes [i, j] where a[i] matches b[j], in order, as many as possible.
function lcs<A, B>(a: A[], b: B[], eq: (x: A, y: B) => boolean): Array<[number, number]> {
  let start = 0
  while (start < a.length && start < b.length && eq(a[start], b[start])) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && eq(a[endA - 1], b[endB - 1])) {
    endA--
    endB--
  }
  const pairs: Array<[number, number]> = []
  for (let i = 0; i < start; i++) pairs.push([i, i])
  const h = endA - start
  const w = endB - start
  if (h && w) {
    const t: number[][] = Array.from({ length: h + 1 }, () => new Array<number>(w + 1).fill(0))
    for (let i = h - 1; i >= 0; i--)
      for (let j = w - 1; j >= 0; j--) t[i][j] = eq(a[start + i], b[start + j]) ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1])
    let i = 0
    let j = 0
    while (i < h && j < w) {
      if (eq(a[start + i], b[start + j])) pairs.push([start + i++, start + j++])
      else if (t[i + 1][j] >= t[i][j + 1]) i++
      else j++
    }
  }
  for (let k = 0; endA + k < a.length; k++) pairs.push([endA + k, endB + k])
  return pairs
}

// How alike two blocks of one type are, from 0 to 1, by the text they share at the start and the end.
function likeness(b: Node, n: Node): number {
  if (b.type !== n.type) return 0
  const x = plainText(b)
  const y = plainText(n)
  const longest = Math.max(x.length, y.length)
  if (!longest) return 1
  let p = 0
  while (p < x.length && p < y.length && x[p] === y[p]) p++
  let s = 0
  while (s < x.length - p && s < y.length - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++
  return (p + s) / longest
}

// Which changed block in next continues which block in base. A lone block of the same type always
// pairs. Otherwise blocks pair, in order, when enough of their text is the same.
function pairChanged(bs: Node[], ns: Node[]): Array<[number, number]> {
  if (bs.length === 1 && ns.length === 1) return bs[0].type === ns[0].type ? [[0, 0]] : []
  const score = (i: number, j: number) => {
    const s = likeness(bs[i], ns[j])
    return s >= 0.3 ? s : 0
  }
  const t: number[][] = Array.from({ length: bs.length + 1 }, () => new Array<number>(ns.length + 1).fill(0))
  for (let i = bs.length - 1; i >= 0; i--)
    for (let j = ns.length - 1; j >= 0; j--) {
      const s = score(i, j)
      t[i][j] = Math.max(t[i + 1][j], t[i][j + 1], s ? s + t[i + 1][j + 1] : 0)
    }
  const pairs: Array<[number, number]> = []
  let i = 0
  let j = 0
  while (i < bs.length && j < ns.length) {
    const s = score(i, j)
    if (s && t[i][j] === s + t[i + 1][j + 1]) pairs.push([i++, j++])
    else if (t[i + 1][j] >= t[i][j + 1]) i++
    else j++
  }
  return pairs
}

// How the stored blocks and the blocks of their Markdown round trip line up. Normally one to one. Where
// Markdown changed the shape (two lists side by side read back as one, an empty last paragraph is not read
// back at all), the blocks between two that do line up form a group with any number on each side.
interface Segment {
  os: Node[]
  bs: number[]
  pair: boolean
}

function align(os: Node[], bs: Node[]): Segment[] {
  if (os.length === bs.length && os.every((o, i) => o.type === bs[i].type)) return os.map((o, i) => ({ os: [o], bs: [i], pair: true }))
  const key = (n: Node) => `${n.type} ${plainText(n).trim()}`
  const anchors = lcs(os.map(key), bs.map(key), (x, y) => x === y)
  const out: Segment[] = []
  let fromO = 0
  let fromB = 0
  for (const [oi, bi] of [...anchors, [os.length, bs.length] as [number, number]]) {
    const go = os.slice(fromO, oi)
    const gb = Array.from({ length: bi - fromB }, (_, k) => fromB + k)
    if (go.length === gb.length && go.every((o, k) => o.type === bs[gb[k]].type))
      go.forEach((o, k) => out.push({ os: [o], bs: [gb[k]], pair: true }))
    else if (go.length || gb.length) out.push({ os: go, bs: gb, pair: false })
    if (oi < os.length) out.push({ os: [os[oi]], bs: [bi], pair: true })
    fromO = oi + 1
    fromB = bi + 1
  }
  return out
}

// The stored blocks with the tool's change applied to them: a block the tool left alone stays as stored,
// a block it changed is merged with what it sent, and blocks it added or removed are added or removed.
function mergeChildren(os: Node[], bs: Node[], ns: Node[], valid: Valid): Node[] {
  const segments = align(os, bs)
  const segmentOf = new Map<number, Segment>()
  for (const s of segments) for (const b of s.bs) segmentOf.set(b, s)

  // Blocks that are the same before and after the tool's change.
  const keptAt = new Map<number, number>()
  const kept = lcs(bs.map(canonical), ns.map(canonical), (x, y) => x === y)
  for (const [bi, ni] of kept) keptAt.set(bi, ni)

  // Between two of those: the blocks the tool changed, added or removed.
  const changed = new Map<number, Node>()
  let fromB = 0
  let fromN = 0
  for (const [bi, ni] of [...kept, [bs.length, ns.length] as [number, number]]) {
    for (const [i, j] of pairChanged(bs.slice(fromB, bi), ns.slice(fromN, ni))) {
      const s = segmentOf.get(fromB + i)!
      if (s.pair) changed.set(fromN + j, merge(s.os[0], bs[fromB + i], ns[fromN + j], valid))
    }
    fromB = bi + 1
    fromN = ni + 1
  }

  const out: Node[] = []
  let next = 0
  const flush = (until: number) => {
    for (; next < until; next++) out.push(changed.get(next) ?? ns[next])
  }
  for (const s of segments) {
    // Stored blocks Markdown did not show the tool, such as an empty last paragraph, stay where they are.
    if (!s.bs.length) out.push(...s.os)
    // Untouched: every block of the segment is still there, side by side.
    else if (s.bs.every((b, k) => keptAt.has(b) && (k === 0 || keptAt.get(b) === keptAt.get(s.bs[k - 1])! + 1))) {
      flush(keptAt.get(s.bs[0])!)
      out.push(...s.os)
      next = keptAt.get(s.bs[s.bs.length - 1])! + 1
    }
    // Otherwise what the tool sent for it is written by the next flush.
  }
  flush(ns.length)
  return out
}

// One character of text, or one inline node such as a mention, with its marks.
interface Unit {
  key: string
  node: Node | null
  marks: Marks
}

function units(content: Node[]): Unit[] {
  const out: Unit[] = []
  for (const n of content) {
    const marks = n.marks ?? []
    if (n.type === 'text') for (const ch of n.text ?? '') out.push({ key: ch, node: null, marks })
    else {
      const { marks: _marks, ...rest } = n
      out.push({ key: `\u0000${canonical(rest)}`, node: rest, marks })
    }
  }
  return out
}

const ofType = (marks: Marks, type: string) => marks.filter((m) => m.type === type)

// A mark the tool did not change keeps its stored value, type by type. So bold added by the tool
// arrives, and a comment or colour on the same letters stays.
function mergeMarks(o: Marks, b: Marks, n: Marks): Marks {
  const out: Marks = []
  for (const type of new Set([...o, ...n].map((m) => m.type)))
    out.push(...(same(ofType(b, type), ofType(n, type)) ? ofType(o, type) : ofType(n, type)))
  return out
}

// How many units two runs share at the start, and at the end of what is left.
function sharedEnds(a: Unit[], b: Unit[]): [number, number] {
  let p = 0
  while (p < a.length && p < b.length && a[p].key === b[p].key) p++
  let s = 0
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s].key === b[b.length - 1 - s].key) s++
  return [p, s]
}

function mergeInline(os: Node[], bs: Node[], ns: Node[]): Node[] {
  const O = units(os)
  const B = units(bs)
  const N = units(ns)
  // Where the stored text and its Markdown round trip are the same letters, from the start and from the end.
  const [op, os_] = sharedEnds(O, B)
  const toO = (i: number) => (i < op ? i : i >= B.length - os_ ? O.length - (B.length - i) : -1)
  const [p, s] = sharedEnds(B, N)
  const merged: Unit[] = N.map((u, j) => {
    const i = j < p ? j : j >= N.length - s ? B.length - (N.length - j) : -1
    const k = i < 0 ? -1 : toO(i)
    return k < 0 ? u : { ...u, marks: mergeMarks(O[k].marks, B[i].marks, u.marks) }
  })
  // New letters put inside a commented or coloured run take what the letters on both sides share, as typing
  // there would. A highlight is only given its colour back: Markdown can say whether new text is highlighted.
  const edge = (i: number) => (i >= 0 && i < B.length && toO(i) >= 0 ? O[toO(i)].marks : [])
  const before = p > 0 ? edge(p - 1) : []
  const after = s > 0 ? edge(B.length - s) : []
  const shared = before.filter((m) => CARRIED.has(m.type) && after.some((x) => same(x, m)))
  if (shared.length)
    for (let j = p; j < N.length - s; j++) {
      let marks = merged[j].marks
      for (const m of shared) {
        if (m.type === 'comment') {
          if (!marks.some((x) => same(x, m))) marks = [...marks, m]
        } else if (m.type === 'textStyle' || marks.some((x) => x.type === m.type)) marks = [...marks.filter((x) => x.type !== m.type), m]
      }
      merged[j] = { ...merged[j], marks }
    }
  const out: Node[] = []
  for (const u of merged) {
    const last = out[out.length - 1]
    if (!u.node && last?.type === 'text' && same(last.marks ?? [], u.marks)) last.text += u.key
    else {
      const node: Node = u.node ? { ...u.node } : { type: 'text', text: u.key }
      if (u.marks.length) node.marks = u.marks
      out.push(node)
    }
  }
  return out
}

// The marks Markdown cannot carry in full.
const CARRIED = new Set(['comment', 'textStyle', 'highlight'])
