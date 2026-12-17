import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { KiroFile, KiroTree } from '../shared/ipc'
import { getPrefs } from './prefs'

export function globalKiroDir(): string {
  return process.env.KIRO_HOME || join(homedir(), '.kiro')
}

const CATEGORIES = ['agents', 'steering', 'skills', 'hooks', 'prompts', 'settings', 'specs', 'powers', 'workflows', 'workspace-roots']
const MAX_FILES = 800

function walk(root: string, dir: string, category: string, out: KiroFile[], depth: number) {
  if (depth > 4 || out.length >= MAX_FILES) return
  let entries: import('node:fs').Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (e.name.startsWith('.') && e.name !== '.gitkeep') continue
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(root, p, category, out, depth + 1)
    else if (e.isFile()) out.push({ path: p, rel: relative(root, p), category })
    if (out.length >= MAX_FILES) return
  }
}

export function kiroTree(root: string): KiroTree {
  const files: KiroFile[] = []
  const exists = existsSync(root)
  if (exists) {
    for (const c of CATEGORIES) walk(root, join(root, c), c, files, 0)
  }
  return { root, exists, files }
}

/** Roots the renderer may read and write: ~/.kiro and each open workspace's .kiro. */
function allowedRoots(): string[] {
  const roots = [globalKiroDir()]
  for (const w of getPrefs().workspaces) roots.push(join(w.path, '.kiro'), join(w.path, 'AGENTS.md'))
  return roots.map((r) => resolve(r))
}

function real(p: string): string {
  // Resolve symlinks on the longest existing prefix so a link inside .kiro
  // cannot point the write somewhere else.
  let cur = p
  const tail: string[] = []
  while (!existsSync(cur)) {
    tail.unshift(cur.slice(dirname(cur).length + 1))
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return join(realpathSync(cur), ...tail)
}

export function assertAllowed(p: string): string {
  if (typeof p !== 'string' || !isAbsolute(p)) throw new Error('Path must be absolute')
  const target = real(resolve(p))
  for (const root of allowedRoots()) {
    const r = real(root)
    if (target === r || target.startsWith(r + sep)) return target
  }
  throw new Error('Path is outside the Kiro configuration folders')
}

export function readKiroFile(p: string): string {
  const t = assertAllowed(p)
  if (statSync(t).size > 4 * 1024 * 1024) throw new Error('File is too large to edit here')
  return readFileSync(t, 'utf8')
}

export function writeKiroFile(p: string, content: string): void {
  const t = assertAllowed(p)
  mkdirSync(dirname(t), { recursive: true })
  writeFileSync(t, content)
}

const SKIP = new Set(['node_modules', '.git', 'dist', 'out', 'build', 'target', '.next', '.venv', '__pycache__'])
const fileCache = new Map<string, { at: number; files: string[] }>()

/** Workspace file list for @-mentions. Uses git when available so .gitignore applies. */
export async function listWorkspaceFiles(cwd: string): Promise<string[]> {
  const hit = fileCache.get(cwd)
  if (hit && Date.now() - hit.at < 30_000) return hit.files
  const files = await new Promise<string[]>((res) => {
    execFile(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard'],
      { cwd, maxBuffer: 32 * 1024 * 1024, timeout: 10_000 },
      (err, stdout) => {
        if (!err) return res(stdout.split('\n').filter(Boolean).slice(0, 20_000))
        const out: string[] = []
        const visit = (dir: string, depth: number) => {
          if (depth > 8 || out.length > 5000) return
          let entries: import('node:fs').Dirent[]
          try {
            entries = readdirSync(dir, { withFileTypes: true })
          } catch {
            return
          }
          for (const e of entries) {
            if (SKIP.has(e.name) || (e.name.startsWith('.') && e.name !== '.kiro')) continue
            const p = join(dir, e.name)
            if (e.isDirectory()) visit(p, depth + 1)
            else out.push(relative(cwd, p))
          }
        }
        visit(cwd, 0)
        res(out)
      }
    )
  })
  fileCache.set(cwd, { at: Date.now(), files })
  return files
}
