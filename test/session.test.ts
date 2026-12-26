import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import {
  addUser,
  applyUpdate,
  attachPermission,
  newSession,
  pendingPermissions,
  resolvePermission,
  transcript
} from '../src/renderer/src/lib/session.ts'

const base = () => newSession('s1', 'c1', '/tmp/ws')

test('agent chunks with the same messageId merge into one message', () => {
  let s = base()
  s = applyUpdate(s, { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'Hel' } })
  s = applyUpdate(s, { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'lo' } })
  s = applyUpdate(s, { sessionUpdate: 'agent_message_chunk', messageId: 'm2', content: { type: 'text', text: 'Next' } })
  assert.equal(s.items.length, 2)
  assert.deepEqual(
    s.items.map((i: any) => i.text),
    ['Hello', 'Next']
  )
})

test('a tool call between chunks splits the agent message', () => {
  let s = base()
  s = applyUpdate(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Before' } })
  s = applyUpdate(s, { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read', kind: 'read', status: 'in_progress' })
  s = applyUpdate(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'After' } })
  assert.deepEqual(
    s.items.map((i) => i.kind),
    ['agent', 'tool', 'agent']
  )
})

test('tool_call_update merges by toolCallId and replaces content', () => {
  let s = base()
  s = applyUpdate(s, { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Edit', kind: 'edit', status: 'pending', content: [{ type: 'diff', path: '/a', newText: 'x' }] })
  s = applyUpdate(s, { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })
  const tool = (s.items[0] as any).tool
  assert.equal(tool.status, 'completed')
  assert.equal(tool.title, 'Edit')
  assert.equal(tool.content.length, 1)
  s = applyUpdate(s, { sessionUpdate: 'tool_call_update', toolCallId: 't1', content: [] })
  assert.equal((s.items[0] as any).tool.content.length, 0)
})

test('live user echoes are ignored, replayed ones are rendered', () => {
  let s = addUser(base(), [{ type: 'text', text: 'hi' }])
  s = applyUpdate(s, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'hi' } })
  assert.equal(s.items.length, 1)
  s = applyUpdate(s, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'old' }, _meta: { kiro: { replay: true } } })
  assert.equal(s.items.length, 2)
})

test('session_info_update reads context usage and title', () => {
  let s = base()
  s = applyUpdate(s, { sessionUpdate: 'session_info_update', title: 'My chat', _meta: { kiro: { kind: 'context_usage', usagePercentage: 42.5 } } })
  assert.equal(s.title, 'My chat')
  assert.equal(s.contextPct, 42.5)
})

test('config, modes, commands and plan updates replace state', () => {
  let s = newSession('s', 'c', '/w', { modes: { currentModeId: 'a', availableModes: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] } })
  s = applyUpdate(s, { sessionUpdate: 'current_mode_update', currentModeId: 'b' })
  assert.equal(s.modes!.currentModeId, 'b')
  s = applyUpdate(s, { sessionUpdate: 'config_option_update', configOptions: [{ id: 'model', name: 'Model', type: 'select', currentValue: 'x', options: [] }] })
  assert.equal(s.configOptions[0].currentValue, 'x')
  s = applyUpdate(s, { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'spec', description: 'Specs' }] })
  assert.equal(s.commands[0].name, 'spec')
  s = applyUpdate(s, { sessionUpdate: 'plan', entries: [{ content: 'one', status: 'pending', priority: 'high' }] })
  assert.equal(s.plan!.length, 1)
  s = applyUpdate(s, { sessionUpdate: 'plan_removed', planId: 'p' })
  assert.equal(s.plan, null)
})

test('unknown update types leave state untouched', () => {
  const s = base()
  assert.equal(applyUpdate(s, { sessionUpdate: 'something_new', foo: 1 }), s)
})

test('permissions attach to their tool card and resolve', () => {
  let s = applyUpdate(base(), { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run', kind: 'execute' })
  s = attachPermission(s, { key: 'k1', connId: 'c1', reqId: 5, sessionId: 's1', toolCall: { toolCallId: 't1' }, options: [{ optionId: 'a', name: 'Allow', kind: 'allow_once' }] })
  assert.equal(pendingPermissions(s).length, 1)
  assert.equal(s.items.length, 1)
  s = resolvePermission(s, 'k1', 'Allow')
  assert.equal(pendingPermissions(s).length, 0)
})

test('permission without a known tool creates the card', () => {
  const s = attachPermission(base(), { key: 'k', connId: 'c', reqId: 1, sessionId: 's1', toolCall: { toolCallId: 'new', title: 'Write' }, options: [] })
  assert.equal(s.items[0].kind, 'tool')
  assert.equal((s.items[0] as any).tool.title, 'Write')
})

test('cursor updates map messages to cursors, preferring "before"', () => {
  let s = base()
  s = applyUpdate(s, { sessionUpdate: 'cursor_update', cursorId: 'c-after', anchor: { type: 'user_message', messageId: 'm1', position: 'after' } })
  s = applyUpdate(s, { sessionUpdate: 'cursor_update', cursorId: 'c-before', anchor: { type: 'user_message', messageId: 'm1', position: 'before' } })
  s = applyUpdate(s, { sessionUpdate: 'cursor_update', cursorId: 'c-late', anchor: { type: 'user_message', messageId: 'm1', position: 'after' } })
  assert.equal(s.cursors.m1, 'c-before')
})

test('transcript renders user and agent turns', () => {
  let s = addUser(base(), [{ type: 'text', text: 'question' }])
  s = applyUpdate(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answer' } })
  const md = transcript(s)
  assert.match(md, /\*\*You:\*\*\n\nquestion/)
  assert.match(md, /\*\*Kiro:\*\*\n\nanswer/)
})

// ---------------------------------------------------------------------------
// End-to-end against the mock CLI: framing, permission round-trip, reducer.

test('full ACP turn against the mock kiro-cli', async () => {
  const proc = spawn(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'mock-kiro-cli.mjs'), 'acp', '--agent-engine=v3'], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, TMPDIR: join(import.meta.dirname, '..', 'node_modules', '.cache') }
  })
  let id = 1
  const pending = new Map<number, (m: any) => void>()
  let state = newSession('', 'c', '/tmp/ws')
  let permissionsSeen = 0
  const send = (m: object) => proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
  const request = (method: string, params: unknown) =>
    new Promise<any>((resolve) => {
      const n = id++
      pending.set(n, resolve)
      send({ id: n, method, params })
    })
  createInterface({ input: proc.stdout }).on('line', (line) => {
    const m = JSON.parse(line)
    if (m.id != null && !m.method) return pending.get(m.id)?.(m)
    if (m.method === 'session/update' && m.params.sessionId === state.id) state = applyUpdate(state, m.params.update)
    if (m.method === 'session/request_permission') {
      permissionsSeen++
      assert.equal(m.params.options[0].kind, 'allow_once')
      send({ id: m.id, result: { outcome: { outcome: 'selected', optionId: 'accept' } } })
    }
  })

  try {
  await request('initialize', { protocolVersion: 1, clientCapabilities: {} })
  const created = await request('session/new', { cwd: '/tmp/ws', mcpServers: [] })
  state = { ...state, id: created.result.sessionId, configOptions: created.result.configOptions }
  const turn = request('session/prompt', { sessionId: state.id, prompt: [{ type: 'text', text: 'greet better' }] })
  // A message sent mid-turn: kiro-cli takes plain text and hands it over at the next step.
  const bad = await request('_session/steer', { sessionId: state.id, prompt: [{ type: 'text', text: 'x' }] })
  assert.match(bad.error.data.details, /missing or empty message/)
  state = addUser(state, [{ type: 'text', text: 'and be brief' }])
  state = { ...state, items: state.items.map((i, n) => (n === state.items.length - 1 ? { ...(i as any), steer: { state: 'sending' } } : i)) }
  const steered = await request('_session/steer', { sessionId: state.id, message: 'and be brief' })
  assert.equal(steered.result.queued, true)
  const r = await turn
  assert.equal(r.result.stopReason, 'end_turn')
  const mine = state.items.find((i) => i.kind === 'user' && (i as any).steer) as any
  assert.equal(mine.steer.state, 'delivered')
  assert.equal(mine.steer.id, steered.result.messageId)
  assert.ok(state.items.some((i) => i.kind === 'agent' && /You added: _and be brief_/.test((i as any).text)))
  assert.equal(permissionsSeen, 1)
  const tools = state.items.filter((i) => i.kind === 'tool') as any[]
  assert.equal(tools.length, 3)
  assert.ok(tools.every((t) => t.tool.status === 'completed'))
  assert.ok(state.items.some((i) => i.kind === 'agent' && /Done/.test((i as any).text)))
  assert.ok(state.plan!.every((p) => p.status === 'completed'))
  assert.equal(state.title, 'greet better')
  } finally {
    proc.kill()
  }
})
