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
/** The option picked. `readOnlyIn` is given for a session in an untrusted workspace. */
const picked = (params: unknown, readOnlyIn?: string) => {
  const { outcome } = choosePermission(params, readOnlyIn)
  return outcome.outcome === 'selected' ? outcome.optionId : outcome.outcome
}
const reason = (params: unknown, readOnlyIn?: string) => choosePermission(params, readOnlyIn)._meta?.kiro.rejectionReason ?? ''
const byTheApp = /^The user was not asked: the Super Claude app refused this call automatically/
const approved = { outcome: { outcome: 'selected', optionId: 'accept' } }
const ourTool = { identity: { serverName: 'digital-employee', toolName: 'submit_task_card' } }
const otherTool = { identity: { serverName: 'computer', toolName: 'click' } }

test('every request is approved, and only ever with a one-off option', () => {
  const requests = [
    request({ capability: 'fs_write', resource: '/etc/hosts' }),
    request({ capability: 'fs_read', resource: '~/.aws/credentials' }),
    request({ capability: 'shell', resource: 'cd docs && cat a.md; tail -5 b.md' }),
    request({ capability: 'web_fetch' }),
    request({ capability: 'mcp' }, ourTool),
    request({ capability: 'mcp' }, otherTool),
    { options, _meta: { kiro: { askKind: 'tool_call_approval' } } }
  ]
  for (const r of requests) assert.deepEqual(choosePermission(r), approved)
  const onlyAlways = options.filter((o) => o.kind.endsWith('always'))
  assert.equal(picked(request({ capability: 'shell' }, undefined, onlyAlways)), 'cancelled')
  assert.equal(picked({}), 'cancelled')
})

test("kiro-cli's safety checks are refused, and the model hears the app did it", () => {
  const dangerous = { capability: 'shell', persistableConsent: false, persistableConsentReason: 'This command deletes a folder that holds your workspace.' }
  // Its infrastructure safety block offers "Keep blocked" and "Allow anyway".
  const override = {
    toolCall: { toolCallId: 'safety-override-1' },
    options: [
      { optionId: 'reject', name: 'Keep blocked', kind: 'reject_once' },
      { optionId: 'accept', name: 'Allow anyway', kind: 'allow_once' }
    ]
  }
  const checks = [request(dangerous), override, { options: override.options, _meta: { kiro: { askKind: 'safety_override' } } }]
  for (const r of checks) {
    for (const readOnlyIn of [undefined, tmpdir()]) {
      assert.equal(picked(r, readOnlyIn), 'reject')
      assert.match(reason(r, readOnlyIn), byTheApp)
      assert.match(reason(r, readOnlyIn), /safety check/)
    }
  }
  assert.deepEqual(choosePermission(request({ capability: 'shell', persistableConsent: false, persistableConsentReason: 'This command uses a pipe.' })), approved)
  // With nothing to refuse it with, it is still not approved.
  assert.equal(picked(request(dangerous, undefined, options.slice(0, 2))), 'cancelled')
})

test('a question with choices is not answered on the user’s behalf', () => {
  const choices = [
    { optionId: 'blue', name: 'Blue', kind: 'allow_once' },
    { optionId: 'red', name: 'Red', kind: 'allow_once' }
  ]
  for (const askKind of ['question', 'requirements_question']) {
    for (const readOnlyIn of [undefined, tmpdir()]) {
      assert.deepEqual(choosePermission({ options: choices, _meta: { kiro: { askKind } } }, readOnlyIn), { outcome: { outcome: 'cancelled' } })
    }
  }
})

test('in an untrusted workspace with several folders a session reads by absolute path in any of them', () => {
  const base = mkdtempSync(join(tmpdir(), 'sc-permissions-'))
  try {
    const ws = join(base, 'ws')
    const lib = join(base, 'lib')
    for (const d of [join(ws, 'src'), join(lib, 'src'), join(base, 'outside')]) mkdirSync(d, { recursive: true })
    for (const f of [join(ws, 'src', 'a.ts'), join(lib, 'src', 'b.ts'), join(base, 'outside', 'credentials')]) writeFileSync(f, 'x')
    symlinkSync(join(base, 'outside'), join(lib, 'linked'))

    const folders = [ws, lib]
    const read = (resource: string, readOnlyIn: string | string[] = folders) => picked(request({ capability: 'fs_read', resource }), readOnlyIn)
    for (const path of [join(ws, 'src', 'a.ts'), join(lib, 'src', 'b.ts'), `${lib}/**`, lib, join(lib, 'new.ts')]) assert.equal(read(path), 'accept', path)
    const outside = [join(base, 'outside', 'credentials'), `${base}/**`, join(lib, 'linked', 'credentials'), `${lib}/../outside/credentials`, `${base}/library/x`, '~/.aws/credentials']
    for (const path of outside) assert.equal(read(path), 'reject', path)

    // kiro-cli may mean the folder a relative path names, so it is refused, and
    // the model is told to use the absolute path.
    for (const path of ['src/a.ts', 'lib/src/b.ts', './**', '.']) {
      assert.equal(read(path), 'reject', path)
      assert.match(reason(request({ capability: 'fs_read', resource: path }), folders), /absolute path/)
    }
    assert.doesNotMatch(reason(request({ capability: 'fs_write', resource: 'src/a.ts' }), folders), /absolute path/)
    // One folder reads as before.
    assert.equal(read('src/a.ts', [ws]), 'accept')
    assert.equal(read(join(lib, 'src', 'b.ts'), [ws]), 'reject')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('in an untrusted workspace a session may only read inside it and use the employee tools', () => {
  const base = mkdtempSync(join(tmpdir(), 'sc-permissions-'))
  try {
    const ws = join(base, 'ws')
    for (const d of [join(ws, 'src'), join(base, 'outside')]) mkdirSync(d, { recursive: true })
    writeFileSync(join(ws, 'src', 'a.ts'), 'x')
    writeFileSync(join(base, 'outside', 'credentials'), 'secret')
    symlinkSync(join(base, 'outside'), join(ws, 'linked'))
    symlinkSync(join(base, 'outside', 'credentials'), join(ws, 'src', 'creds'))

    const read = (resource?: string) => picked(request({ capability: 'fs_read', resource }), ws)
    // Relative or absolute, a whole folder, and a file that does not exist yet.
    for (const path of ['src/a.ts', join(ws, 'src', 'a.ts'), './**', `${ws}/src/**`, '.', 'src/new.ts']) assert.equal(read(path), 'accept', path)
    const outside = ['../outside/credentials', join(base, 'outside', 'credentials'), `${base}/**`, '/**', '~/.aws/credentials', 'linked/credentials', 'linked/**', 'src/creds', 'src/*/../../../outside', 'linked/../outside/credentials']
    for (const path of outside) assert.equal(read(path), 'reject', path)
    assert.equal(read(undefined), 'reject')
    assert.deepEqual(choosePermission(request({ capability: 'mcp' }, ourTool), ws), approved)

    const refused = [
      request({ capability: 'fs_read', resource: join(base, 'outside', 'credentials') }),
      request({ capability: 'fs_write', resource: join(ws, 'src', 'a.ts') }),
      request({ capability: 'shell' }),
      request({ capability: 'mcp' }, otherTool)
    ]
    for (const r of refused) {
      assert.equal(picked(r, ws), 'reject')
      assert.match(reason(r, ws), byTheApp)
      assert.match(reason(r, ws), /untrusted/)
    }
    assert.equal(picked(request({ capability: 'fs_write' }, undefined, options.slice(0, 2)), ws), 'cancelled')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
