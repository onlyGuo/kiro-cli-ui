// Ornaments each skin draws over the app: fretwork corners, gold stars, the
// ink ribbon, the CRT glass. Pointer-transparent; they never cover controls.

import type { ReactNode } from 'react'
import type { SkinId } from '../../../shared/ipc'

function Corners({ children }: { children: ReactNode }) {
  return (
    <>
      {(['tl', 'tr', 'bl', 'br'] as const).map((c) => (
        <div key={c} className={`corner ${c}`}>
          {children}
        </div>
      ))}
    </>
  )
}

/** 角花: a gold fretwork corner with a curl. Drawn for the top-left; CSS mirrors it. */
const CnCorner = () => (
  <svg viewBox="0 0 56 56" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square">
    <path d="M3 53V12Q3 3 12 3H53" />
    <path d="M9 53V18Q9 9 18 9H53" strokeWidth="1.2" />
    <path d="M15 40V15H40V31H24V23H32" strokeWidth="2.2" />
    <circle cx="44" cy="44" r="2.5" fill="currentColor" stroke="none" />
  </svg>
)

const Star = () => (
  <svg viewBox="-10 -10 20 20">
    <path d="M0-9.5l2.6 6 6.4.5-4.9 4.2 1.5 6.3L0 4.1l-5.6 3.4 1.5-6.3-4.9-4.2 6.4-.5z" fill="currentColor" />
  </svg>
)

/**
 * Displacement map for a glass lens, as a data URI. One channel ramps away
 * from neutral grey near two opposite edges, so the backdrop bends at the
 * rim and stays straight in the middle. `edge` is the rim width in percent.
 */
function ramp(axis: 'x' | 'y', edge: number): string {
  const c = (v: number) => (axis === 'x' ? `rgb(${v},0,0)` : `rgb(0,${v},0)`)
  const [x2, y2] = axis === 'x' ? [1, 0] : [0, 1]
  const stops = [
    [0, 255],
    [edge * 0.35, 196],
    [edge, 128],
    [100 - edge, 128],
    [100 - edge * 0.35, 60],
    [100, 0]
  ]
    .map(([o, v]) => `<stop offset="${o}%" stop-color="${c(v)}"/>`)
    .join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100" preserveAspectRatio="none"><linearGradient id="g" x2="${x2}" y2="${y2}">${stops}</linearGradient><rect width="100" height="100" fill="url(#g)"/></svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

/** A lens filter: the backdrop bends inward at the rim. */
function Lens({ id, ex, ey, scale }: { id: string; ex: number; ey: number; scale: number }) {
  return (
    <filter id={id} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
      <feImage href={ramp('x', ex)} x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="mx" />
      <feImage href={ramp('y', ey)} x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="my" />
      <feComposite in="mx" in2="my" operator="arithmetic" k2="1" k3="1" result="map" />
      <feDisplacementMap in="SourceGraphic" in2="map" scale={scale} xChannelSelector="R" yChannelSelector="G" />
    </filter>
  )
}

/** 液态玻璃: lens filters the glass surfaces refer to with backdrop-filter. */
const LiquidLenses = () => (
  <svg width="0" height="0" style={{ position: 'absolute' }}>
    <Lens id="lg-lens" ex={4} ey={22} scale={44} />
    <Lens id="lg-lens-pill" ex={14} ey={30} scale={26} />
  </svg>
)

export function ChromeOver({ skin }: { skin: SkinId }) {
  return (
    <div className="skin-over" aria-hidden>
      {skin === 'chinese' && (
        <Corners>
          <CnCorner />
        </Corners>
      )}
      {skin === 'party' && (
        <Corners>
          <Star />
        </Corners>
      )}
      {skin === 'hacker' && <div className="crt-glass" />}
      {skin === 'ink' && <div className="ink-ribbon">墨</div>}
      {skin === 'rainglass' && <LiquidLenses />}
    </div>
  )
}
