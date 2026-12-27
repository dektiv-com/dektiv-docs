// Calls to the server, and the stream of change notices that keeps open tabs in step.
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    // Not JSON: the server or a proxy sent something else.
  }
  if (!res.ok) throw new ApiError(res.status, data?.error ?? 'The server could not be reached. Try again.')
  return data as T
}

export const get = <T = any>(path: string) => api<T>('GET', path)
export const post = <T = any>(path: string, body: unknown = {}) => api<T>('POST', path, body)
export const patch = <T = any>(path: string, body: unknown = {}) => api<T>('PATCH', path, body)
export const put = <T = any>(path: string, body: unknown = {}) => api<T>('PUT', path, body)
export const del = <T = any>(path: string) => api<T>('DELETE', path)

export async function upload(file: File, pageId?: string): Promise<{ id: string; name: string; size: number; url: string }> {
  const q = new URLSearchParams({ name: file.name })
  if (pageId) q.set('pageId', pageId)
  const res = await fetch(`/api/files?${q}`, {
    method: 'POST',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new ApiError(res.status, data?.error ?? 'The upload failed.')
  return data
}

export interface ChangeEvent {
  type: 'tree' | 'page' | 'database' | 'comments' | 'members' | 'workspaces' | 'hello'
  id?: string
}

type Listener = (e: ChangeEvent) => void
const listeners = new Set<Listener>()
let source: EventSource | null = null

export function startEvents() {
  if (source) return
  source = new EventSource('/api/events')
  source.onmessage = (m) => {
    const e = JSON.parse(m.data) as ChangeEvent
    for (const fn of [...listeners]) fn(e)
  }
}
export function stopEvents() {
  source?.close()
  source = null
}

// Runs fn when something of this type changes. With an id, only for that page or database.
export function onChange(type: ChangeEvent['type'], id: string | undefined, fn: () => void): () => void {
  const l: Listener = (e) => {
    // After a reconnect everything may be stale.
    if (e.type === 'hello' || (e.type === type && (!id || !e.id || e.id === id))) fn()
  }
  listeners.add(l)
  return () => listeners.delete(l)
}
