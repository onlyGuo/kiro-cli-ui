import { Loader2 } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { useT } from '../lib/i18n'
import { useStore } from '../lib/store'
import { SkinSpinner } from '../skins/effects'

export function Spinner({ size = 14 }: { size?: number }) {
  const skin = useStore((s) => s.prefs?.skin || 'none')
  return (skin !== 'none' && <SkinSpinner skin={skin} size={size} />) || <Loader2 size={size} className="spin" />
}

export function Switch({ on, onChange, disabled }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      className={`switch ${on ? 'on' : ''}`}
      disabled={disabled}
      onClick={() => onChange(!on)}
      aria-pressed={on}
    />
  )
}

export function Seg<T extends string>({
  value,
  options,
  onChange
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
}) {
  return (
    <div className="seg">
      {options.map((o) => (
        <button key={o.value} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Closes when clicking outside or pressing Escape. */
export function useDismiss<T extends HTMLElement>(open: boolean, close: () => void) {
  const ref = useRef<T>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, close])
  return ref
}

/**
 * Viewport coordinates for a popover anchored to `ref`. The popover closes
 * when anything outside it scrolls, since it would no longer line up.
 */
function useFixedPosition(
  active: boolean | undefined,
  ref: RefObject<HTMLElement | null>,
  popRef: RefObject<HTMLElement | null>,
  close: () => void,
  align: 'left' | 'right',
  up?: boolean
): CSSProperties {
  const [pos, setPos] = useState<CSSProperties>({ position: 'fixed', visibility: 'hidden' })
  useLayoutEffect(() => {
    if (!active || !ref.current) return
    const r = ref.current.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const p = popRef.current?.getBoundingClientRect()
    const h = p?.height ?? 0
    const w = p?.width ?? 0
    // Flip vertically when the preferred side has no room.
    const goUp = up ? r.top - 6 - h >= 4 || vh - r.bottom < h + 10 : vh - r.bottom - 6 - h < 4 && r.top > vh - r.bottom
    const left = align === 'left' ? Math.min(r.left, vw - w - 4) : r.right - w
    setPos({
      position: 'fixed',
      left: Math.max(4, left),
      ...(goUp ? { bottom: vh - r.top + 6 } : { top: r.bottom + 6 })
    })
    const onScroll = (e: Event) => {
      if (!(ref.current && e.target instanceof Node && ref.current.contains(e.target))) close()
    }
    const onResize = () => close()
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [active]) // eslint-disable-line react-hooks/exhaustive-deps
  return pos
}

export interface MenuEntry {
  key: string
  label: ReactNode
  desc?: ReactNode
  icon?: ReactNode
  checked?: boolean
  group?: string
  /** Plain text used by the search box. */
  search?: string
  danger?: boolean
  onSelect: () => void
}

export function Dropdown({
  trigger,
  entries,
  up,
  align = 'left',
  open: openProp,
  onOpenChange,
  width,
  header,
  fixed
}: {
  trigger: (open: boolean, toggle: () => void) => ReactNode
  entries: MenuEntry[] | (() => MenuEntry[])
  up?: boolean
  align?: 'left' | 'right'
  open?: boolean
  onOpenChange?: (v: boolean) => void
  width?: number
  header?: ReactNode
  /** Position against the viewport so a scrolling parent cannot clip the menu. */
  fixed?: boolean
}) {
  const t = useT()
  const [q, setQ] = useState('')
  const [openState, setOpenState] = useState(false)
  const open = openProp ?? openState
  const setOpen = (v: boolean) => {
    setQ('')
    setOpenState(v)
    onOpenChange?.(v)
  }
  const ref = useDismiss<HTMLDivElement>(open, () => setOpen(false))
  const popRef = useRef<HTMLDivElement>(null)
  const pos = useFixedPosition(fixed && open, ref, popRef, () => setOpen(false), align, up)
  const all = open ? (typeof entries === 'function' ? entries() : entries) : []
  const searchable = all.length >= 8
  const ql = q.trim().toLowerCase()
  const list = ql ? all.filter((e) => (e.search ?? (typeof e.label === 'string' ? e.label : e.key)).toLowerCase().includes(ql)) : all
  let lastGroup: string | undefined
  return (
    <div ref={ref} style={{ position: 'relative', display: 'inline-flex', minWidth: 0 }}>
      {trigger(open, () => setOpen(!open))}
      {open && (
        <div
          ref={popRef}
          className={`popover ${up && !fixed ? 'up' : ''}`}
          style={fixed ? { ...pos, minWidth: width } : { [align]: 0, top: up ? undefined : 'calc(100% + 6px)', minWidth: width }}
        >
          {header && <div className="popover-head">{header}</div>}
          {searchable && (
            <input className="input" style={{ marginBottom: 4 }} autoFocus placeholder={t('Search')} value={q} onChange={(e) => setQ(e.target.value)} />
          )}
          {list.length === 0 && <div className="menu-item muted">{t('Nothing here')}</div>}
          {list.map((e) => {
            const header = e.group && e.group !== lastGroup ? <div className="menu-group">{e.group}</div> : null
            lastGroup = e.group
            return (
              <div key={e.key}>
                {header}
                <button
                  className="menu-item"
                  style={e.danger ? { color: 'var(--err)' } : undefined}
                  onClick={() => {
                    setOpen(false)
                    e.onSelect()
                  }}
                >
                  {e.icon}
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="ellipsis">{e.label}</div>
                    {e.desc && <div className="desc">{e.desc}</div>}
                  </div>
                  {e.checked && <span style={{ color: 'var(--accent)' }}>✓</span>}
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** A trigger with free-form popover content. */
export function Popover({
  trigger,
  children,
  up,
  align = 'left',
  width
}: {
  trigger: (open: boolean, toggle: () => void) => ReactNode
  children: ReactNode | ((close: () => void) => ReactNode)
  up?: boolean
  align?: 'left' | 'right'
  width?: number
}) {
  const [open, setOpen] = useState(false)
  const ref = useDismiss<HTMLDivElement>(open, () => setOpen(false))
  return (
    <div ref={ref} style={{ position: 'relative', display: 'inline-flex', minWidth: 0 }}>
      {trigger(open, () => setOpen(!open))}
      {open && (
        <div className={`popover panel-pop ${up ? 'up' : ''}`} style={{ [align]: 0, top: up ? undefined : 'calc(100% + 6px)', width }}>
          {typeof children === 'function' ? children(() => setOpen(false)) : children}
        </div>
      )}
    </div>
  )
}

export function Modal({
  title,
  children,
  onClose,
  footer,
  width
}: {
  title?: ReactNode
  children: ReactNode
  onClose: () => void
  footer?: ReactNode
  width?: number
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={width ? { width: `min(${width}px, 94vw)` } : undefined}>
        {title && (
          <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)', fontWeight: 600 }}>{title}</div>
        )}
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  )
}

export function Field({ label, desc, children }: { label: ReactNode; desc?: ReactNode; children: ReactNode }) {
  return (
    <div className="field">
      <div style={{ minWidth: 0 }}>
        <div className="field-label">{label}</div>
        {desc && <div className="field-desc">{desc}</div>}
      </div>
      <div className="row" style={{ flex: 'none' }}>
        {children}
      </div>
    </div>
  )
}

export function JsonView({ value }: { value: unknown }) {
  return <pre className="out">{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>
}

export function ContextRing({ pct, size = 18 }: { pct: number; size?: number }) {
  const r = size / 2 - 2
  const c = 2 * Math.PI * r
  const clamped = Math.max(0, Math.min(100, pct))
  const color = clamped > 85 ? 'var(--err)' : clamped > 65 ? 'var(--warn)' : 'var(--fg-2)'
  return (
    <svg width={size} height={size} className="ring">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--border-strong)" strokeWidth="2.2" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth="2.2"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - clamped / 100)}
        strokeLinecap="round"
      />
    </svg>
  )
}
