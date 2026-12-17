import type { KiroApi } from '../../../preload/index'
import { t as tr } from './i18n'

declare global {
  interface Window {
    kiro: KiroApi
  }
}

export const api = window.kiro

export function basename(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || p
}

export function relTime(iso?: string | number | null): string {
  if (!iso) return ''
  const t = typeof iso === 'number' ? iso : Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 60) return tr('now')
  if (s < 3600) return tr('{n}m', { n: Math.floor(s / 60) })
  if (s < 86400) return tr('{n}h', { n: Math.floor(s / 3600) })
  if (s < 86400 * 7) return tr('{n}d', { n: Math.floor(s / 86400) })
  return new Date(t).toLocaleDateString()
}

export function fmtMs(ms?: number): string {
  if (ms == null) return ''
  if (ms < 1000) return `${ms}ms`
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1)}s`
  return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`
}

/** Run a kiro-cli subcommand; throws with stderr on a non-zero exit. */
export async function cli(args: string[], cwd?: string): Promise<string> {
  const r = await api.cli.run(args, cwd)
  if (!r.ok) throw new Error(r.error.message)
  if (r.result.code !== 0) throw new Error((r.result.stderr || r.result.stdout || `exit ${r.result.code}`).trim())
  return r.result.stdout
}

export async function cliJson<T = any>(args: string[], cwd?: string): Promise<T | null> {
  const out = await cli(args, cwd)
  try {
    return JSON.parse(out)
  } catch {
    return null
  }
}

/** Path relative to the workspace when it is inside it. */
export function relPath(cwd: string | undefined, p: string): string {
  if (!cwd || !p) return p
  const base = cwd.replace(/[\\/]+$/, '')
  return p.startsWith(base + '/') || p.startsWith(base + '\\') ? p.slice(base.length + 1) : p
}
