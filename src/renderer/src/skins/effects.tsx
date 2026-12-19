// Small interactive touches each skin adds: a burst on primary clicks
// (petals, gold stars, ink drops, binary digits, ripples) and its own
// loading spinner.

import { useEffect, useState } from 'react'
import type { SkinId } from '../../../shared/ipc'

// ---------------------------------------------------------------------------
// Click bursts

const BURST: Partial<Record<SkinId, { n: number; glyphs?: string[]; cls: string }>> = {
  chinese: { n: 10, cls: 'fx-spark' },
  ink: { n: 9, cls: 'fx-ink' },
  bamboo: { n: 6, cls: 'fx-leaf' },
  hacker: { n: 10, glyphs: ['0', '1'], cls: 'fx-bit' },
  sakura: { n: 9, cls: 'fx-petal' },
  party: { n: 8, glyphs: ['★'], cls: 'fx-star' },
  rainglass: { n: 3, cls: 'fx-ripple' }
}

// Only deliberate, primary actions get a burst; everyday clicks stay quiet.
const TARGETS = '.btn.accent, .send, .starter, .skin-card, .win-ctl button'

export function useClickBursts(skin: SkinId, motion: boolean) {
  useEffect(() => {
    const spec = BURST[skin]
    if (!spec || !motion || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const layer = document.createElement('div')
    layer.className = 'fx-layer'
    document.body.appendChild(layer)
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest(TARGETS)) return
      for (let i = 0; i < spec.n; i++) {
        const el = document.createElement('span')
        el.className = `fx ${spec.cls}`
        if (spec.glyphs) el.textContent = spec.glyphs[(Math.random() * spec.glyphs.length) | 0]
        const a = spec.cls === 'fx-ripple' ? 0 : (Math.PI * 2 * i) / spec.n + Math.random() * 0.6
        const d = spec.cls === 'fx-ripple' ? 0 : 26 + Math.random() * 34
        el.style.left = `${e.clientX}px`
        el.style.top = `${e.clientY}px`
        el.style.setProperty('--dx', `${Math.cos(a) * d}px`)
        el.style.setProperty('--dy', `${Math.sin(a) * d}px`)
        el.style.setProperty('--rot', `${Math.random() * 360}deg`)
        el.style.animationDelay = spec.cls === 'fx-ripple' ? `${i * 0.14}s` : '0s'
        el.addEventListener('animationend', () => el.remove())
        layer.appendChild(el)
      }
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      layer.remove()
    }
  }, [skin, motion])
}

// ---------------------------------------------------------------------------
// Spinners

const TERM_FRAMES = ['|', '/', '-', '\\']

function TermSpinner() {
  const [i, setI] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setI((x) => (x + 1) % TERM_FRAMES.length), 110)
    return () => clearInterval(id)
  }, [])
  return <span className="spin-term">{TERM_FRAMES[i]}</span>
}

/** The skin's own loading indicator, or null to use the default one. */
export function SkinSpinner({ skin, size }: { skin: SkinId; size: number }) {
  const box = { width: size, height: size }
  switch (skin) {
    case 'hacker':
      return <TermSpinner />
    case 'chinese':
      // 太极, turning.
      return (
        <svg className="spin-skin spin-rotate" style={box} viewBox="-10 -10 20 20">
          <circle r="9.4" fill="#fbf3e4" stroke="#7d1414" strokeWidth="1.2" />
          <path d="M0-9.4A9.4 9.4 0 0 1 0 9.4A4.7 4.7 0 0 1 0 0A4.7 4.7 0 0 0 0-9.4Z" fill="#7d1414" />
          <circle cy="-4.7" r="1.5" fill="#7d1414" />
          <circle cy="4.7" r="1.5" fill="#fbf3e4" />
        </svg>
      )
    case 'ink':
      // 圆相: an ink circle drawn over and over.
      return (
        <svg className="spin-skin spin-enso" style={box} viewBox="0 0 20 20">
          <circle cx="10" cy="10" r="7.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" pathLength="100" />
        </svg>
      )
    case 'bamboo':
      return (
        <svg className="spin-skin spin-rotate" style={box} viewBox="-10 -10 20 20">
          {[0, 120, 240].map((r) => (
            <path key={r} transform={`rotate(${r})`} d="M0 0Q3-4.5 0-9.5Q-3-4.5 0 0Z" fill="#4c8a3a" />
          ))}
        </svg>
      )
    case 'sakura':
      return (
        <svg className="spin-skin spin-rotate" style={box} viewBox="-10 -10 20 20">
          {[0, 72, 144, 216, 288].map((r) => (
            <path key={r} transform={`rotate(${r})`} d="M0 0C3.4-1.8 4.2-6 1-9L0-7.6-1-9C-4.2-6-3.4-1.8 0 0Z" fill="#f497b6" />
          ))}
          <circle r="1.8" fill="#e05a87" />
        </svg>
      )
    case 'party':
      return (
        <svg className="spin-skin spin-rotate" style={box} viewBox="-10 -10 20 20">
          <path d="M0-9.5l2.6 6 6.4.5-4.9 4.2 1.5 6.3L0 4.1l-5.6 3.4 1.5-6.3-4.9-4.2 6.4-.5z" fill="#e0a92a" stroke="#c8102e" strokeWidth=".8" />
        </svg>
      )
    case 'rainglass':
      return (
        <svg className="spin-skin spin-ripple" style={box} viewBox="0 0 20 20">
          <circle cx="10" cy="10" r="8" />
          <circle cx="10" cy="10" r="8" />
        </svg>
      )
    default:
      return null
  }
}
