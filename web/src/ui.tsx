// Small building blocks: icons, popovers, menus, dialogs, the emoji picker and toasts.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

const ICONS: Record<string, string> = {
  plus: 'M12 5v14M5 12h14',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  chevron: 'M9 6l6 6-6 6',
  down: 'M6 9l6 6 6-6',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.200 9.500l6.100-.9z',
  settings:
    'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19 12a7 7 0 0 0-.1-1.300l2-1.500-2-3.400-2.300.9a7 7 0 0 0-2.300-1.300L14 3h-4l-.3 2.400a7 7 0 0 0-2.300 1.300l-2.300-.9-2 3.400 2 1.500a7 7 0 0 0 0 2.600l-2 1.500 2 3.400 2.300-.9a7 7 0 0 0 2.300 1.300L10 21h4l.3-2.400a7 7 0 0 0 2.300-1.300l2.300.9 2-3.400-2-1.500c.1-.4.1-.9.1-1.300z',
  menu: 'M4 6h16M4 12h16M4 18h16',
  close: 'M6 6l12 12M18 6L6 18',
  comment: 'M4 5h16v11H9l-5 4z',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  share: 'M12 15V3M8 7l4-4 4 4M5 12v8h14v-8',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  copy: 'M9 9h11v11H9zM5 15V4h11',
  move: 'M5 12h14M13 6l6 6-6 6',
  filter: 'M4 5h16l-6 8v6l-4-2v-4z',
  sort: 'M7 4v16M4 17l3 3 3-3M17 20V4M14 7l3-3 3 3',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  table: 'M4 5h16v14H4zM4 10h16M4 15h16M10 5v14',
  board: 'M4 5h4v14H4zM10 5h4v9h-4zM16 5h4v11h-4z',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  gallery: 'M4 5h7v6H4zM13 5h7v6h-7zM4 13h7v6H4zM13 13h7v6h-7z',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v5M16 3v5',
  timeline: 'M4 7h9M8 12h12M6 17h8',
  page: 'M7 3h7l4 4v14H7zM14 3v4h4',
  database:
    'M4 6c0-1.700 3.600-3 8-3s8 1.300 8 3-3.600 3-8 3-8-1.300-8-3zM4 6v12c0 1.700 3.600 3 8 3s8-1.300 8-3V6M4 12c0 1.700 3.600 3 8 3s8-1.300 8-3',
  download: 'M12 3v12M8 11l4 4 4-4M5 20h14',
  upload: 'M12 16V4M8 8l4-4 4 4M5 20h14',
  check: 'M5 12l5 5 9-10',
  link: 'M10 14a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z',
  expand: 'M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7',
  undo: 'M9 7L4 12l5 5M4 12h10a6 6 0 0 1 0 12',
  users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M17 11a3 3 0 1 0 0-6M22 21a6 6 0 0 0-4-5.600',
  plug: 'M9 3v6M15 3v6M6 9h12v3a6 6 0 0 1-12 0zM12 18v3',
  duplicate: 'M8 8h12v12H8zM4 16V4h12',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M9 9h.01',
  template: 'M4 4h16v6H4zM4 14h7v6H4zM15 14h5v6h-5z',
  width: 'M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4',
}

export function Icon({ name, size = 16, className }: { name: string; size?: number; className?: string }) {
  const thick = name === 'more' || name === 'grip'
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={thick ? 3 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={ICONS[name] ?? ''} />
    </svg>
  )
}

export interface Anchor {
  x: number
  y: number
  w?: number
  h?: number
}
export const anchorOf = (el: Element): Anchor => {
  const r = el.getBoundingClientRect()
  return { x: r.left, y: r.top, w: r.width, h: r.height }
}

// A floating panel placed under its anchor, kept inside the window. Closes on Escape or a click outside.
export function Popover({
  anchor,
  onClose,
  children,
  className,
  align = 'start',
  width,
}: {
  anchor: Anchor
  onClose: () => void
  children: ReactNode
  className?: string
  align?: 'start' | 'end'
  width?: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [style, setStyle] = useState<CSSProperties>({ left: -9999, top: -9999 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const place = () => {
      const r = el.getBoundingClientRect()
      const margin = 8
      let left = align === 'end' ? anchor.x + (anchor.w ?? 0) - r.width : anchor.x
      let top = anchor.y + (anchor.h ?? 0) + 4
      if (left + r.width > innerWidth - margin) left = innerWidth - margin - r.width
      if (left < margin) left = margin
      // Not enough room below: go above the anchor, or pin to the bottom edge.
      if (top + r.height > innerHeight - margin)
        top = anchor.y - r.height - 4 > margin ? anchor.y - r.height - 4 : Math.max(margin, innerHeight - margin - r.height)
      setStyle({ left, top })
    }
    place()
    const ro = new ResizeObserver(place)
    ro.observe(el)
    return () => ro.disconnect()
  }, [anchor.x, anchor.y, anchor.w, anchor.h, align])
  useEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as Element
      // A popover opened from inside this one is rendered elsewhere in the page but still belongs to it.
      if (ref.current && !ref.current.contains(t) && !isInLaterPopover(ref.current, t)) onClose()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    const t = setTimeout(() => document.addEventListener('mousedown', down), 0)
    document.addEventListener('keydown', key)
    return () => {
      clearTimeout(t)
      document.removeEventListener('mousedown', down)
      document.removeEventListener('keydown', key)
    }
  }, [onClose])
  return createPortal(
    <div ref={ref} className={`popover ${className ?? ''}`} style={{ ...style, width }} role="dialog">
      {children}
    </div>,
    document.body,
  )
}

function isInLaterPopover(self: Element, target: Element): boolean {
  const owner = target.closest('.popover, .modal-backdrop')
  if (!owner || owner === self) return false
  return !!(self.compareDocumentPosition(owner) & Node.DOCUMENT_POSITION_FOLLOWING)
}

export function MenuItem({
  icon,
  children,
  onClick,
  danger,
  checked,
  hint,
  disabled,
}: {
  icon?: string
  children: ReactNode
  onClick?: (e: React.MouseEvent) => void
  danger?: boolean
  checked?: boolean
  hint?: ReactNode
  disabled?: boolean
}) {
  return (
    <button type="button" className={`menu-item ${danger ? 'danger' : ''}`} onClick={onClick} disabled={disabled}>
      {icon !== undefined && <span className="menu-icon">{icon.length > 2 && ICONS[icon] ? <Icon name={icon} /> : icon}</span>}
      <span className="menu-label">{children}</span>
      {hint && <span className="menu-hint">{hint}</span>}
      {checked && <Icon name="check" size={14} />}
    </button>
  )
}

export const MenuLabel = ({ children }: { children: ReactNode }) => <div className="menu-heading">{children}</div>
export const MenuDivider = () => <div className="menu-divider" />

// A button that opens a popover under itself.
export function PopoverButton({
  label,
  title,
  className,
  children,
  align,
  width,
}: {
  label: ReactNode
  title?: string
  className?: string
  children: (close: () => void) => ReactNode
  align?: 'start' | 'end'
  width?: number
}) {
  const [anchor, setAnchor] = useState<Anchor | null>(null)
  return (
    <>
      <button
        type="button"
        className={className ?? 'btn ghost'}
        title={title}
        aria-label={title}
        onClick={(e) => setAnchor(anchorOf(e.currentTarget))}
      >
        {label}
      </button>
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)} align={align} width={width}>
          {children(() => setAnchor(null))}
        </Popover>
      )}
    </>
  )
}

export function Modal({ title, onClose, children, wide }: { title?: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [onClose])
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        {title && (
          <div className="modal-head">
            <h2>{title}</h2>
            <button type="button" className="btn ghost icon" onClick={onClose} aria-label="Close">
              <Icon name="close" />
            </button>
          </div>
        )}
        {children}
      </div>
    </div>,
    document.body,
  )
}

const EMOJI: Record<string, string> = {
  Common:
    '📄 📝 📌 📎 📁 🗂️ 📚 📖 🔖 💡 ✅ ☑️ ⭐ 🔥 🚀 🎯 🏠 🏢 💼 🧭 🗺️ 🧩 🛠️ ⚙️ 🔒 🔑 📣 💬 📅 ⏰ 📊 📈 📉 💰 🧾 🧪 🔬 🎨 ✏️ 🖼️ 🎬 🎧 🌱 🌍 ☀️ 🌙 ❤️ 👋 👀 🙌 🤝 🧠 🐛 ⚠️ ❓ ❗ 🚧 🏁',
  People: '😀 😄 😉 😊 🙂 🤔 😎 🥳 😴 😅 🙃 😇 🤓 🧐 😬 👍 👎 👏 🙏 💪 ✍️ 🤖 👤 👥 🧑‍💻 🧑‍🎨 🧑‍🔬 🧑‍🏫 🧑‍💼',
  Things: '🍎 🍕 ☕ 🍺 🎂 🏆 🎁 🎉 📦 🛒 ✈️ 🚗 🚲 🏖️ ⛰️ 📷 💻 🖥️ 📱 ⌨️ 🖨️ 🔋 🔌 💾 📡 🔔 🔍 🧹 🧰 🪴 🐶 🐱 🦊 🐼 🦉 🐝',
  Symbols: '🔴 🟠 🟡 🟢 🔵 🟣 ⚫ ⚪ 🟥 🟧 🟨 🟩 🟦 🟪 ➕ ➖ ✖️ ➡️ ⬅️ ⬆️ ⬇️ 🔁 ♻️ ✨ 💯 🆕 🆗 ℹ️ 1️⃣ 2️⃣ 3️⃣',
}

export function EmojiPicker({ onPick, onRemove }: { onPick: (emoji: string) => void; onRemove?: () => void }) {
  const [custom, setCustom] = useState('')
  return (
    <div className="emoji-picker">
      <div className="emoji-top">
        <input
          placeholder="Type or paste any emoji"
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && custom.trim() && onPick(custom.trim())}
          aria-label="Emoji"
        />
        {onRemove && (
          <button type="button" className="btn ghost" onClick={onRemove}>
            Remove
          </button>
        )}
      </div>
      {Object.entries(EMOJI).map(([group, list]) => (
        <div key={group}>
          <div className="menu-heading">{group}</div>
          <div className="emoji-grid">
            {list.split(' ').map((e) => (
              <button type="button" key={e} onClick={() => onPick(e)}>
                {e}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

let pushToast: (text: string) => void = () => {}
export const toast = (text: string) => pushToast(text)
export function Toasts() {
  const [items, setItems] = useState<Array<{ id: number; text: string }>>([])
  useEffect(() => {
    pushToast = (text) => {
      const id = Date.now() + Math.random()
      setItems((x) => [...x, { id, text }])
      setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), 4000)
    }
  }, [])
  return (
    <div className="toasts" role="status" aria-live="polite">
      {items.map((i) => (
        <div key={i.id} className="toast">
          {i.text}
        </div>
      ))}
    </div>
  )
}

// Shows the error of a failed action as a toast.
export function guard<T>(p: Promise<T>): Promise<T | undefined> {
  return p.catch((e) => {
    toast((e as Error).message || 'That did not work.')
    return undefined
  })
}

export function Avatar({ name, color, size = 22 }: { name: string; color?: string; size?: number }) {
  return (
    <span className="avatar" style={{ background: color ?? '#888', width: size, height: size, fontSize: size * 0.45 }} title={name}>
      {name.trim().slice(0, 1).toUpperCase()}
    </span>
  )
}

export function timeAgo(iso: string | Date): string {
  const d = new Date(iso)
  const s = (Date.now() - d.getTime()) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}
