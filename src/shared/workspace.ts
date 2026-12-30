// The folders of a sidebar project. Shared by the main process and the
// renderer: no node or electron imports.

import type { WorkspacePref } from './ipc.ts'

/** What project settings change besides the main folder. */
export type WorkspacePatch = Partial<Omit<WorkspacePref, 'path' | 'previousPaths'>>

/** The project with `patch` applied, as prefs keep it. */
export function patchWorkspace(ws: WorkspacePref, patch: WorkspacePatch): WorkspacePref {
  const next: WorkspacePref = { ...ws, ...patch }
  if (patch.name !== undefined) next.name = patch.name.trim() || folderName(ws.path)
  // Drop cleared overrides so the file stays tidy and "follow global" is explicit.
  for (const k of ['approvalPreset', 'sandbox', 'pinned'] as const) if (next[k] === undefined || next[k] === false) delete next[k]
  if (!next.extraFolders?.length) delete next.extraFolders
  return next
}

/** The project's extra folders, without repeats and without the main folder. */
export function extraFolders(ws: WorkspacePref): string[] {
  return [...new Set(ws.extraFolders)].filter((f) => f !== ws.path)
}

/**
 * The folders whose sessions belong to the project: the main folder, then the
 * earlier main folders that no project has as its main folder now.
 */
export function sessionPaths(ws: WorkspacePref, all: WorkspacePref[]): string[] {
  const taken = new Set([ws.path, ...all.map((w) => w.path)])
  return [ws.path, ...new Set(ws.previousPaths?.filter((p) => !taken.has(p)))]
}

/**
 * The projects after the one at `from` moves to the folder `to`. Throws when
 * there is none at `from`, or another one already has `to`.
 */
export function moveWorkspace(all: WorkspacePref[], from: string, to: string): WorkspacePref[] {
  const ws = all.find((w) => w.path === from)
  if (!ws) throw new Error('Unknown project')
  if (from === to) return all
  if (all.some((w) => w.path === to)) throw new Error('Another project already uses that folder')
  const extras = extraFolders(ws).filter((f) => f !== to)
  const next: WorkspacePref = {
    ...ws,
    path: to,
    previousPaths: [...new Set([from, ...(ws.previousPaths ?? [])])].filter((p) => p !== to),
    extraFolders: extras
  }
  // A name the user chose stays; the default one follows the folder.
  if (ws.name === folderName(from)) next.name = folderName(to)
  if (!extras.length) delete next.extraFolders
  return all.map((w) => (w === ws ? next : w))
}

/**
 * The folders that the change from `before` to `next` starts to load as trusted
 * in this project, although they are, or are inside, a folder of another project
 * that is marked untrusted.
 */
export function untrustedJoining(all: WorkspacePref[], before: WorkspacePref, next: WorkspacePref): string[] {
  if (next.trust === 'untrusted') return []
  // The main folder counts only when the change replaces it.
  const had = [before.path, ...(before.trust === 'untrusted' ? [] : extraFolders(before))]
  const untrusted = all.filter((w) => w.path !== before.path && w.trust === 'untrusted').flatMap((w) => [w.path, ...extraFolders(w)])
  return [next.path, ...extraFolders(next)].filter((f) => !had.includes(f) && untrusted.some((u) => within(f, u)))
}

/** A name for each folder that tells them apart: its last path segments, as few as that takes. */
export function folderLabels(folders: string[]): string[] {
  const parts = folders.map(segments)
  return parts.map((own, i) => {
    for (let n = 1; n < own.length; n++) {
      const label = own.slice(-n).join('/')
      if (parts.every((other, j) => j === i || other.slice(-n).join('/') !== label)) return label
    }
    return own.join('/')
  })
}

/**
 * The files to @-mention, from the file list of each folder (the main one
 * first): the main folder's by their path in it, the extra ones' as
 * '[<folder name>]/<path>', which no main folder path looks like. A file that
 * nested folders both list appears once, as the first of them has it.
 */
export function mentionList(folders: string[], files: string[][]): { label: string; path: string }[] {
  const names = folderLabels(folders)
  const found = new Map<string, string>()
  files.forEach((list, i) => {
    const root = folders[i].replace(/[\\/]$/, '')
    for (const rel of list) {
      const path = `${root}/${rel}`
      if (!found.has(path)) found.set(path, i ? `[${names[i]}]/${rel}` : rel)
    }
  })
  return [...found].map(([path, label]) => ({ label, path }))
}

const segments = (p: string) => p.split(/[\\/]/).filter(Boolean)

/** Whether `folder` is `root` or somewhere in it. */
const within = (folder: string, root: string) => {
  const parts = segments(folder)
  return segments(root).every((s, i) => parts[i] === s)
}

/** The default name of a project with this main folder. */
const folderName = (p: string) => segments(p).at(-1) ?? p
