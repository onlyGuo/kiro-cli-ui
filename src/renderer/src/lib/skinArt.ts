// Background art for skins, drawn as SVG so there are no image assets.
// Random parts use a fixed seed, so the art looks the same every launch.

import type { SkinId } from '../../../shared/ipc'

function seeded(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

const svg = (cls: string, viewBox: string, body: string, par = 'xMidYMid slice') =>
  `<svg class="${cls}" xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" preserveAspectRatio="${par}">${body}</svg>`

/** A ridge line across `width`, from summed sines. */
function ridge(rnd: () => number, width: number, base: number, amp: number, steps = 60): string {
  const waves = Array.from({ length: 4 }, (_, i) => ({ f: (i + 1) * (0.6 + rnd()) * 0.004, p: rnd() * 6.28, a: amp / (i + 1) }))
  let d = `M0 ${base}`
  for (let i = 0; i <= steps; i++) {
    const x = (width * i) / steps
    const y = base - waves.reduce((s, w) => s + Math.abs(Math.sin(x * w.f + w.p)) * w.a, 0)
    d += ` L${x.toFixed(0)} ${y.toFixed(0)}`
  }
  return d
}

function bamboo(): string {
  const rnd = seeded(7)
  const stalk = (x: number, w: number, op: number, lean: number) => {
    let g = `<g opacity="${op}" transform="skewX(${lean})">`
    g += `<rect x="${x}" y="-20" width="${w}" height="960" rx="${w / 3}" fill="url(#bs)"/>`
    for (let y = 60 + rnd() * 80; y < 920; y += 150 + rnd() * 50) {
      g += `<rect x="${x - 2}" y="${y}" width="${w + 4}" height="${Math.max(3, w / 5)}" rx="2" fill="#3d6b2c" opacity=".75"/>`
      // Twigs with leaves at some nodes.
      if (rnd() > 0.45) {
        const dir = rnd() > 0.5 ? 1 : -1
        const bx = x + (dir > 0 ? w : 0)
        g += `<path d="M${bx} ${y} q${dir * 30} -14 ${dir * 70} -40" stroke="#4d7d38" stroke-width="2" fill="none"/>`
        for (let k = 0; k < 4; k++) {
          const lx = bx + dir * (20 + k * 14)
          const ly = y - 8 - k * 9
          const len = 46 + rnd() * 30
          const ang = dir * (20 + rnd() * 50)
          g += `<path transform="translate(${lx} ${ly}) rotate(${ang})" d="M0 0 q${len * 0.5} -9 ${len} 0 q-${len * 0.5} 9 -${len} 0z" fill="#5f9446" opacity=".85"/>`
        }
      }
    }
    return g + '</g>'
  }
  const defs = `<defs><linearGradient id="bs" x1="0" x2="1"><stop offset="0" stop-color="#5e9445"/><stop offset=".45" stop-color="#9cc47a"/><stop offset="1" stop-color="#4f803a"/></linearGradient></defs>`
  const right = svg('art-right', '0 0 420 900', defs + stalk(250, 26, 0.55, -2) + stalk(330, 34, 0.7, 1) + stalk(395, 20, 0.45, -1), 'xMaxYMax slice')
  const left = svg('art-left', '0 0 300 900', defs + stalk(30, 16, 0.22, 2) + stalk(110, 12, 0.16, -1), 'xMinYMax slice')
  return left + right
}

function ink(): string {
  const rnd = seeded(11)
  const layers = [
    { base: 560, amp: 170, op: 0.16, blur: 5 },
    { base: 640, amp: 150, op: 0.26, blur: 2.5 },
    { base: 720, amp: 120, op: 0.42, blur: 0.8 }
  ]
  let body = `<defs>
    <linearGradient id="im" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1d1d1b"/><stop offset=".55" stop-color="#55534e" stop-opacity=".55"/><stop offset="1" stop-color="#8b877d" stop-opacity="0"/></linearGradient>
    ${layers.map((l, i) => `<filter id="ib${i}"><feGaussianBlur stdDeviation="${l.blur}"/></filter>`).join('')}
  </defs>`
  body += `<circle cx="1180" cy="170" r="64" fill="#c0392b" opacity=".18"/>`
  layers.forEach((l, i) => {
    body += `<path d="${ridge(rnd, 1600, l.base, l.amp)} L1600 900 L0 900 Z" fill="url(#im)" opacity="${l.op}" filter="url(#ib${i})"/>`
  })
  // A few birds far away.
  for (let i = 0; i < 4; i++) {
    const x = 900 + rnd() * 260
    const y = 200 + rnd() * 90
    const s = 6 + rnd() * 6
    body += `<path d="M${x} ${y} q${s} -${s * 0.7} ${s * 2} 0 q${s} -${s * 0.7} ${s * 2} 0" stroke="#2b2b29" stroke-width="1.4" fill="none" opacity=".55"/>`
  }
  const seal = `<div class="art-seal">墨韵</div>`
  return svg('art-full', '0 0 1600 900', body, 'xMidYMax slice') + seal
}

/** One auspicious cloud: rolling curls on a base line. */
function cloud(x: number, y: number, s: number, color: string, op: number): string {
  return `<g transform="translate(${x} ${y}) scale(${s})" fill="none" stroke="${color}" stroke-width="3" stroke-linecap="round" opacity="${op}">
    <path d="M0 40 C 0 10, 40 0, 55 25 C 60 -5, 110 -8, 115 25 C 135 5, 175 15, 165 40 Z" fill="${color}" fill-opacity=".12"/>
    <path d="M30 36 c0 -14 18 -14 18 -2 c0 8 -10 8 -10 2"/>
    <path d="M78 30 c0 -18 24 -18 24 -2 c0 10 -13 10 -13 2"/>
    <path d="M130 36 c0 -12 16 -12 16 -1 c0 7 -9 7 -9 1"/>
    <path d="M-20 52 L 190 52"/>
  </g>`
}

function chinese(): string {
  let body = ''
  body += cloud(40, 70, 1.4, '#c9973c', 0.55)
  body += cloud(1240, 120, 1.1, '#c9973c', 0.45)
  body += cloud(1100, 760, 1.6, '#b3261e', 0.25)
  body += cloud(240, 800, 1.2, '#c9973c', 0.35)
  // A moon gate with lattice, faint, behind the content.
  let lattice = ''
  for (let i = -5; i <= 5; i++) lattice += `<path d="M${800 + i * 40} 150 V 650 M 500 ${400 + i * 40} H 1100" />`
  body += `<defs><clipPath id="mg"><circle cx="800" cy="400" r="250"/></clipPath></defs>
    <circle cx="800" cy="400" r="256" fill="none" stroke="#b3261e" stroke-width="10" opacity=".08"/>
    <g clip-path="url(#mg)" stroke="#b3261e" stroke-width="3" opacity=".05">${lattice}</g>`
  return svg('art-full', '0 0 1600 900', body)
}

/**
 * 党徽: the hammer and sickle in a 100×100 box. The hammer is drawn twice,
 * first wider in the background colour, so it stands apart from the sickle.
 */
function partyEmblem(gold: string, gap: string): string {
  return `<path d="M21.72 74.28A40 40 0 1 0 37.64 7.96A31.5 31.5 0 1 1 25.10 60.19Z" fill="${gold}"/><path d="M22.21 68.84L11.41 83.24" stroke="${gold}" stroke-width="8.99" stroke-linecap="round"/><path d="M24.01 66.44L20.71 70.84" stroke="${gold}" stroke-width="15.99"/><path d="M38 39L83 86" stroke="${gap}" stroke-width="13" stroke-linecap="square"/><g transform="translate(31.5 32.5) rotate(46)"><path d="M-10.5 -19.5H10.5V8.5L7.5 15.5H-7.5L-10.5 8.5Z" fill="${gap}"/></g><path d="M38 39L83 86" stroke="${gold}" stroke-width="8" stroke-linecap="square"/><g transform="translate(31.5 32.5) rotate(46)"><path d="M-8.0 -17.0H8.0V6.0L5.0 13.0H-5.0L-8.0 6.0Z" fill="${gold}"/></g>`
}

function party(): string {
  const rnd = seeded(3)
  // Rays of light from the emblem near the top.
  const [ox, oy] = [940, 150]
  let rays = ''
  for (let i = 0; i < 36; i++) {
    const a = (Math.PI * 2 * (i + 0.5)) / 36
    const a2 = a - Math.PI / 72
    const end = (t: number) => `${(ox + Math.cos(t) * 1600).toFixed(0)} ${(oy - Math.sin(t) * 1600).toFixed(0)}`
    rays += `<path d="M${ox} ${oy} L${end(a)} L${end(a2)}Z"/>`
  }
  // The Great Wall along a ridge: a wall line with crenellations and towers.
  const pts: [number, number][] = []
  for (let i = 0; i <= 80; i++) {
    const x = (1600 * i) / 80
    pts.push([x, 760 - Math.sin(x * 0.004 + 1) * 60 - Math.sin(x * 0.011) * 25])
  }
  let wall = `M${pts[0][0]} ${pts[0][1]}`
  for (const [x, y] of pts) wall += ` L${x.toFixed(0)} ${y.toFixed(0)}`
  let teeth = ''
  for (let i = 0; i < pts.length; i += 1) {
    const [x, y] = pts[i]
    teeth += `<rect x="${x - 4}" y="${y - 9}" width="8" height="9"/>`
    if (i % 16 === 8) teeth += `<rect x="${x - 16}" y="${y - 44}" width="32" height="44"/><rect x="${x - 20}" y="${y - 50}" width="40" height="6"/>`
  }
  const hills = `<path d="${ridge(rnd, 1600, 820, 90)} L1600 900 L0 900Z" fill="#c8102e" opacity=".07"/>`
  // Two silk ribbons sweeping across, red with gold edges.
  const ribbon = (y: number, amp: number, thick: number, phase: number) => {
    let top = `M-50 ${y}`
    let bottom = ''
    const n = 40
    for (let i = 0; i <= n; i++) {
      const x = -50 + (1700 * i) / n
      const yy = y + Math.sin(i / 6 + phase) * amp
      top += ` L${x.toFixed(0)} ${yy.toFixed(0)}`
    }
    for (let i = n; i >= 0; i--) {
      const x = -50 + (1700 * i) / n
      const yy = y + Math.sin(i / 6 + phase) * amp + thick * (0.6 + 0.4 * Math.cos(i / 5 + phase))
      bottom += ` L${x.toFixed(0)} ${yy.toFixed(0)}`
    }
    return `<path d="${top}${bottom} Z" fill="url(#rib)"/><path d="${top}" fill="none" stroke="#f2c14e" stroke-width="2.5"/>`
  }
  const defs = `<defs><linearGradient id="rib" x1="0" x2="1"><stop offset="0" stop-color="#e3243b"/><stop offset=".5" stop-color="#b00d26"/><stop offset="1" stop-color="#e3243b"/></linearGradient></defs>`
  // The motto as a large watermark, in Song type like official banners.
  const motto = `<text x="940" y="460" text-anchor="middle" font-family="Songti SC, STSong, SimSun, serif" font-weight="700" font-size="120" letter-spacing="24" fill="#c8102e" opacity=".055">永远跟党走</text>`
  // The emblem where the rays meet.
  const emblem = `<g transform="translate(${ox - 100} ${oy - 100}) scale(2)" opacity=".13">${partyEmblem('#e0a92a', '#fffaf2')}</g>`
  return svg(
    'art-full',
    '0 0 1600 900',
    `${defs}<g fill="#f2c14e" opacity=".08">${rays}</g>${emblem}${motto}${hills}<g fill="#c8102e" opacity=".2"><path d="${wall} L1600 900 L0 900Z"/>${teeth}</g><g opacity=".85">${ribbon(835, 22, 34, 0)}</g><g opacity=".45">${ribbon(870, 18, 22, 2)}</g>`,
    'xMidYMax slice'
  )
}

function sakura(): string {
  const rnd = seeded(5)
  const flower = (x: number, y: number, r: number, rot: number) => {
    let petals = ''
    for (let i = 0; i < 5; i++) {
      petals += `<path transform="rotate(${i * 72})" d="M0 0 C ${r * 0.6} -${r * 0.4}, ${r * 0.7} -${r}, ${r * 0.12} -${r * 1.1} L0 -${r * 0.95} L-${r * 0.12} -${r * 1.1} C -${r * 0.7} -${r}, -${r * 0.6} -${r * 0.4}, 0 0Z"/>`
    }
    return `<g transform="translate(${x} ${y}) rotate(${rot})" fill="#ffc4d6" stroke="#f497b6" stroke-width=".8">${petals}<circle r="${r * 0.22}" fill="#e05a87" stroke="none"/></g>`
  }
  // A branch reaching in from the top right.
  const branch = 'M1650 -20 C 1450 80, 1350 120, 1180 150 C 1080 170, 1000 220, 930 260'
  const twig1 = 'M1380 105 C 1340 170, 1300 200, 1240 230'
  const twig2 = 'M1180 150 C 1150 100, 1120 80, 1070 70'
  let blossoms = ''
  const along = [
    [1500, 60], [1430, 92], [1330, 125], [1250, 140], [1160, 158], [1080, 180], [1010, 215], [950, 250],
    [1340, 175], [1290, 205], [1245, 228], [1140, 110], [1095, 78]
  ]
  for (const [x, y] of along) blossoms += flower(x + rnd() * 20 - 10, y + rnd() * 20 - 10, 12 + rnd() * 9, rnd() * 72)
  return svg(
    'art-full',
    '0 0 1600 900',
    `<g stroke="#6b3f37" fill="none" stroke-linecap="round" opacity=".8"><path d="${branch}" stroke-width="9"/><path d="${twig1}" stroke-width="4"/><path d="${twig2}" stroke-width="3.5"/></g>${blossoms}`,
    'xMaxYMin slice'
  )
}

function rainglass(): string {
  const rnd = seeded(9)
  const colors = ['#ffb35c', '#ff8a4c', '#ffd48a', '#ff5f6d', '#6fb8ff', '#78e0d8', '#ffffff']
  let lights = ''
  for (let i = 0; i < 46; i++) {
    const x = rnd() * 1600
    const y = 420 + rnd() * 480
    const r = 14 + rnd() * 46
    lights += `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${r.toFixed(0)}" fill="${colors[(rnd() * colors.length) | 0]}" opacity="${(0.18 + rnd() * 0.4).toFixed(2)}"/>`
  }
  // A few far, high lights: windows of towers.
  for (let i = 0; i < 18; i++) {
    lights += `<circle cx="${(rnd() * 1600).toFixed(0)}" cy="${(180 + rnd() * 240).toFixed(0)}" r="${(4 + rnd() * 9).toFixed(0)}" fill="#ffd48a" opacity="${(0.2 + rnd() * 0.3).toFixed(2)}"/>`
  }
  return svg(
    'art-full',
    '0 0 1600 900',
    `<defs><filter id="rb" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="16"/></filter></defs><g filter="url(#rb)">${lights}</g>`
  )
}

const ART: Partial<Record<SkinId, () => string>> = { bamboo, ink, chinese, party, sakura, rainglass }
const cache = new Map<SkinId, string>()

export function skinArt(id: SkinId): string {
  if (!cache.has(id)) cache.set(id, ART[id]?.() ?? '')
  return cache.get(id)!
}
