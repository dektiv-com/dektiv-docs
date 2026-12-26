// A small formula language for database formula properties.
// It is parsed and evaluated here and never handed to eval.
//
//   prop("Price") * prop("Quantity")
//   if(prop("Done"), "Closed", "Open")
//   concat(prop("First"), " ", prop("Last"))
//
// Values are numbers, strings, booleans, or null. Dates are ISO strings.

type Token = { t: 'num'; v: number } | { t: 'str'; v: string } | { t: 'id'; v: string } | { t: 'op'; v: string }

export type FormulaValue = number | string | boolean | null

type Ast =
  | { k: 'lit'; v: FormulaValue }
  | { k: 'call'; name: string; args: Ast[] }
  | { k: 'bin'; op: string; l: Ast; r: Ast }
  | { k: 'un'; op: string; x: Ast }

function tokenize(src: string): Token[] {
  const out: Token[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (/\s/.test(c)) {
      i++
    } else if (/[0-9.]/.test(c)) {
      let j = i
      while (j < src.length && /[0-9.]/.test(src[j])) j++
      out.push({ t: 'num', v: Number(src.slice(i, j)) })
      i = j
    } else if (c === '"' || c === "'") {
      let j = i + 1
      let s = ''
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\' && j + 1 < src.length) j++
        s += src[j++]
      }
      if (j >= src.length) throw new Error('A text value is missing its closing quote')
      out.push({ t: 'str', v: s })
      i = j + 1
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++
      out.push({ t: 'id', v: src.slice(i, j) })
      i = j
    } else {
      const two = src.slice(i, i + 2)
      if (['==', '!=', '>=', '<=', '&&', '||'].includes(two)) {
        out.push({ t: 'op', v: two })
        i += 2
      } else if ('+-*/%(),<>!'.includes(c)) {
        out.push({ t: 'op', v: c })
        i++
      } else {
        throw new Error(`Unexpected character ${c}`)
      }
    }
  }
  return out
}

const PRECEDENCE: Record<string, number> = {
  '||': 1,
  '&&': 2,
  '==': 3,
  '!=': 3,
  '<': 4,
  '>': 4,
  '<=': 4,
  '>=': 4,
  '+': 5,
  '-': 5,
  '*': 6,
  '/': 6,
  '%': 6,
}

export function parseFormula(src: string): Ast {
  const tokens = tokenize(src)
  let pos = 0
  const peek = () => tokens[pos]
  const isOp = (v: string) => peek()?.t === 'op' && peek().v === v
  const expect = (v: string) => {
    if (!isOp(v)) throw new Error(`Expected ${v}`)
    pos++
  }
  function primary(): Ast {
    const tok = tokens[pos++]
    if (!tok) throw new Error('The formula ends too early')
    if (tok.t === 'num') return { k: 'lit', v: tok.v }
    if (tok.t === 'str') return { k: 'lit', v: tok.v }
    if (tok.t === 'op' && tok.v === '(') {
      const e = expr(0)
      expect(')')
      return e
    }
    if (tok.t === 'op' && (tok.v === '-' || tok.v === '!')) return { k: 'un', op: tok.v, x: primary() }
    if (tok.t === 'id') {
      if (tok.v === 'true') return { k: 'lit', v: true }
      if (tok.v === 'false') return { k: 'lit', v: false }
      if (!isOp('(')) throw new Error(`${tok.v} needs brackets, for example ${tok.v}()`)
      pos++
      const args: Ast[] = []
      if (!isOp(')')) {
        do {
          args.push(expr(0))
        } while (isOp(',') && ++pos)
      }
      expect(')')
      return { k: 'call', name: tok.v, args }
    }
    throw new Error(`Unexpected ${tok.v}`)
  }
  function expr(min: number): Ast {
    let left = primary()
    for (;;) {
      const tok = peek()
      if (!tok || tok.t !== 'op') break
      const prec = PRECEDENCE[tok.v]
      if (prec === undefined || prec < min) break
      pos++
      const right = expr(prec + 1)
      left = { k: 'bin', op: tok.v, l: left, r: right }
    }
    return left
  }
  const ast = expr(0)
  if (pos < tokens.length) throw new Error('The formula has something extra at the end')
  return ast
}

const num = (v: FormulaValue): number => (typeof v === 'number' ? v : typeof v === 'boolean' ? Number(v) : Number(v) || 0)
const str = (v: FormulaValue): string => (v == null ? '' : String(v))
const truthy = (v: FormulaValue): boolean => !(v == null || v === false || v === '' || v === 0)

function daysBetween(a: string, b: string): number {
  const ms = Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))
  return Math.round(ms / 86400000)
}

export function evaluate(ast: Ast, prop: (name: string) => FormulaValue, now = new Date()): FormulaValue {
  const ev = (a: Ast): FormulaValue => {
    switch (a.k) {
      case 'lit':
        return a.v
      case 'un':
        return a.op === '-' ? -num(ev(a.x)) : !truthy(ev(a.x))
      case 'bin': {
        if (a.op === '&&') return truthy(ev(a.l)) && truthy(ev(a.r))
        if (a.op === '||') return truthy(ev(a.l)) || truthy(ev(a.r))
        const l = ev(a.l)
        const r = ev(a.r)
        switch (a.op) {
          case '+':
            return typeof l === 'string' || typeof r === 'string' ? str(l) + str(r) : num(l) + num(r)
          case '-':
            return num(l) - num(r)
          case '*':
            return num(l) * num(r)
          case '/':
            return num(r) === 0 ? null : num(l) / num(r)
          case '%':
            return num(r) === 0 ? null : num(l) % num(r)
          case '==':
            return l === r
          case '!=':
            return l !== r
          case '<':
            return (l as number) < (r as number)
          case '>':
            return (l as number) > (r as number)
          case '<=':
            return (l as number) <= (r as number)
          case '>=':
            return (l as number) >= (r as number)
        }
        return null
      }
      case 'call': {
        const arg = (i: number) => (a.args[i] ? ev(a.args[i]) : null)
        switch (a.name) {
          case 'prop':
            return prop(str(arg(0)))
          case 'if':
            return truthy(arg(0)) ? arg(1) : arg(2)
          case 'concat':
            return a.args.map((x) => str(ev(x))).join('')
          case 'length':
            return str(arg(0)).length
          case 'lower':
            return str(arg(0)).toLowerCase()
          case 'upper':
            return str(arg(0)).toUpperCase()
          case 'contains':
            return str(arg(0))
              .toLowerCase()
              .includes(str(arg(1)).toLowerCase())
          case 'empty':
            return !truthy(arg(0))
          case 'not':
            return !truthy(arg(0))
          case 'and':
            return a.args.every((x) => truthy(ev(x)))
          case 'or':
            return a.args.some((x) => truthy(ev(x)))
          case 'round': {
            const places = a.args[1] ? num(arg(1)) : 0
            const f = 10 ** places
            return Math.round(num(arg(0)) * f) / f
          }
          case 'floor':
            return Math.floor(num(arg(0)))
          case 'ceil':
            return Math.ceil(num(arg(0)))
          case 'abs':
            return Math.abs(num(arg(0)))
          case 'min':
            return Math.min(...a.args.map((x) => num(ev(x))))
          case 'max':
            return Math.max(...a.args.map((x) => num(ev(x))))
          case 'toNumber':
            return num(arg(0))
          case 'format':
            return str(arg(0))
          case 'now':
            return now.toISOString()
          case 'today':
            return now.toISOString().slice(0, 10)
          case 'dateBetween': {
            const x = arg(0)
            const y = arg(1)
            if (!x || !y) return null
            return daysBetween(str(x), str(y))
          }
          case 'dateAdd': {
            const x = arg(0)
            if (!x) return null
            const d = new Date(`${str(x).slice(0, 10)}T00:00:00Z`)
            d.setUTCDate(d.getUTCDate() + num(arg(1)))
            return d.toISOString().slice(0, 10)
          }
          default:
            throw new Error(`There is no function called ${a.name}`)
        }
      }
    }
  }
  return ev(ast)
}

export function runFormula(src: string, prop: (name: string) => FormulaValue, now = new Date()): FormulaValue {
  try {
    const v = evaluate(parseFormula(src), prop, now)
    if (typeof v === 'number' && !Number.isFinite(v)) return null
    return v
  } catch {
    return null
  }
}

// Returns a message when the formula cannot be read, or null when it is fine.
export function formulaError(src: string): string | null {
  try {
    parseFormula(src)
    return null
  } catch (e) {
    return (e as Error).message
  }
}
