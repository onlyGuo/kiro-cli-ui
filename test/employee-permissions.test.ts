import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { choosePermission } from '../src/main/employee/agent.ts'

const options = [
  { optionId: 'always-accept', kind: 'allow_always' },
  { optionId: 'accept', kind: 'allow_once' },
  { optionId: 'always-reject', kind: 'reject_always' },
  { optionId: 'reject', kind: 'reject_once' }
]
const request = (consent: object, mcpTool?: object, opts: object[] = options) => ({ options: opts, _meta: { kiro: { consent, mcpTool } } })
const picked = (role: 'front' | 'worker', params: unknown) => {
  const { outcome } = choosePermission(role, params)
  return outcome.outcome === 'selected' ? outcome.optionId : outcome.outcome
}
const ourTool = { identity: { serverName: 'digital-employee', toolName: 'submit_task_card' } }

test('unattended approvals only ever choose one-off options', () => {
  for (const capability of ['fs_write', 'fs_read', 'shell', 'mcp', 'web_fetch']) {
    for (const role of ['front', 'worker'] as const) {
      assert.doesNotMatch(picked(role, request({ capability })), /always/)
    }
    assert.equal(picked('worker', request({ capability })), 'accept')
  }
  const onlyAlways = options.filter((o) => o.kind.endsWith('always'))
  assert.equal(picked('worker', request({ capability: 'shell' }, undefined, onlyAlways)), 'cancelled')
  assert.equal(picked('worker', {}), 'cancelled')
})

test("kiro-cli's safety checks are answered with no", () => {
  const dangerous = { capability: 'shell', persistableConsent: false, persistableConsentReason: 'This command deletes a folder that holds your workspace.' }
  assert.equal(picked('worker', request(dangerous)), 'reject')
  assert.equal(picked('front', request(dangerous)), 'reject')
  assert.equal(picked('worker', request({ capability: 'shell', persistableConsent: false, persistableConsentReason: 'This command uses a pipe.' })), 'accept')
  // Its infrastructure safety block offers "Keep blocked" and "Allow anyway".
  const override = {
    toolCall: { toolCallId: 'safety-override-1' },
    options: [
      { optionId: 'reject', name: 'Keep blocked', kind: 'reject_once' },
      { optionId: 'accept', name: 'Allow anyway', kind: 'allow_once' }
    ]
  }
  assert.equal(picked('worker', override), 'reject')
  assert.equal(picked('worker', { options: override.options, _meta: { kiro: { askKind: 'safety_override' } } }), 'reject')
})

test('a question with choices is not answered on the user’s behalf', () => {
  const choices = [
    { optionId: 'blue', name: 'Blue', kind: 'allow_once' },
    { optionId: 'red', name: 'Red', kind: 'allow_once' }
  ]
  for (const askKind of ['question', 'requirements_question']) {
    assert.equal(picked('worker', { options: choices, _meta: { kiro: { askKind } } }), 'cancelled')
  }
  assert.equal(picked('worker', { options, _meta: { kiro: { askKind: 'tool_call_approval' } } }), 'accept')
})

test('the front session may read and use the employee tools, nothing else', () => {
  const base = mkdtempSync(join(tmpdir(), 'sc-permissions-'))
  try {
    const ws = join(base, 'ws')
    for (const d of [join(ws, 'src'), join(base, 'outside')]) mkdirSync(d, { recursive: true })
    writeFileSync(join(ws, 'src', 'a.ts'), 'x')
    writeFileSync(join(base, 'outside', 'credentials'), 'secret')
    symlinkSync(join(base, 'outside'), join(ws, 'linked'))
    symlinkSync(join(base, 'outside', 'credentials'), join(ws, 'src', 'creds'))

    const read = (resource?: string) => {
      const { outcome } = choosePermission('front', request({ capability: 'fs_read', resource }), ws)
      return outcome.outcome === 'selected' ? outcome.optionId : outcome.outcome
    }
    // Relative or absolute, a whole folder, and a file that does not exist yet.
    for (const path of ['src/a.ts', join(ws, 'src', 'a.ts'), './**', `${ws}/src/**`, '.', 'src/new.ts']) assert.equal(read(path), 'accept', path)
    const outside = ['../outside/credentials', join(base, 'outside', 'credentials'), `${base}/**`, '/**', '~/.aws/credentials', 'linked/credentials', 'linked/**', 'src/creds', 'src/*/../../../outside', 'linked/../outside/credentials']
    for (const path of outside) assert.equal(read(path), 'reject', path)
    assert.equal(read(undefined), 'reject')
    // Without a known workspace, nothing may be read.
    assert.equal(picked('front', request({ capability: 'fs_read', resource: 'src/a.ts' })), 'reject')

    assert.equal(picked('front', request({ capability: 'mcp' }, ourTool)), 'accept')
    assert.equal(picked('front', request({ capability: 'fs_write' })), 'reject')
    assert.equal(picked('front', request({ capability: 'shell' })), 'reject')
    assert.equal(picked('front', request({ capability: 'mcp' }, { identity: { serverName: 'computer', toolName: 'click' } })), 'reject')
    assert.equal(picked('front', request({ capability: 'fs_write' }, undefined, options.slice(0, 2))), 'cancelled')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
