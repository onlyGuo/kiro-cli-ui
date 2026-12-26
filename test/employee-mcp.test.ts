import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { displayStatus, validateProposal, type Employee } from '../src/shared/employee.ts'

/** Runs the MCP server with the given role and sends it the calls in order. */
async function mcp(env: Record<string, string>, calls: [string, unknown?][]) {
  const p = spawn(process.execPath, [join(import.meta.dirname, '..', 'src', 'main', 'employee-mcp.ts')], {
    env: { ...process.env, SUPER_CLAUDE_EMPLOYEE_MCP: '1', ...env }
  })
  const replies: any[] = []
  const all = new Promise<void>((resolve) =>
    createInterface({ input: p.stdout }).on('line', (line) => {
      replies.push(JSON.parse(line))
      if (replies.length === calls.length) resolve()
    })
  )
  calls.forEach(([method, params], id) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'))
  await all
  p.stdin.end()
  return replies
}

const call = (name: string, args: object): [string, unknown] => ['tools/call', { name, arguments: args }]
const tools = async (env: Record<string, string>) => (await mcp(env, [['tools/list']]))[0].result.tools.map((t: any) => t.name)

test('each role lists its own tools, finish_task only when the task can end', async () => {
  assert.deepEqual(await tools({ SUPER_CLAUDE_EMPLOYEE_ROLE: 'front' }), ['submit_task_card', 'relay_instruction', 'control_task'])
  assert.deepEqual(await tools({ SUPER_CLAUDE_EMPLOYEE_ROLE: 'worker' }), ['report_progress', 'ask_user'])
  assert.deepEqual(await tools({ SUPER_CLAUDE_EMPLOYEE_ROLE: 'worker', SUPER_CLAUDE_EMPLOYEE_CAN_FINISH: '1' }), ['report_progress', 'ask_user', 'finish_task'])
  const [init, discover, ping, unlisted] = await mcp({ SUPER_CLAUDE_EMPLOYEE_ROLE: 'worker' }, [
    ['initialize', { protocolVersion: '2025-11-25' }],
    ['server/discover'],
    ['ping'],
    call('finish_task', { summary: 'done' })
  ])
  assert.equal(init.result.protocolVersion, '2025-11-25')
  assert.equal(discover.error.code, -32601)
  assert.deepEqual(ping.result, {})
  assert.equal(unlisted.error.code, -32602)
})

test('invalid calls are refused, valid ones are written to the outbox', async () => {
  const outbox = mkdtempSync(join(tmpdir(), 'sc-outbox-'))
  try {
    const env = { SUPER_CLAUDE_EMPLOYEE_ROLE: 'front', SUPER_CLAUDE_EMPLOYEE_OUTBOX: outbox, SUPER_CLAUDE_EMPLOYEE_MIN_SECONDS: '60' }
    const card = { title: 'Watch', goal: 'Summarize new files', mode: 'continuous', trigger: { type: 'files', everySeconds: 60, paths: ['inbox'] } }
    const bad = await mcp(env, [
      call('submit_task_card', { ...card, trigger: undefined }),
      call('submit_task_card', { ...card, trigger: { type: 'interval', everySeconds: 30 } }),
      call('control_task', { action: 'delete' }),
      call('relay_instruction', { text: '  ' })
    ])
    assert.ok(bad.every((r) => r.result.isError))
    assert.match(bad[0].result.content[0].text, /needs a trigger/)
    assert.match(bad[1].result.content[0].text, /from 60 to/)
    assert.equal(existsSync(outbox) ? readdirSync(outbox).length : 0, 0)

    const [ok] = await mcp(env, [call('submit_task_card', { ...card, computerUse: true, maxWakesPerDay: 9999 })])
    assert.ok(!ok.result.isError)
    const files = readdirSync(outbox)
    assert.equal(files.length, 1)
    assert.match(files[0], /\.json$/)
    const written = JSON.parse(readFileSync(join(outbox, files[0]), 'utf8'))
    assert.equal(written.tool, 'submit_task_card')
    assert.equal(written.args.computerUse, false)
    assert.equal(written.args.maxWakesPerDay, 50)
  } finally {
    rmSync(outbox, { recursive: true, force: true })
  }
})

test('task cards are validated and the user keeps the limits', () => {
  const once = validateProposal({ title: ' Tidy ', goal: 'Tidy notes', mode: 'once', endsWhen: '' }, 60)
  assert.deepEqual(once, {
    ok: true,
    card: { title: 'Tidy', goal: 'Tidy notes', mode: 'once', runNow: true, computerUse: false, maxWakesPerDay: 50, maxCreditsPerDay: 50 }
  })
  const card = { title: 't', goal: 'g', mode: 'continuous' }
  const script = (script: string) => validateProposal({ ...card, trigger: { type: 'script', everySeconds: 60, script } }, 60)
  assert.ok(script('echo x').ok)
  assert.ok(!script('x'.repeat(10_001)).ok)
  assert.ok(!validateProposal({ ...card, trigger: { type: 'files', everySeconds: 60, paths: Array(21).fill('a') } }, 60).ok)
  assert.ok(!validateProposal({ ...card, trigger: { type: 'interval', everySeconds: 90.5 } }, 60).ok)
  assert.ok(!validateProposal({ ...card, trigger: { type: 'interval', everySeconds: 700_000 } }, 60).ok)
  assert.ok(!validateProposal({ ...card, mode: 'once', trigger: { type: 'interval', everySeconds: 60 } }, 60).ok)
  assert.ok(!validateProposal({ ...card, title: 'x'.repeat(81), mode: 'once' }, 60).ok)
})

test('the display status follows phase, run and pending work', () => {
  const e = { phase: 'active', inbox: [], card: { mode: 'continuous' } } as unknown as Employee
  assert.equal(displayStatus(e), 'watching')
  assert.equal(displayStatus({ ...e, run: { state: 'starting', since: 0, reason: '' } }), 'working')
  assert.equal(displayStatus({ ...e, phase: 'paused', pauseReason: 'user', run: { state: 'pausing', since: 0, reason: '' } }), 'pausing')
  assert.equal(displayStatus({ ...e, phase: 'paused', pauseReason: 'needs-user' }), 'needs-you')
  assert.equal(displayStatus({ ...e, inbox: [{ id: '1', text: 'x', at: 0 }] }), 'queued')
  assert.equal(displayStatus({ ...e, phase: 'stopped', run: { state: 'working', since: 0, reason: '' } }), 'stopped')
})
