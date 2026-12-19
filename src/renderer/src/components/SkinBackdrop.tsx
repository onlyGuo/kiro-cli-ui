// The animated layer behind the app for the active skin: falling leaves,
// petals, code rain, raindrops on glass, drifting ink mist, gold sparks or
// stars. Static art (gradients, silhouettes, borders) is plain CSS in
// skins.css; this file only draws what moves.

import { useEffect, useRef, type RefObject } from 'react'
import type { Particles } from '../lib/skins'

interface Scene {
  step(ctx: CanvasRenderingContext2D, w: number, h: number, dt: number): void
}

const rand = (a: number, b: number) => a + Math.random() * (b - a)
const TAU = Math.PI * 2

// ---------------------------------------------------------------------------
// Falling things: leaves and petals share the physics, differ in shape.

function fallingScene(kind: 'leaves' | 'petals', w: number, h: number): Scene {
  const count = kind === 'petals' ? 26 : 14
  const colors =
    kind === 'petals'
      ? ['rgba(255,183,206,0.9)', 'rgba(255,205,222,0.9)', 'rgba(250,160,190,0.85)', 'rgba(255,228,236,0.95)']
      : ['rgba(96,150,70,0.75)', 'rgba(126,172,86,0.7)', 'rgba(70,120,58,0.7)', 'rgba(160,190,100,0.65)']
  const make = (initial: boolean) => ({
    x: rand(-0.1, 1.1) * w,
    y: initial ? rand(-0.2, 1) * h : rand(-0.25, -0.05) * h,
    size: kind === 'petals' ? rand(6, 11) : rand(10, 18),
    vy: rand(18, 42),
    sway: rand(14, 36),
    phase: rand(0, TAU),
    spin: rand(-1.2, 1.2),
    rot: rand(0, TAU),
    flip: rand(0.6, 1.6),
    color: colors[(Math.random() * colors.length) | 0]
  })
  const items = Array.from({ length: count }, () => make(true))
  let t = 0
  return {
    step(ctx, w, h, dt) {
      t += dt
      ctx.clearRect(0, 0, w, h)
      for (const p of items) {
        p.y += p.vy * dt
        p.rot += p.spin * dt
        const x = p.x + Math.sin(t * 0.8 + p.phase) * p.sway
        if (p.y > h + 30) Object.assign(p, make(false))
        ctx.save()
        ctx.translate(x, p.y)
        ctx.rotate(p.rot)
        // Turning over in the air: squash on one axis.
        ctx.scale(Math.cos(t * p.flip + p.phase), 1)
        ctx.fillStyle = p.color
        ctx.beginPath()
        if (kind === 'petals') {
          const s = p.size
          ctx.moveTo(0, -s)
          ctx.bezierCurveTo(s * 0.9, -s * 0.9, s * 0.8, s * 0.5, 0, s)
          ctx.bezierCurveTo(-s * 0.8, s * 0.5, -s * 0.9, -s * 0.9, 0, -s)
          // The notch at the tip of a cherry petal.
          ctx.moveTo(-s * 0.18, -s * 0.95)
          ctx.lineTo(0, -s * 0.7)
          ctx.lineTo(s * 0.18, -s * 0.95)
        } else {
          const s = p.size
          ctx.moveTo(0, -s)
          ctx.quadraticCurveTo(s * 0.32, 0, 0, s)
          ctx.quadraticCurveTo(-s * 0.32, 0, 0, -s)
        }
        ctx.fill()
        if (kind === 'leaves') {
          ctx.strokeStyle = 'rgba(40,80,30,0.35)'
          ctx.lineWidth = 0.8
          ctx.beginPath()
          ctx.moveTo(0, -p.size)
          ctx.lineTo(0, p.size)
          ctx.stroke()
        }
        ctx.restore()
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Code rain

function matrixScene(w: number): Scene {
  const size = 15
  const glyphs = 'アイウエオカキクケコサシスセソタチツテトナニヌネノ0123456789ABCDEF<>/{}[]=+*'
  let cols = Math.ceil(w / size)
  let drops = Array.from({ length: cols }, () => rand(-60, 0))
  let speeds = drops.map(() => rand(4, 11))
  return {
    step(ctx, w, h, dt) {
      const need = Math.ceil(w / size)
      if (need !== cols) {
        cols = need
        drops = Array.from({ length: cols }, () => rand(-60, 0))
        speeds = drops.map(() => rand(4, 11))
      }
      // Fade the previous frame instead of clearing it: that leaves trails.
      ctx.globalCompositeOperation = 'destination-out'
      ctx.fillStyle = `rgba(0,0,0,${Math.min(1, dt * 4)})`
      ctx.fillRect(0, 0, w, h)
      ctx.globalCompositeOperation = 'source-over'
      ctx.font = `${size - 2}px "SF Mono", Menlo, monospace`
      for (let i = 0; i < cols; i++) {
        const prev = Math.floor(drops[i])
        drops[i] += speeds[i] * dt
        const row = Math.floor(drops[i])
        if (row !== prev && row >= 0) {
          const ch = glyphs[(Math.random() * glyphs.length) | 0]
          ctx.fillStyle = 'rgba(180,255,200,0.95)'
          ctx.fillText(ch, i * size, row * size)
          ctx.fillStyle = 'rgba(0,255,102,0.75)'
          ctx.fillText(glyphs[(Math.random() * glyphs.length) | 0], i * size, (row - 1) * size)
        }
        if (row * size > h && Math.random() > 0.96) drops[i] = rand(-20, 0)
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Raindrops on a window: still beads, a few running down with trails, and
// faint streaks of rain falling outside.

function rainScene(w: number, h: number): Scene {
  type Drop = { x: number; y: number; r: number; vy: number; trail: number }
  const beads: Drop[] = Array.from({ length: Math.round((w * h) / 9000) }, () => ({ x: rand(0, w), y: rand(0, h), r: rand(1, 3.2), vy: 0, trail: 0 }))
  const runners: Drop[] = []
  const streaks = Array.from({ length: 70 }, () => ({ x: rand(0, w), y: rand(0, h), len: rand(10, 26), v: rand(500, 900) }))
  const bead = (ctx: CanvasRenderingContext2D, x: number, y: number, r: number) => {
    const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.4, r * 0.1, x, y, r)
    g.addColorStop(0, 'rgba(255,255,255,0.55)')
    g.addColorStop(0.5, 'rgba(200,220,255,0.16)')
    g.addColorStop(1, 'rgba(255,255,255,0.32)')
    ctx.fillStyle = g
    ctx.beginPath()
    ctx.ellipse(x, y, r, r * 1.15, 0, 0, TAU)
    ctx.fill()
  }
  return {
    step(ctx, w, h, dt) {
      ctx.clearRect(0, 0, w, h)
      ctx.strokeStyle = 'rgba(170,200,255,0.13)'
      ctx.lineWidth = 1
      ctx.beginPath()
      for (const s of streaks) {
        s.y += s.v * dt
        s.x -= s.v * dt * 0.08
        if (s.y > h) {
          s.y = -s.len
          s.x = rand(0, w * 1.1)
        }
        ctx.moveTo(s.x, s.y)
        ctx.lineTo(s.x - s.len * 0.08, s.y + s.len)
      }
      ctx.stroke()
      for (const b of beads) bead(ctx, b.x, b.y, b.r)
      if (runners.length < 7 && Math.random() < dt * 0.9) runners.push({ x: rand(0, w), y: rand(-20, h * 0.4), r: rand(2.6, 4.2), vy: rand(40, 120), trail: 0 })
      for (let i = runners.length - 1; i >= 0; i--) {
        const d = runners[i]
        // Drops stick and slip: speed jitters as they run down.
        d.vy = Math.max(20, Math.min(260, d.vy + rand(-260, 300) * dt))
        d.y += d.vy * dt
        d.x += rand(-14, 14) * dt
        d.trail = Math.min(120, d.trail + d.vy * dt)
        const grad = ctx.createLinearGradient(d.x, d.y - d.trail, d.x, d.y)
        grad.addColorStop(0, 'rgba(210,230,255,0)')
        grad.addColorStop(1, 'rgba(210,230,255,0.22)')
        ctx.strokeStyle = grad
        ctx.lineWidth = d.r * 0.9
        ctx.lineCap = 'round'
        ctx.beginPath()
        ctx.moveTo(d.x, d.y - d.trail)
        ctx.lineTo(d.x, d.y)
        ctx.stroke()
        bead(ctx, d.x, d.y, d.r)
        // Running drops gather the beads in their path.
        for (const b of beads) if (Math.abs(b.x - d.x) < d.r + b.r && Math.abs(b.y - d.y) < d.r + b.r) b.y = -10
        if (d.y > h + 20) runners.splice(i, 1)
      }
      for (const b of beads) if (b.y < 0) Object.assign(b, { x: rand(0, w), y: rand(0, h), r: rand(1, 3.2) })
    }
  }
}

// ---------------------------------------------------------------------------
// Slow ambient layers

function mistScene(w: number, h: number): Scene {
  const blobs = Array.from({ length: 7 }, () => ({ x: rand(0, w), y: rand(h * 0.45, h), r: rand(160, 340), vx: rand(4, 12) * (Math.random() > 0.5 ? 1 : -1), a: rand(0.05, 0.12) }))
  return {
    step(ctx, w, h, dt) {
      ctx.clearRect(0, 0, w, h)
      for (const b of blobs) {
        b.x += b.vx * dt
        if (b.x < -b.r) b.x = w + b.r
        if (b.x > w + b.r) b.x = -b.r
        const g = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r)
        g.addColorStop(0, `rgba(60,60,58,${b.a})`)
        g.addColorStop(1, 'rgba(60,60,58,0)')
        ctx.fillStyle = g
        ctx.fillRect(b.x - b.r, b.y - b.r, b.r * 2, b.r * 2)
      }
    }
  }
}

function glowScene(kind: 'sparks' | 'stars', w: number, h: number): Scene {
  const make = (initial: boolean) => ({
    x: rand(0, w),
    y: initial ? rand(0, h) : h + 10,
    r: kind === 'stars' ? rand(3, 7) : rand(1.2, 2.6),
    vy: kind === 'stars' ? rand(6, 14) : rand(10, 26),
    phase: rand(0, TAU),
    tw: rand(1, 2.5)
  })
  const items = Array.from({ length: kind === 'stars' ? 16 : 34 }, () => make(true))
  let t = 0
  const star = (ctx: CanvasRenderingContext2D, x: number, y: number, r: number) => {
    ctx.beginPath()
    for (let i = 0; i < 10; i++) {
      const rr = i % 2 ? r * 0.42 : r
      const a = -Math.PI / 2 + (i * Math.PI) / 5
      ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr)
    }
    ctx.closePath()
    ctx.fill()
  }
  return {
    step(ctx, w, h, dt) {
      t += dt
      ctx.clearRect(0, 0, w, h)
      for (const p of items) {
        p.y -= p.vy * dt
        if (p.y < -10) Object.assign(p, make(false))
        const a = 0.35 + 0.45 * (0.5 + 0.5 * Math.sin(t * p.tw + p.phase))
        ctx.fillStyle = `rgba(242,190,70,${a})`
        ctx.shadowColor = 'rgba(255,200,80,0.8)'
        ctx.shadowBlur = kind === 'stars' ? 8 : 6
        if (kind === 'stars') star(ctx, p.x, p.y, p.r)
        else {
          ctx.beginPath()
          ctx.arc(p.x + Math.sin(t + p.phase) * 6, p.y, p.r, 0, TAU)
          ctx.fill()
        }
      }
      ctx.shadowBlur = 0
    }
  }
}

function makeScene(kind: Particles, w: number, h: number): Scene {
  switch (kind) {
    case 'leaves':
    case 'petals':
      return fallingScene(kind, w, h)
    case 'matrix':
      return matrixScene(w)
    case 'rain':
      return rainScene(w, h)
    case 'mist':
      return mistScene(w, h)
    case 'sparks':
    case 'stars':
      return glowScene(kind, w, h)
  }
}

/**
 * Condensation on the glass: the pointer wipes it away and it slowly mists
 * over again.
 */
function useFog(ref: RefObject<HTMLCanvasElement | null>, on: boolean) {
  useEffect(() => {
    const c = ref.current
    if (!on || !c) return
    const ctx = c.getContext('2d')!
    const scale = 0.5 // fog is soft; half resolution is plenty
    const fill = (a: number) => {
      ctx.globalCompositeOperation = 'source-over'
      ctx.fillStyle = `rgba(200,214,232,${a})`
      ctx.fillRect(0, 0, c.width, c.height)
    }
    const resize = () => {
      c.width = window.innerWidth * scale
      c.height = window.innerHeight * scale
      fill(0.5)
    }
    resize()
    let last: { x: number; y: number } | null = null
    const wipe = (e: PointerEvent) => {
      const r = c.getBoundingClientRect()
      const p = { x: (e.clientX - r.left) * scale, y: (e.clientY - r.top) * scale }
      ctx.globalCompositeOperation = 'destination-out'
      ctx.lineCap = 'round'
      ctx.lineWidth = 46 * scale * 2
      ctx.strokeStyle = 'rgba(0,0,0,0.5)'
      ctx.beginPath()
      ctx.moveTo((last ?? p).x, (last ?? p).y)
      ctx.lineTo(p.x, p.y)
      ctx.stroke()
      last = p
    }
    const leave = () => (last = null)
    let raf = 0
    let t = performance.now()
    const regrow = (now: number) => {
      raf = requestAnimationFrame(regrow)
      if (now - t < 120) return
      t = now
      fill(0.012)
    }
    raf = requestAnimationFrame(regrow)
    window.addEventListener('pointermove', wipe, { passive: true })
    document.addEventListener('pointerleave', leave)
    window.addEventListener('resize', resize)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('pointermove', wipe)
      document.removeEventListener('pointerleave', leave)
      window.removeEventListener('resize', resize)
    }
  }, [on]) // eslint-disable-line react-hooks/exhaustive-deps
}

export function SkinBackdrop({ particles, motion, art }: { particles?: Particles; motion: boolean; art: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas || !particles) return
    const ctx = canvas.getContext('2d')!
    let w = 0
    let h = 0
    let scene: Scene | null = null
    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      w = window.innerWidth
      h = window.innerHeight
      canvas.width = w * dpr
      canvas.height = h * dpr
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      scene = makeScene(particles, w, h)
    }
    resize()
    window.addEventListener('resize', resize)
    const still = !motion || matchMedia('(prefers-reduced-motion: reduce)').matches
    let raf = 0
    if (still) {
      // One settled frame, so the art is there without the motion.
      for (let i = 0; i < 40; i++) scene!.step(ctx, w, h, 0.05)
    } else {
      let last = performance.now()
      const loop = (now: number) => {
        raf = requestAnimationFrame(loop)
        // 30 fps keeps the background light on the CPU.
        if (now - last < 32) return
        scene!.step(ctx, w, h, Math.min(0.1, (now - last) / 1000))
        last = now
      }
      raf = requestAnimationFrame(loop)
    }
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', resize)
    }
  }, [particles, motion])
  const fogRef = useRef<HTMLCanvasElement>(null)
  useFog(fogRef, particles === 'rain')
  return (
    <div className="skin-backdrop" aria-hidden>
      {/* Our own static SVG from skinArt.ts, never user or agent content. */}
      <div className="skin-art" dangerouslySetInnerHTML={{ __html: art }} />
      {particles && <canvas ref={ref} className="skin-particles" />}
      {particles === 'rain' && <canvas ref={fogRef} className="skin-fog" />}
      <div className="skin-veil" />
    </div>
  )
}
