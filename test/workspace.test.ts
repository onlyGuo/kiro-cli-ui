import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { WorkspacePref } from '../src/shared/ipc.ts'
import { extraFolders, folderLabels, mentionList, moveWorkspace, patchWorkspace, sessionPaths, untrustedJoining } from '../src/shared/workspace.ts'

const project = (path: string, extra: Partial<WorkspacePref> = {}): WorkspacePref => ({ path, name: path.split('/').pop()!, trust: 'trusted', lastOpened: 1, ...extra })

test('extra folders are listed once and never include the main folder', () => {
  assert.deepEqual(extraFolders(project('/a')), [])
  assert.deepEqual(extraFolders(project('/a', { extraFolders: ['/x', '/a', '/y', '/x'] })), ['/x', '/y'])
})

test('sessions come from the main folder and the earlier ones no other project has', () => {
  const a = project('/a', { previousPaths: ['/old', '/b', '/a', '/older', '/old'] })
  assert.deepEqual(sessionPaths(a, [a, project('/b')]), ['/a', '/old', '/older'])
  // Another project's extra folder is not its main one.
  assert.deepEqual(sessionPaths(a, [a, project('/c', { extraFolders: ['/b'] })]), ['/a', '/old', '/b', '/older'])
  assert.deepEqual(sessionPaths(project('/a'), []), ['/a'])
})

test('moving a project keeps its settings and remembers where it was', () => {
  const other = project('/other')
  const a = project('/work/a', { trust: 'untrusted', pinned: true, approvalPreset: 'full', sandbox: 'on', extraFolders: ['/x'] })
  const [moved, rest] = moveWorkspace([a, other], '/work/a', '/work/a-moved')
  assert.deepEqual(moved, { ...a, path: '/work/a-moved', name: 'a-moved', previousPaths: ['/work/a'] })
  assert.equal(rest, other)
  assert.equal(a.path, '/work/a', 'the list passed in is left alone')
})

test('a name the user chose stays when the folder changes', () => {
  const [moved] = moveWorkspace([project('/work/a', { name: 'Parser' })], '/work/a', '/work/b')
  assert.equal(moved.name, 'Parser')
})

test('moving back to an earlier folder drops it from the earlier ones', () => {
  const once = moveWorkspace([project('/a')], '/a', '/b')
  const twice = moveWorkspace(once, '/b', '/c')
  assert.deepEqual(twice[0].previousPaths, ['/b', '/a'])
  const back = moveWorkspace(twice, '/c', '/a')
  assert.deepEqual(back[0].previousPaths, ['/c', '/b'])
  assert.equal(back[0].name, 'a')
})

test('an extra folder that becomes the main one leaves the extra ones', () => {
  const [moved] = moveWorkspace([project('/a', { extraFolders: ['/x', '/y'] })], '/a', '/x')
  assert.deepEqual(moved.extraFolders, ['/y'])
  const [alone] = moveWorkspace([project('/a', { extraFolders: ['/x'] })], '/a', '/x')
  assert.ok(!('extraFolders' in alone), 'no empty list')
})

test('a move that cannot be made is refused', () => {
  const all = [project('/a'), project('/b')]
  assert.throws(() => moveWorkspace(all, '/a', '/b'), { message: 'Another project already uses that folder' })
  assert.throws(() => moveWorkspace(all, '/missing', '/c'), { message: 'Unknown project' })
  assert.equal(moveWorkspace(all, '/a', '/a'), all)
})

test('saved settings drop cleared overrides and empty folder lists', () => {
  const a = project('/work/a', { name: 'Parser', approvalPreset: 'full', sandbox: 'on', pinned: true, extraFolders: ['/x'] })
  const cleared = patchWorkspace(a, { name: '  ', approvalPreset: undefined, sandbox: undefined, pinned: false, extraFolders: [] })
  assert.deepEqual(cleared, { path: '/work/a', name: 'a', trust: 'trusted', lastOpened: 1 })
  assert.deepEqual(patchWorkspace(a, { name: ' Lexer ', trust: 'untrusted' }), { ...a, name: 'Lexer', trust: 'untrusted' })
})

test('folder labels are as short as telling them apart allows', () => {
  assert.deepEqual(folderLabels(['/w/app', '/w/lib', '/other/docs']), ['app', 'lib', 'docs'])
  assert.deepEqual(folderLabels(['/w/app', '/x/app', '/x/lib']), ['w/app', 'x/app', 'lib'])
  assert.deepEqual(folderLabels(['/one/w/app', '/two/w/app']), ['one/w/app', 'two/w/app'])
  assert.deepEqual(folderLabels(['/app', '/x/app']), ['app', 'x/app'])
})

test('mentions tell extra folders apart from the main one and from each other', () => {
  assert.deepEqual(mentionList(['/w/app', '/w/docs', '/x/docs/'], [['docs/api.md'], ['api.md'], ['api.md']]), [
    { label: 'docs/api.md', path: '/w/app/docs/api.md' },
    { label: '[w/docs]/api.md', path: '/w/docs/api.md' },
    { label: '[x/docs]/api.md', path: '/x/docs/api.md' }
  ])
})

test('a file that nested folders both list is offered once', () => {
  const main = mentionList(['/repo/packages/app', '/repo'], [['a.ts'], ['packages/app/a.ts', 'README.md']])
  assert.deepEqual(main, [
    { label: 'a.ts', path: '/repo/packages/app/a.ts' },
    { label: '[repo]/README.md', path: '/repo/README.md' }
  ])
  const inside = mentionList(['/repo', '/repo/packages/app'], [['packages/app/a.ts'], ['a.ts']])
  assert.deepEqual(inside, [{ label: 'packages/app/a.ts', path: '/repo/packages/app/a.ts' }])
})

test('only a change that loads an untrusted project’s folder as trusted is named', () => {
  const bad = project('/bad', { trust: 'untrusted', extraFolders: ['/bad-lib'] })
  const good = project('/good')
  const a = project('/a')
  const all = [a, bad, good]
  const joining = (before: WorkspacePref, patch: Partial<WorkspacePref>) => untrustedJoining(all, before, { ...before, ...patch })
  assert.deepEqual(joining(a, { extraFolders: ['/bad', '/good', '/new'] }), ['/bad'])
  // A folder inside it, or one of its extra folders, loads its settings too.
  assert.deepEqual(joining(a, { extraFolders: ['/bad/sub/dir', '/bad-lib', '/bad-other', '/b'] }), ['/bad/sub/dir', '/bad-lib'])
  // So does a new main folder; one that stays is not asked about again.
  assert.deepEqual(joining(a, { path: '/bad/sub' }), ['/bad/sub'])
  assert.deepEqual(joining(project('/bad/mine', { trust: 'untrusted' }), { trust: 'trusted' }), [])
  // Already there while trusted: asked when it was added.
  assert.deepEqual(joining({ ...a, extraFolders: ['/bad'] }, { extraFolders: ['/bad', '/new'] }), [])
  assert.deepEqual(joining(a, { extraFolders: ['/bad'], trust: 'untrusted' }), [])
  // Trusting a project that holds it loads it too.
  assert.deepEqual(joining({ ...a, trust: 'untrusted', extraFolders: ['/bad'] }, { trust: 'trusted' }), ['/bad'])
})
