// Skins are complete looks: colours, background art, borders, fonts and
// motion. A skin fixes its own light or dark tone, so the theme switch does
// not affect it. Styles live in skins.css under [data-skin='<id>'].

import type { SkinId } from '../../../shared/ipc'
import { tk } from './i18n'

export type Particles = 'leaves' | 'petals' | 'matrix' | 'rain' | 'mist' | 'sparks' | 'stars'

export interface Skin {
  id: SkinId
  name: string
  desc: string
  tone: 'light' | 'dark'
  particles?: Particles
  /** Native window blur behind the page (macOS vibrancy). */
  vibrancy?: boolean
  /** Background of the picker card. */
  preview: string
  /** Mottos shown in turn on a banner in the sidebar. Not translated. */
  slogans?: string[]
}

export const SKINS: Skin[] = [
  {
    id: 'none',
    name: tk('No skin'),
    desc: tk('Plain look that follows the theme setting'),
    tone: 'light',
    preview: 'linear-gradient(135deg, #ffffff 0 50%, #161618 50% 100%)'
  },
  {
    id: 'bamboo',
    name: tk('Bamboo grove'),
    desc: tk('Fresh greens, bamboo stalks and drifting leaves'),
    tone: 'light',
    particles: 'leaves',
    preview: 'linear-gradient(160deg, #f3f8ea, #cfe3b8 60%, #6f9e54)'
  },
  {
    id: 'ink',
    name: tk('Ink wash'),
    desc: tk('Rice paper, misty ink mountains and a red seal'),
    tone: 'light',
    particles: 'mist',
    preview: 'linear-gradient(180deg, #f4f0e6 0 55%, #b8b5ad 75%, #4a4a48)'
  },
  {
    id: 'chinese',
    name: tk('Chinese classic'),
    desc: tk('Lacquer red, gold fretwork and auspicious clouds'),
    tone: 'light',
    particles: 'sparks',
    preview: 'linear-gradient(135deg, #7d1414 0 34%, #d6a84a 34% 38%, #fbf3e4 38%)'
  },
  {
    id: 'party',
    name: tk('Party and government'),
    desc: tk('Solemn red and gold with golden stars'),
    tone: 'light',
    particles: 'stars',
    preview: 'linear-gradient(180deg, #c8102e 0 40%, #f2c14e 40% 44%, #fffaf2 44%)',
    slogans: ['永远跟党走', '听党指挥 能打胜仗 作风优良', '不忘初心 牢记使命', '全心全意为人民服务', '撸起袖子加油干', '实干兴邦']
  },
  {
    id: 'hacker',
    name: tk('Hacker terminal'),
    desc: tk('Green phosphor on black, code rain and scanlines'),
    tone: 'dark',
    particles: 'matrix',
    preview: 'repeating-linear-gradient(0deg, #021a08 0 2px, #031f0b 2px 4px), #000'
  },
  {
    id: 'sakura',
    name: tk('Cherry blossom'),
    desc: tk('Soft pink, blossom branches and falling petals'),
    tone: 'light',
    particles: 'petals',
    preview: 'linear-gradient(160deg, #fff5f8, #ffd6e4 60%, #f7a1bf)'
  },
  {
    id: 'rainglass',
    name: tk('Rainy night glass'),
    desc: tk('Liquid glass over city lights and night rain'),
    tone: 'dark',
    particles: 'rain',
    vibrancy: true,
    preview:
      'radial-gradient(circle at 25% 65%, rgba(255,170,80,.7) 0 6%, transparent 14%), radial-gradient(circle at 70% 40%, rgba(90,170,255,.6) 0 5%, transparent 13%), linear-gradient(180deg, #0b1424, #1a2438)'
  }
]

export function skinOf(id: string | undefined): Skin {
  return SKINS.find((s) => s.id === id) || SKINS[0]
}
