// Smooths streamed text. Agents send text in bursts; showing each burst as
// it lands makes the output jump. These helpers reveal text at a steady,
// adaptive pace and fade in the words that just appeared.

import { useEffect, useRef, useState } from 'react'

// How far each item has been revealed, so a remount (the transcript
// regroups a turn when it ends) continues where it left off.
const shownById = new Map<string, number>()

/** Seconds to catch up with whatever has arrived but is not shown yet. */
const CATCH_UP_LIVE = 0.35
const CATCH_UP_DONE = 0.18
const MIN_RATE = 30 // chars per second
const FRAME_MS = 33 // ~30 fps is smooth enough and keeps markdown parsing cheap

function reducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Returns the part of `text` to show now. While `live`, the shown part trails
 * the received text and moves forward smoothly. Text that was already
 * complete when first rendered shows at once. `active` is true while the
 * reveal is still moving, so callers can turn per-word effects on and off.
 */
export function useSmoothText(id: string, text: string, live: boolean): { text: string; active: boolean } {
  const known = shownById.get(id)
  const [shown, setShown] = useState(() => known ?? (live && !reducedMotion() ? 0 : text.length))
  const target = useRef(text)
  target.current = text
  const liveRef = useRef(live)
  liveRef.current = live
  const pos = useRef(shown)

  const behind = shown < text.length
  useEffect(() => {
    if (!behind) {
      shownById.set(id, text.length)
      return
    }
    if (reducedMotion()) {
      pos.current = target.current.length
      setShown(pos.current)
      return
    }
    let raf = 0
    let last = performance.now()
    let acc = 0
    const step = (now: number) => {
      raf = requestAnimationFrame(step)
      // rAF pauses in hidden windows; throttle to FRAME_MS while visible.
      if (now - last < FRAME_MS) return
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      const full = target.current
      if (pos.current >= full.length) return
      const backlog = full.length - pos.current
      const rate = Math.max(MIN_RATE, backlog / (liveRef.current ? CATCH_UP_LIVE : CATCH_UP_DONE))
      acc += rate * dt
      const n = Math.floor(acc)
      if (n > 0) {
        acc -= n
        let next = Math.min(full.length, pos.current + n)
        // Never split a surrogate pair.
        const c = full.charCodeAt(next - 1)
        if (c >= 0xd800 && c <= 0xdbff && next < full.length) next++
        pos.current = next
        shownById.set(id, next)
        setShown(next)
      }
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [behind, id]) // eslint-disable-line react-hooks/exhaustive-deps

  const out = shown >= text.length ? text : text.slice(0, shown)
  return { text: out, active: live || shown < text.length }
}

// Words, single CJK characters and whitespace runs.
const TOKEN = /\s+|[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]|[^\s\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]+/g

/** Splits text into tokens for per-word fade-in. Whitespace stays plain. */
export function fadeTokens(text: string): { t: string; space: boolean }[] {
  return (text.match(TOKEN) || []).map((t) => ({ t, space: /^\s/.test(t) }))
}

const SKIP = new Set(['pre', 'code', 'svg', 'math'])

/**
 * Rehype plugin: wraps each word of prose in `<span class="fw">` so newly
 * mounted words fade in. Code is left alone; its highlighting re-renders
 * often and would flicker.
 */
export function rehypeFadeWords() {
  const walk = (node: any) => {
    if (!node.children) return
    const out: any[] = []
    for (const child of node.children) {
      if (child.type === 'text') {
        for (const { t, space } of fadeTokens(child.value)) {
          out.push(space ? { type: 'text', value: t } : { type: 'element', tagName: 'span', properties: { className: ['fw'] }, children: [{ type: 'text', value: t }] })
        }
      } else {
        if (child.type === 'element' && !SKIP.has(child.tagName)) walk(child)
        out.push(child)
      }
    }
    node.children = out
  }
  return (tree: any) => walk(tree)
}

// Items already shown once; only new ones get the entrance animation.
const seen = new Set<string>()

/** True on the first mount of `id` in this window's lifetime. */
export function useFirstSeen(id: string): boolean {
  const fresh = useRef(!seen.has(id))
  useEffect(() => {
    seen.add(id)
  }, [id])
  return fresh.current
}
