import { describe, expect, it } from 'vitest'
import { linkTarget } from '../shared/links.ts'

const ORIGIN = 'https://docs.example.com'
const ID = '2e2c54480616136df985cf5e'

describe('where a link in a page goes', () => {
  it('opens a page of this app inside the app, from a full or a short address', () => {
    expect(linkTarget(`${ORIGIN}/p/${ID}`, ORIGIN)).toEqual({ kind: 'inside', path: `/p/${ID}` })
    expect(linkTarget(`/p/${ID}`, ORIGIN)).toEqual({ kind: 'inside', path: `/p/${ID}` })
    expect(linkTarget(`/p/${ID}?v=abc`, ORIGIN)).toEqual({ kind: 'inside', path: `/p/${ID}?v=abc` })
  })

  it('opens another site, an email address and a phone number in a new tab', () => {
    expect(linkTarget('https://example.org/a?b=1#c', ORIGIN)).toEqual({ kind: 'outside', url: 'https://example.org/a?b=1#c' })
    expect(linkTarget('mailto:ada@example.org', ORIGIN)).toEqual({ kind: 'outside', url: 'mailto:ada@example.org' })
    expect(linkTarget('tel:+441234567890', ORIGIN)).toEqual({ kind: 'outside', url: 'tel:+441234567890' })
  })

  it('opens other addresses of this app, such as a file, in a new tab', () => {
    expect(linkTarget('/api/files/abc', ORIGIN)).toEqual({ kind: 'outside', url: `${ORIGIN}/api/files/abc` })
    expect(linkTarget(`https://other.example.com/p/${ID}`, ORIGIN)?.kind).toBe('outside')
  })

  it('keeps a reader of a public link inside that link', () => {
    expect(linkTarget(`/s/share1/${ID}`, ORIGIN, 'share1')).toEqual({ kind: 'inside', path: `/s/share1/${ID}` })
    expect(linkTarget(`/p/${ID}`, ORIGIN, 'share1')).toEqual({ kind: 'outside', url: `${ORIGIN}/p/${ID}` })
    expect(linkTarget(`/s/share2/${ID}`, ORIGIN, 'share1')?.kind).toBe('outside')
  })

  it('does not open an address that could run code or is empty', () => {
    expect(linkTarget('javascript:alert(1)', ORIGIN)).toBeNull()
    expect(linkTarget(' JavaScript:alert(1)', ORIGIN)).toBeNull()
    expect(linkTarget('data:text/html,<p>x</p>', ORIGIN)).toBeNull()
    expect(linkTarget('', ORIGIN)).toBeNull()
    expect(linkTarget(null, ORIGIN)).toBeNull()
  })
})
