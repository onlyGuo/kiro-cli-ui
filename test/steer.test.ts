import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addUser, applyUpdate, markSteer, newSession, steerText, stripSteerNotes } from '../src/renderer/src/lib/session.ts'
import type { Item, SessionState } from '../src/renderer/src/lib/types.ts'

const info = (kiro: Record<string, unknown>) => ({ sessionUpdate: 'session_info_update', _meta: { kiro } })

function withSteer(text: string): SessionState {
  const s = addUser(newSession('s1', 'c1', '/w'), [{ type: 'text', text }])
  const it = s.items[s.items.length - 1] as Extract<Item, { kind: 'user' }>
  return { ...s, items: [...s.items.slice(0, -1), { ...it, steer: { state: 'sending' } }] }
}
const steerOf = (s: SessionState) => (s.items[s.items.length - 1] as Extract<Item, { kind: 'user' }>).steer

test('steerText takes plain text only', () => {
  assert.equal(steerText([{ type: 'text', text: ' hi ' }]), 'hi')
  assert.equal(steerText([{ type: 'text', text: 'a' }, { type: 'image', data: '', mimeType: 'image/png' }]), null)
  assert.equal(steerText([{ type: 'text', text: '  ' }]), null)
})

test('steering notifications move a message from sending to delivered', () => {
  let s = withSteer('also run lint')
  // The notification can come before the request's reply: matched by text.
  s = applyUpdate(s, info({ kind: 'steering_queued', messageId: 'steer-1', content: 'also run lint' }))
  assert.deepEqual(steerOf(s), { id: 'steer-1', state: 'queued' })
  s = applyUpdate(s, info({ kind: 'steering_injected', messageId: 'steer-1', content: 'also run lint' }))
  assert.deepEqual(steerOf(s), { id: 'steer-1', state: 'delivered' })
  // A late reply does not move it back.
  s = markSteer(s, 'steer-1', 'queued')
  assert.deepEqual(steerOf(s), { id: 'steer-1', state: 'delivered' })
  // The end-of-turn clear leaves delivered messages alone and adds no notice.
  const n = s.items.length
  s = applyUpdate(s, info({ kind: 'steering_cleared', messageIds: ['steer-1'] }))
  assert.equal(s.items.length, n)
})

test('stripSteerNotes removes the model’s steering notes', () => {
  assert.equal(stripSteerNotes('first-done\n\n17*3 = 51\n\n[STEERING steer-e5ca: Added the answer.]'), 'first-done\n\n17*3 = 51')
  assert.equal(stripSteerNotes('streaming [STEERING steer-1: Add'), 'streaming')
  assert.equal(stripSteerNotes('plain [link]'), 'plain [link]')
})
