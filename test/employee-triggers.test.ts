import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { changeLines, dayKey, describeChanges, diffSnapshots, isEmptyDiff, mentionsFolder, runCheckScript, splitDiff, takeSnapshot } from '../src/main/employee/triggers.ts'
import type { WatchProblem } from '../src/shared/employee.ts'

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'sc-triggers-'))
  const put = (path: string, text = 'x') => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return { root, put, done: () => rmSync(root, { recursive: true, force: true }) }
}

test('snapshots cover watched files and skip build folders, .DS_Store and linked folders', () => {
  const w = workspace()
  try {
    w.put('inbox/a.txt')
    w.put('inbox/sub/b.txt')
    for (const skipped of ['inbox/node_modules/x.js', 'inbox/.git/HEAD', 'inbox/out/o.js', 'inbox/__pycache__/c.pyc', 'inbox/.DS_Store']) w.put(skipped)
    w.put('elsewhere/secret.txt')
    w.put('dist/kept.txt')
    symlinkSync(join(w.root, 'elsewhere'), join(w.root, 'inbox', 'linked-folder'))
    symlinkSync(join(w.root, 'elsewhere', 'secret.txt'), join(w.root, 'inbox', 'linked-file'))

    const names = (s: object) => Object.keys(s).map((p) => p.slice(w.root.length + 1)).sort()
    // The linked folder counts as one entry and is not followed.
    assert.deepEqual(names(takeSnapshot(w.root, ['inbox'])), ['inbox/a.txt', 'inbox/linked-file', 'inbox/linked-folder', 'inbox/sub/b.txt'])
    // A watched root is read even when its name would be skipped below one.
    assert.deepEqual(names(takeSnapshot(w.root, ['dist'])), ['dist/kept.txt'])
    assert.deepEqual(names(takeSnapshot(w.root, ['inbox/a.txt', 'missing'])), ['inbox/a.txt'])
    assert.deepEqual(takeSnapshot(w.root, ['nowhere']), {})

    const home = process.env.HOME
    process.env.HOME = w.root
    try {
      assert.deepEqual(names(takeSnapshot('/', ['~/dist'])), ['dist/kept.txt'])
    } finally {
      process.env.HOME = home
    }
  } finally {
    w.done()
  }
})

test('diffs report added, modified and removed files relative to the workspace', () => {
  const w = workspace()
  try {
    w.put('inbox/keep.txt')
    w.put('inbox/change.txt')
    w.put('inbox/gone.txt')
    const before = takeSnapshot(w.root, ['inbox'])
    assert.ok(isEmptyDiff(diffSnapshots(before, takeSnapshot(w.root, ['inbox']))))
    w.put('inbox/change.txt', 'longer')
    utimesSync(join(w.root, 'inbox', 'change.txt'), new Date(0), new Date(0))
    unlinkSync(join(w.root, 'inbox', 'gone.txt'))
    w.put('inbox/new.txt')
    const diff = diffSnapshots(before, takeSnapshot(w.root, ['inbox']))
    assert.equal(describeChanges(changeLines(diff, w.root)), 'added inbox/new.txt, modified inbox/change.txt, removed inbox/gone.txt')

    for (let i = 0; i < 30; i++) w.put(`many/${String(i).padStart(2, '0')}.txt`)
    const all = diffSnapshots({}, takeSnapshot(w.root, ['many']))
    const many = describeChanges(changeLines(all, w.root))
    assert.equal(many.split(', added ').length, 20)
    assert.match(many, /, and 10 more$/)

    // The longest waiting are listed first: removals, then by modification time.
    const current = { '/a': [30, 1], '/b': [10, 1], '/c': [20, 1] } as Record<string, [number, number]>
    const { first, rest } = splitDiff({ added: ['/a', '/b'], modified: ['/c'], removed: ['/d'] }, 2, current)
    assert.deepEqual([first, [...rest]], [{ added: ['/b'], modified: [], removed: ['/d'] }, ['/c', '/a']])
  } finally {
    w.done()
  }
})

test('check scripts wake with their output, stay asleep without it, and report failures', async () => {
  const w = workspace()
  try {
    w.put('flag', 'new build\n')
    assert.equal(await runCheckScript('cat flag', { cwd: w.root }), 'new build')
    assert.equal(await runCheckScript('printf "$EMPLOYEE_STATE_DIR"', { cwd: w.root, env: { EMPLOYEE_STATE_DIR: '/state' } }), '/state')
    assert.equal(await runCheckScript('true', { cwd: w.root }), null)
    await assert.rejects(runCheckScript('echo broken >&2; exit 3', { cwd: w.root }), /exit 3\): broken/)
    // The whole process group is killed, including what the script started.
    const started = Date.now()
    await assert.rejects(runCheckScript('(sleep 1; touch late) & sleep 5', { cwd: w.root, timeoutMs: 200 }), /timed out/)
    assert.ok(Date.now() - started < 2000)
    // A background job holding the pipes does not stall a finished script.
    assert.equal(await runCheckScript('sleep 5 & echo ok', { cwd: w.root }), 'ok')
    const abort = new AbortController()
    const run = runCheckScript('sleep 5', { cwd: w.root, signal: abort.signal })
    abort.abort()
    await assert.rejects(run, /cancelled/)
    await new Promise((r) => setTimeout(r, 1200))
    assert.ok(!existsSync(join(w.root, 'late')))
  } finally {
    w.done()
  }
})

test('watched paths that are missing, unreadable or past the entry cap are reported', () => {
  const w = workspace()
  try {
    w.put('inbox/a.txt')
    w.put('inbox/locked/b.txt')
    for (const n of ['1', '2', '3']) w.put(`many/${n}.txt`)
    const look = (paths: string[], cap?: number) => {
      const problems: WatchProblem[] = []
      const snap = takeSnapshot(w.root, paths, problems, cap)
      return { files: Object.keys(snap).length, problems: problems.map((p) => `${p.problem} ${p.path.slice(w.root.length + 1)}`) }
    }
    assert.deepEqual(look(['inbox', 'many']), { files: 5, problems: [] })
    assert.deepEqual(look(['nowhere', 'inbox/a.txt/deeper']), { files: 0, problems: ['missing nowhere', 'missing inbox/a.txt/deeper'] })
    assert.deepEqual(look(['many'], 2), { files: 2, problems: ['too-large many'] })
    // Root can read anything.
    if (process.getuid?.() !== 0) {
      chmodSync(join(w.root, 'inbox', 'locked'), 0)
      try {
        assert.deepEqual(look(['inbox']), { files: 1, problems: ['unreadable inbox/locked'] })
      } finally {
        chmodSync(join(w.root, 'inbox', 'locked'), 0o755)
      }
    }
  } finally {
    w.done()
  }
})

test('dayKey is the local calendar day', () => {
  assert.equal(dayKey(new Date(2026, 0, 5, 23, 59).getTime()), '2026-01-05')
  assert.equal(dayKey(new Date(2026, 10, 30, 0, 0).getTime()), '2026-11-30')
})

test('a script names a folder in full or from the home folder, not by a longer name', () => {
  const named = (script: string, folder = '/Users/me/proj') => mentionsFolder(script, folder, '/Users/me')
  for (const script of ['ls /Users/me/proj', 'ls "/Users/me/proj/inbox"', 'cd ~/proj && ls', 'ls $HOME/proj/x', 'ls "${HOME}/proj"']) assert.ok(named(script), script)
  for (const script of ['ls /Users/me/proj-old', 'ls /Users/me/proj.bak', 'ls ~/proj2', 'ls /Users/me/other', 'ls proj/inbox']) assert.ok(!named(script), script)
  // Regex characters and non-ASCII names are taken as they are.
  assert.ok(named('ls "/tmp/a+b (1)/x"', '/tmp/a+b (1)'))
  assert.ok(!named('ls /tmp/项目旧', '/tmp/项目'))
})
