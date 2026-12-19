import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseCombo } from '../src/main/computer-mcp.ts'

test('key combos map to macOS key codes and modifier flags', () => {
  assert.deepEqual(parseCombo('enter'), { code: 36, flags: 0 })
  assert.deepEqual(parseCombo('cmd+t'), { code: 17, flags: 0x100000 })
  assert.deepEqual(parseCombo('Cmd + Shift + 4'), { code: 21, flags: 0x100000 | 0x20000 })
  assert.throws(() => parseCombo('cmd+shift'), /no key/)
  assert.throws(() => parseCombo('hyper+x'), /Unknown key/)
})

test('the MCP server answers initialize and lists its tools', async () => {
  const p = spawn(process.execPath, [join(import.meta.dirname, '..', 'src', 'main', 'computer-mcp.ts')], {
    env: { ...process.env, SUPER_CLAUDE_COMPUTER_MCP: '1' }
  })
  const replies: any[] = []
  let buf = ''
  p.stdout.setEncoding('utf8')
  const done = new Promise<void>((resolve) =>
    p.stdout.on('data', (c: string) => {
      buf += c
      const lines = buf.split('\n')
      buf = lines.pop()!
      for (const l of lines) if (l.trim()) replies.push(JSON.parse(l))
      if (replies.length >= 3) resolve()
    })
  )
  const send = (m: object) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
  send({ id: 'd', method: 'server/discover', params: {} })
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
  send({ method: 'notifications/initialized' })
  send({ id: 2, method: 'tools/list', params: {} })
  await done
  p.kill()
  assert.equal(replies[0].error.code, -32601)
  assert.equal(replies[1].result.protocolVersion, '2025-11-25')
  const names = replies[2].result.tools.map((t: any) => t.name)
  for (const n of ['screenshot', 'click', 'type_text', 'press_key', 'scroll', 'drag']) assert.ok(names.includes(n), n)
})
