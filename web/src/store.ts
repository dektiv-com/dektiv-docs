// Shared state: who is signed in, the page tree, the members, and the address bar.
import { useEffect, useSyncExternalStore } from 'react'
import { get, onChange, startEvents } from './api.ts'

export interface User {
  id: string
  email: string
  name: string
  role: 'owner' | 'member'
  color: string
}
export interface PageSummary {
  id: string
  parentId: string | null
  kind: 'page' | 'database'
  isRow: boolean
  title: string
  icon: string | null
  position: number
  privateTo: string | null
  isPublic: boolean
  isTemplate: boolean
}
export interface Member {
  id: string
  email: string
  name: string
  role: 'owner' | 'member'
  color: string
  deactivated_at: string | null
}

interface State {
  ready: boolean
  setupNeeded: boolean
  // True when this install passes comments that mention @Claude on to Claude.
  claudeMention: boolean
  user: User | null
  tree: PageSummary[]
  members: Member[]
  favorites: Array<{ id: string; title: string; icon: string | null; kind: string }>
  sidebarOpen: boolean
}

let state: State = {
  ready: false,
  setupNeeded: false,
  claudeMention: false,
  user: null,
  tree: [],
  members: [],
  favorites: [],
  sidebarOpen: false,
}
const subs = new Set<() => void>()

export function setState(patch: Partial<State>) {
  state = { ...state, ...patch }
  for (const fn of subs) fn()
}
export const getState = () => state
export function useStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore(
    (fn) => {
      subs.add(fn)
      return () => subs.delete(fn)
    },
    () => select(state),
  )
}

export async function loadTree() {
  setState({ tree: await get('/tree') })
}
export async function loadMembers() {
  setState({ members: (await get('/members')).members })
}
export async function loadFavorites() {
  setState({ favorites: (await get('/home')).favorites })
}

let started = false
export async function boot() {
  const s = await get('/auth/state')
  setState({ ready: true, setupNeeded: s.setupNeeded, claudeMention: !!s.claudeMention, user: s.user })
  if (s.user) await signedIn()
}
export async function signedIn() {
  await Promise.all([loadTree(), loadMembers(), loadFavorites()])
  if (started) return
  started = true
  startEvents()
  onChange('tree', undefined, () => {
    loadTree()
    loadFavorites()
  })
  onChange('members', undefined, loadMembers)
}

// The address bar.
const pathSubs = new Set<() => void>()
window.addEventListener('popstate', () => pathSubs.forEach((fn) => fn()))
export function navigate(path: string, opts: { replace?: boolean } = {}) {
  if (path === location.pathname + location.search) return
  if (opts.replace) history.replaceState(null, '', path)
  else history.pushState(null, '', path)
  pathSubs.forEach((fn) => fn())
  if (state.sidebarOpen) setState({ sidebarOpen: false })
}
export function usePath(): string {
  return useSyncExternalStore(
    (fn) => {
      pathSubs.add(fn)
      return () => pathSubs.delete(fn)
    },
    () => location.pathname + location.search,
  )
}

// Loads data, and loads it again when the server says this kind of thing changed.
export function useLive<T>(
  type: 'page' | 'database' | 'comments' | 'tree' | 'members',
  id: string | undefined,
  load: () => Promise<T>,
  set: (v: T) => void,
  deps: unknown[],
) {
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const run = () =>
      load().then(
        (v) => alive && set(v),
        () => {},
      )
    run()
    const off = onChange(type, id, () => {
      clearTimeout(timer)
      timer = setTimeout(run, 150)
    })
    return () => {
      alive = false
      clearTimeout(timer)
      off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}

export const pageTitle = (p: { title: string } | undefined | null) => p?.title || 'Untitled'
export const pageIcon = (p: { icon: string | null; kind: string }) => p.icon || (p.kind === 'database' ? '🗂️' : '📄')
