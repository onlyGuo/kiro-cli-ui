// Smooths streamed text. Agents send text in bursts; showing each burst as
// it lands makes the output jump. useSmoothText reveals the received text
// character by character at a steady pace that adapts to the backlog.

import { useEffect, useRef, useState } from 'react'

// How far each item has been revealed, so a remount (the transcript
// regroups a turn when it ends) continues where it left off.
const shownById = new Map<string, number>()

/** Seconds to catch up with whatever has arrived but is not shown yet. */
const CATCH_UP_LIVE = 0.6
const CATCH_UP_DONE = 0.25
const MIN_RATE = 40 // chars per second
/** How quickly the speed follows the backlog, per second. Higher is jumpier. */
const RATE_FOLLOW = 5

function reducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Returns the part of `text` to show now. While `live`, the shown part trails
 * the received text and moves forward a few characters per frame. Text that
 * was already complete when first rendered shows at once. `active` is true
 * while the reveal is still moving.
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
    let rate = MIN_RATE
    const step = (now: number) => {
      raf = requestAnimationFrame(step)
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      const full = target.current
      if (pos.current >= full.length) return
      const backlog = full.length - pos.current
      const want = Math.max(MIN_RATE, backlog / (liveRef.current ? CATCH_UP_LIVE : CATCH_UP_DONE))
      // Ease the speed toward the target so a burst does not cause a lurch.
      rate += (want - rate) * Math.min(1, dt * RATE_FOLLOW)
      acc += rate * dt
      const n = Math.floor(acc)
      if (n <= 0) return
      acc -= n
      let next = Math.min(full.length, pos.current + n)
      // Never split a surrogate pair.
      const c = full.charCodeAt(next - 1)
      if (c >= 0xd800 && c <= 0xdbff && next < full.length) next++
      pos.current = next
      shownById.set(id, next)
      setShown(next)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [behind, id]) // eslint-disable-line react-hooks/exhaustive-deps

  const out = shown >= text.length ? text : text.slice(0, shown)
  return { text: out, active: live || shown < text.length }
}

/**
 * Splits markdown into top-level blocks at blank lines, outside code fences,
 * where the next line starts a new block (not indented). Joined, the blocks
 * are the input. While text streams, finished blocks then keep their parse
 * and only the last one is parsed again on each frame.
 */
export function splitBlocks(text: string): string[] {
  const out: string[] = []
  let start = 0
  let fence: string | null = null
  let blank = false
  let i = 0
  while (i < text.length) {
    let j = text.indexOf('\n', i)
    if (j < 0) j = text.length
    const line = text.slice(i, j)
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null
    } else {
      if (blank && line.trim() && !/^\s/.test(line) && i > start) {
        out.push(text.slice(start, i))
        start = i
      }
      if (m) fence = m[1]
      blank = !line.trim()
    }
    i = j + 1
  }
  out.push(text.slice(start))
  return out
}

// Items already shown once; only new ones get the entrance animation.
const seen = new Set<string>()

/** Marks items as already shown, e.g. history loaded with a session. */
export function markSeen(ids: Iterable<string>) {
  for (const id of ids) seen.add(id)
}

/** True on the first mount of `id` in this window's lifetime. */
export function useFirstSeen(id: string): boolean {
  const fresh = useRef(!seen.has(id))
  useEffect(() => {
    seen.add(id)
  }, [id])
  return fresh.current
}
