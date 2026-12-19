import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Prefs } from '../shared/ipc'

const DEFAULTS: Prefs = {
  cliPath: null,
  language: 'system',
  theme: 'system',
  skin: 'none',
  skinMotion: true,
  workspaces: [],
  approvalPreset: 'ask',
  sandbox: 'default',
  showThoughts: true,
  fontSize: 14,
  sendWith: 'enter',
  computerUse: false
}

let cache: Prefs | null = null

function file(): string {
  return join(app.getPath('userData'), 'prefs.json')
}

// The app was called "Kiro Desk" before; its settings live in that folder.
function legacyFile(): string {
  return join(app.getPath('appData'), 'Kiro Desk', 'prefs.json')
}

export function getPrefs(): Prefs {
  if (cache) return cache
  try {
    const f = existsSync(file()) || !existsSync(legacyFile()) ? file() : legacyFile()
    cache = { ...DEFAULTS, ...JSON.parse(readFileSync(f, 'utf8')) }
  } catch {
    cache = { ...DEFAULTS }
  }
  return cache!
}

export function setPrefs(patch: Partial<Prefs>): Prefs {
  const next = { ...getPrefs(), ...patch }
  cache = next
  const f = file()
  mkdirSync(dirname(f), { recursive: true })
  // Write atomically so a crash mid-write cannot corrupt the file.
  writeFileSync(f + '.tmp', JSON.stringify(next, null, 2))
  renameSync(f + '.tmp', f)
  return next
}
