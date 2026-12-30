import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import zh from '../src/renderer/src/lib/locales/zh.ts'

const ROOT = join(import.meta.dirname, '..', 'src', 'renderer', 'src')
// Strings the reducer creates or the agent sends, translated at display time.
const EXTRA = [
  'Tool call',
  'Cancelled',
  'Message queued for the running turn.',
  'Queued message delivered to the agent.',
  'Queued messages cleared.',
  'Session rewound to an earlier point.',
  'started',
  'running',
  'idle',
  'requires_action',
  'max tokens',
  'max turn requests',
  'refusal',
  'cancelled',
  'connecting',
  'ready',
  'auth',
  'error',
  'closed',
  // Errors the digital employee engine returns, translated when shown.
  'Another Super Claude instance runs digital employees. Use that window instead.',
  'Choose an existing workspace folder',
  'Describe the task first',
  'A digital employee cannot work in an untrusted workspace, because its tool calls are approved automatically',
  'This workspace is untrusted, so a digital employee cannot work in it',
  'The message is empty',
  'There is no task card to confirm',
  'The task card changed. Check it and confirm again.',
  'Unknown digital employee',
  'Invalid session to continue from',
  'That session belongs to a digital employee',
  'That session has no messages to inherit yet',
  'That session no longer exists',
  'This kiro-cli cannot copy sessions, so a digital employee cannot continue from one',
  'Copying the session took too long',
  // Why a project's folder could not be changed, translated when shown.
  'Choose an existing folder',
  'Unknown project',
  'Another project already uses that folder'
]

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) return n === 'locales' ? [] : files(p)
    return /\.(ts|tsx)$/.test(n) ? [p] : []
  })
}

export function usedKeys(): Set<string> {
  const keys = new Set<string>(EXTRA)
  const re = /\b(?:t|tk|tr)\(\s*(['"])((?:(?!\1).)+)\1/g
  for (const f of files(ROOT)) {
    for (const m of readFileSync(f, 'utf8').matchAll(re)) keys.add(m[2])
  }
  return keys
}

test('every UI string has a Chinese translation', () => {
  const missing = [...usedKeys()].filter((k) => !(k in zh))
  assert.deepEqual(missing, [], `Missing zh translations:\n${missing.join('\n')}`)
})

test('translations keep every {placeholder}', () => {
  for (const [k, v] of Object.entries(zh)) {
    const want = (k.match(/\{\w+\}/g) || []).sort()
    const got = (v.match(/\{\w+\}/g) || []).sort()
    assert.deepEqual(got, want, `Placeholder mismatch for "${k}"`)
  }
})
