// Where a click on a link in a page's text goes.

export type LinkTarget =
  // A page of this app, opened without loading the app again.
  | { kind: 'inside'; path: string }
  // Anything else, opened in a new tab.
  | { kind: 'outside'; url: string }

const OPENABLE = new Set(['http:', 'https:', 'mailto:', 'tel:'])

// `origin` is the address of this app, such as https://docs.example.com.
// `share` is the public link's id when the page is read through one: a reader there has no account,
// so a link to /p/... is not opened inside the shared view.
export function linkTarget(href: string | null | undefined, origin: string, share?: string): LinkTarget | null {
  const raw = (href ?? '').trim()
  if (!raw) return null
  let url: URL
  try {
    url = new URL(raw, origin)
  } catch {
    return null
  }
  if (!OPENABLE.has(url.protocol)) return null
  if (url.origin === origin) {
    const inside = share
      ? url.pathname.startsWith(`/s/${share}/`) || url.pathname === `/s/${share}`
      : /^\/p\/[0-9a-f]{24}$/.test(url.pathname)
    if (inside) return { kind: 'inside', path: url.pathname + url.search }
  }
  return { kind: 'outside', url: url.href }
}
