// Local wake triggers for digital employees: file snapshots and check scripts.
// Nothing here calls a model.

import { spawn } from 'node:child_process'
import { lstatSync, readdirSync, statSync, type Dirent } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { WatchProblem } from '../../shared/employee.ts'

/** Absolute file path to [mtimeMs, size]. */
export type Snapshot = Record<string, [number, number]>

export interface SnapshotDiff {
  added: string[]
  modified: string[]
  removed: string[]
}

// Skipped below a watched root (a watched root itself is always read).
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'build', 'target', '.next', '.venv', '__pycache__'])
const MAX_ENTRIES = 20_000
const MAX_DEPTH = 12
const MAX_REASON = 4000

export function resolvePath(cwd: string, p: string): string {
  const expanded = p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p
  return resolve(cwd, expanded)
}

/** Whether a script spells out the folder: in full, or from the home folder. */
export function mentionsFolder(script: string, folder: string, home = homedir()): boolean {
  const rest = folder.startsWith(home + sep) ? folder.slice(home.length + 1) : undefined
  const spellings = [folder, ...(rest === undefined ? [] : ['~', '$HOME', '${HOME}'].map((h) => `${h}/${rest}`))]
  // Not the start of a longer name, such as folder-old.
  return spellings.some((s) => new RegExp(`${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_.-])`, 'u').test(script))
}

/**
 * Files under the watched paths (files or directories). Symlinked directories
 * are not followed; a missing path contributes nothing. What cannot be seen
 * (missing, unreadable or past the entry cap) is added to `problems`, with
 * absolute paths.
 */
export function takeSnapshot(cwd: string, paths: string[], problems: WatchProblem[] = [], maxEntries = MAX_ENTRIES): Snapshot {
  const snap: Snapshot = {}
  let seen = 0
  let root = cwd
  const walk = (dir: string, depth: number) => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      // A folder that just vanished is a change, not a problem.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') problems.push({ path: dir, problem: 'unreadable' })
      return
    }
    // A stable order keeps the entry cap from making up changes.
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const d of entries) {
      if (++seen > maxEntries) {
        if (seen === maxEntries + 1) problems.push({ path: root, problem: 'too-large' })
        return
      }
      const p = join(dir, d.name)
      if (d.isDirectory()) {
        if (depth < MAX_DEPTH && !SKIP_DIRS.has(d.name)) walk(p, depth + 1)
        continue
      }
      if (d.name === '.DS_Store') continue
      try {
        let st = lstatSync(p)
        if (st.isSymbolicLink()) {
          const target = statSync(p, { throwIfNoEntry: false })
          if (target?.isFile()) st = target
          else if (target?.isDirectory() && SKIP_DIRS.has(d.name)) continue
        } else if (!st.isFile()) continue
        snap[p] = [st.mtimeMs, st.size]
      } catch {
        // Gone since the directory was listed.
      }
    }
  }
  for (const raw of paths) {
    root = resolvePath(cwd, raw)
    try {
      const st = statSync(root)
      if (st.isDirectory()) walk(root, 1)
      else if (st.isFile()) snap[root] = [st.mtimeMs, st.size]
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      problems.push({ path: root, problem: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable' })
    }
  }
  return snap
}

export function diffSnapshots(a: Snapshot, b: Snapshot): SnapshotDiff {
  const keys = Object.keys(b).sort()
  return {
    added: keys.filter((p) => !(p in a)),
    modified: keys.filter((p) => p in a && (a[p][0] !== b[p][0] || a[p][1] !== b[p][1])),
    removed: Object.keys(a)
      .filter((p) => !(p in b))
      .sort()
  }
}

export function isEmptyDiff(d: SnapshotDiff): boolean {
  return !d.added.length && !d.modified.length && !d.removed.length
}

export function filterDiff(d: SnapshotDiff, keep: (path: string) => boolean): SnapshotDiff {
  return { added: d.added.filter(keep), modified: d.modified.filter(keep), removed: d.removed.filter(keep) }
}

/** A path as shown to the agent and the user: relative inside the workspace. */
export function pathLabel(p: string, cwd: string): string {
  const r = relative(cwd, p)
  const short = r && r.split(sep)[0] !== '..' && !isAbsolute(r) ? r : p
  // File names go into the agent's prompt: keep them on one line.
  return short.replace(/[\x00-\x1f\x7f]/g, '?')
}

/** One line per changed file, relative to the workspace: 'added inbox/a.txt'. */
export function changeLines(diff: SnapshotDiff, cwd: string): string[] {
  return (['added', 'modified', 'removed'] as const).flatMap((what) => diff[what].map((p) => `${what} ${pathLabel(p, cwd)}`))
}

/** At most 20 changes, plus a count of the rest: the short form for the wake history. */
export function describeChanges(lines: string[]): string {
  const more = lines.length - 20
  return lines.slice(0, 20).join(', ') + (more > 0 ? `, and ${more} more` : '')
}

/**
 * The `max` changes that have waited longest (removals first, then the oldest
 * modification time in `current`) and the paths of the rest, so that files which
 * keep changing cannot crowd out the others round after round.
 */
export function splitDiff(diff: SnapshotDiff, max: number, current: Snapshot): { first: SnapshotDiff; rest: Set<string> } {
  const mtime = (p: string) => current[p]?.[0] ?? 0
  const rest = new Set([...diff.removed, ...diff.added, ...diff.modified].sort((a, b) => mtime(a) - mtime(b)).slice(max))
  return { first: filterDiff(diff, (p) => !rest.has(p)), rest }
}

/**
 * Runs a POSIX sh check script. Resolves with the trimmed stdout (the wake
 * reason) or null when it printed nothing; rejects on failure or timeout.
 */
export function runCheckScript(
  script: string,
  opts: { cwd: string; env?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal }
): Promise<string | null> {
  const { cwd, env, timeoutMs = 60_000, signal } = opts
  if (process.platform === 'win32') return Promise.reject(new Error('Check scripts are not supported on Windows'))
  if (signal?.aborted) return Promise.reject(new Error('Check script was cancelled'))
  return new Promise((resolve, reject) => {
    // Its own process group, so a timeout also ends whatever the script started.
    const child = spawn('/bin/sh', ['-c', script], { cwd, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    let failure = ''
    let lingering: NodeJS.Timeout | undefined
    const killGroup = () => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL')
      } catch {
        // Already gone.
      }
    }
    const stop = (why: string) => {
      failure = why
      killGroup()
    }
    const timer = setTimeout(() => stop(`timed out after ${Math.ceil(timeoutMs / 1000)}s`), timeoutMs)
    const abort = () => stop('was cancelled')
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout.setEncoding('utf8').on('data', (c: string) => {
      if (out.length < 64 * 1024) out += c
    })
    child.stderr.setEncoding('utf8').on('data', (c: string) => (err = (err + c).slice(-300)))
    // A background job left by the script would keep the pipes open.
    child.on('exit', () => (lingering = setTimeout(killGroup, 500)))
    const settle = (finish: () => void) => {
      clearTimeout(timer)
      clearTimeout(lingering)
      signal?.removeEventListener('abort', abort)
      finish()
    }
    child.on('error', (e) => settle(() => reject(new Error(`Check script could not start: ${e.message}`))))
    child.on('close', (code, sig) =>
      settle(() => {
        const tail = err.trim() ? `: ${err.trim()}` : ''
        if (failure) reject(new Error(`Check script ${failure}${tail}`))
        else if (code !== 0) reject(new Error(`Check script failed (${code === null ? sig : `exit ${code}`})${tail}`))
        else resolve(out.trim().slice(0, MAX_REASON) || null)
      })
    )
  })
}

/** Local calendar day, YYYY-MM-DD. */
export function dayKey(ts: number): string {
  const d = new Date(ts)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}
