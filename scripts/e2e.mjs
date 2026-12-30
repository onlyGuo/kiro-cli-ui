// End-to-end smoke test: launches the built app against the mock kiro-cli,
// drives a full chat turn and a digital employee, and saves screenshots.
// Run `npm run build` first.
//   node scripts/e2e.mjs [screenshot-dir]

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright-core'

const root = join(import.meta.dirname, '..')
const shots = process.argv[2] || join(tmpdir(), 'super-claude-shots')
mkdirSync(shots, { recursive: true })

const base = mkdtempSync(join(tmpdir(), 'super-claude-e2e-'))
const ws = join(base, 'demo-project')
mkdirSync(join(ws, 'src'), { recursive: true })
mkdirSync(join(ws, 'inbox'), { recursive: true })
writeFileSync(join(ws, 'README.md'), '# Demo project\n')
writeFileSync(join(ws, 'src', 'hello.ts'), "export function hello(name: string) {\n  return 'Hello ' + name\n}\n")
const userData = join(base, 'user-data')
mkdirSync(userData, { recursive: true })
const mock = join(root, 'scripts', 'mock-kiro-cli.mjs')
writeFileSync(
  join(userData, 'prefs.json'),
  JSON.stringify({
    cliPath: mock,
    theme: process.env.THEME || 'dark',
    language: 'en',
    workspaces: [{ path: ws, name: 'demo-project', trust: 'trusted', lastOpened: Date.now() }]
  })
)

// KIRO_CLI_PATH overrides the path in prefs, so it has to name the mock too.
const env = {
  ...process.env,
  KIRO_CLI_PATH: mock,
  SUPER_CLAUDE_USER_DATA: userData,
  SUPER_CLAUDE_EMPLOYEE_MIN_SECONDS: '1',
  TMPDIR: base,
  KIRO_HOME: join(base, 'kiro-home')
}
const app = await electron.launch({ args: [join(root, 'out', 'main', 'index.js')], env })
// Record notifications instead of showing them on the screen.
await app.evaluate(({ Notification }) => {
  globalThis.notices = []
  Notification.prototype.show = function () {
    globalThis.notices.push(this)
  }
})
const errors = []
const watched = new WeakSet()
/** Confirm dialogs are accepted, except while a step refuses them. */
let refuse = false
/** Collects the errors of a window and answers its confirm dialogs. */
const watch = (p) => {
  if (watched.has(p)) return p
  watched.add(p)
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  p.on('dialog', (d) => (refuse ? d.dismiss() : d.accept()))
  return p
}
app.on('window', watch)
const page = watch(await app.firstWindow())
await page.setViewportSize({ width: 1320, height: 860 }).catch(() => {})
const shot = async (name, p = page) => {
  await p.waitForTimeout(250)
  await p.screenshot({ path: join(shots, `${name}.png`) })
  console.log('saved', name)
}
const step = async (name, fn) => {
  try {
    await fn()
  } catch (e) {
    for (const [i, p] of app.windows().entries()) await shot(`FAIL-${name}${i ? `-${i + 1}` : ''}`, p).catch(() => {})
    if (errors.length) console.error('Renderer errors:\n' + errors.join('\n'))
    throw new Error(`${name}: ${e.message}`)
  }
}

await step('empty', async () => {
  await page.getByText('What should we build in demo-project?').waitFor({ timeout: 15000 })
  await shot('01-empty')
})

await step('new chat', async () => {
  await page.getByRole('button', { name: 'New chat' }).last().click()
  await page.locator('textarea').waitFor()
  await page.getByText('connected').waitFor()
})

await step('slash popup', async () => {
  await page.locator('textarea').fill('/')
  await page.locator('.popover .menu-item').first().waitFor()
  await shot('02-slash-commands')
  await page.locator('textarea').fill('')
})

await step('prompt and approval', async () => {
  await page.locator('textarea').fill('Make the greeting friendlier')
  await page.keyboard.press('Enter')
  await page.locator('.perm').waitFor({ timeout: 10000 })
  await shot('03-permission')
  // A running session's history is still being written: it cannot be hired from.
  const row = page.locator('.sess', { hasText: 'Make the greeting friendlier' })
  const runningId = await row.getAttribute('title')
  await row.hover()
  await row.locator('.sess-actions button').click()
  await page.locator('.popover .menu-item', { hasText: 'Delete' }).waitFor()
  if (await page.locator('.popover .menu-item', { hasText: 'Hand to a digital employee…' }).count()) throw new Error('a running session is offered for hire')
  await page.keyboard.press('Escape')
  await page.locator('.sidebar .nav-item', { hasText: 'Digital employees' }).click()
  await page.getByRole('button', { name: 'New digital employee' }).click()
  const option = page.locator(`#emp-source option[value="${runningId}"]`)
  await option.waitFor({ state: 'attached' })
  if (!(await option.isDisabled()) || !(await option.textContent()).includes('running')) throw new Error('a running session can be chosen')
  await page.keyboard.press('Escape')
  await page.locator('button[title="Back to chat"]:visible').click()
  await page.locator('.perm button', { hasText: 'Allow' }).first().click()
  await page.getByText('Done. I updated').waitFor({ timeout: 10000 })
  const toggle = page.locator('.steps-toggle', { hasText: '3 steps' })
  await toggle.waitFor()
  if (await page.locator('.tool-head', { hasText: 'npm test' }).count()) throw new Error('steps should be collapsed after the turn')
  await shot('04-turn-complete')
  await toggle.click()
  await page.locator('.tool-head', { hasText: 'npm test' }).waitFor()
  await shot('04a-steps-expanded')
  await toggle.click()
})

await step('model picker', async () => {
  await page.locator('.chip', { hasText: 'Auto' }).click()
  await page.locator('.popover .menu-item', { hasText: 'Claude Opus 4.8' }).click()
  await page.locator('.chip', { hasText: 'Claude Opus 4.8' }).waitFor()
})

await step('narrow window keeps the bar on one row', async () => {
  for (const w of [1024, 900, 1320]) {
    await page.setViewportSize({ width: w, height: w === 1320 ? 860 : 667 })
    await page.waitForTimeout(300)
    const { width, h } = await page.evaluate(() => ({ width: innerWidth, h: document.querySelector('.composer-bar').getBoundingClientRect().height }))
    if (width !== w) throw new Error(`viewport is ${width}px, expected ${w}px`)
    if (w === 1024) await shot('04b-narrow')
    if (h > 44) throw new Error(`composer bar wrapped at ${w}px (height ${h}px)`)
  }
})

await step('session settings', async () => {
  await page.getByTitle('Session settings', { exact: true }).click()
  await page.getByText('Memory reflection').waitFor()
  await shot('05a-session-settings')
  const sw = page.locator('.opt-row', { hasText: 'Autopilot' }).locator('.switch')
  await sw.click()
  await page.locator('.chip', { hasText: 'Autopilot' }).waitFor()
  await sw.click()
  await page.locator('.chip', { hasText: 'Supervised' }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.chip', { hasText: 'Default' }).click()
  await page.locator('.popover input').fill('bug')
  await page.locator('.popover .menu-item', { hasText: 'Bug Fix' }).waitFor()
  await shot('05b-mode-search')
  await page.keyboard.press('Escape')
})

await step('inspector', async () => {
  await page.getByTitle('MCP servers', { exact: true }).click()
  await page.getByText('linear', { exact: true }).waitFor()
  await shot('05-mcp-inspector')
  await page.getByTitle('Context', { exact: true }).click()
  await page.getByText('of the context window used').waitFor()
  await page.getByTitle('Context', { exact: true }).click()
})

await step('restart agent and replay session', async () => {
  await page.getByTitle('More', { exact: true }).click()
  await page.locator('.popover .menu-item', { hasText: 'Restart agent' }).click()
  await page.locator('.msg-user', { hasText: 'Make the greeting friendlier' }).waitFor({ timeout: 10000 })
  await page.locator('.msg-agent', { hasText: 'Done. I updated' }).waitFor()
  await page.getByText('connected').waitFor()
})

await step('local slash command', async () => {
  await page.locator('textarea').fill('/usage')
  await page.keyboard.press('Enter')
  await page.locator('.inspector .usage-track').first().waitFor()
  await page.locator('.usage-meter').click()
})

await step('session list', async () => {
  await page.locator('.sess', { hasText: 'Make the greeting friendlier' }).waitFor()
})

await step('settings', async () => {
  await page.getByRole('button', { name: /Settings/ }).last().click()
  await page.getByText('kiro-cli binary').waitFor()
  await shot('06-settings-general')
  await page.locator('.settings-nav .nav-item', { hasText: 'CLI settings' }).click()
  await page.getByText('chat.enableWorkflows').waitFor()
  await shot('07-settings-cli')
  await page.locator('.settings-nav .nav-item', { hasText: 'Models' }).click()
  await page.getByText('claude-opus-4.8').waitFor()
  await page.locator('.settings-nav .nav-item', { hasText: 'Steering & skills' }).click()
  await page.getByRole('button', { name: /New steering file/ }).waitFor()
  await page.getByRole('button', { name: /New steering file/ }).click()
  await page.locator('.modal input').fill('tech')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await page.locator('.editor textarea').waitFor()
  await page.getByText('inclusion: always', { exact: false }).first().waitFor().catch(() => {})
  await shot('08-settings-files')
})

await step('switch to Chinese', async () => {
  await page.locator('.settings-nav .nav-item', { hasText: 'General' }).click()
  await page.getByRole('button', { name: '中文' }).click()
  await page.getByText('界面语言').waitFor()
  await page.locator('.settings-nav .nav-item', { hasText: 'MCP 服务器' }).waitFor()
  await shot('10-settings-zh')
  await page.locator('button[title="返回对话"]:visible').click()
  await page.locator('.sess', { hasText: 'Make the greeting friendlier' }).click()
  await page.getByText('已连接').waitFor()
  await page.locator('textarea[placeholder^="向 Super Claude 提问"]').waitFor()
  await page.locator('.chip', { hasText: '需要审批' }).waitFor()
  await page.getByTitle('会话设置', { exact: true }).click()
  await page.getByText('记忆整理').waitFor()
  await shot('11-chat-zh')
  await page.keyboard.press('Escape')
  await page.locator('textarea').fill('/')
  await page.locator('.popover .menu-item', { hasText: '显示命令和快捷键' }).waitFor()
  await page.locator('textarea').fill('')
  await page.locator('.sidebar .nav-item', { hasText: '设置' }).click()
  await page.getByRole('button', { name: 'English' }).click()
  await page.getByText('Interface language').waitFor()
})

await step('terminal', async () => {
  await page.locator('.sidebar .nav-item', { hasText: 'Terminal' }).click()
  await page.locator('.xterm').waitFor()
  await page.waitForTimeout(800)
  await shot('09-terminal')
})

// ---- Digital employees ------------------------------------------------------

/** The records the engine keeps, newest first. */
const records = () =>
  readdirSync(join(userData, 'employees'))
    .flatMap((id) => {
      try {
        return [JSON.parse(readFileSync(join(userData, 'employees', id, 'employee.json'), 'utf8')).employee]
      } catch {
        return [] // being deleted
      }
    })
    .sort((a, b) => b.createdAt - a.createdAt)
const until = async (what, check, ms = 20000) => {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 100))
  }
}
/** Runs fn on the BrowserWindow behind a page. */
const native = async (p, fn) => (await app.browserWindow(p)).evaluate(fn)
const windowCount = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
const openWindow = async (click) => {
  const opened = app.waitForEvent('window')
  await click()
  return watch(await opened)
}
/** Sidebar rows of the employees' sessions, which should not be listed. */
const listedSessions = async (p) => {
  const ids = records().flatMap((e) => [e.frontSessionId, e.workerSessionId]).filter(Boolean)
  for (const id of ids) {
    if (!existsSync(join(base, 'super-claude-mock', 'sessions', `${id}.json`))) throw new Error(`no session ${id} to hide`)
  }
  await p.locator('.sess', { hasText: 'Make the greeting friendlier' }).waitFor()
  let listed = 0
  for (const id of ids) listed += await p.locator(`.sess[title="${id}"]`).count()
  return listed
}

const chatInput = (p) => p.locator('.emp-composer textarea')
const say = async (p, text) => {
  await chatInput(p).fill(text)
  await chatInput(p).press('Enter')
}
const pill = (p, text) => p.locator('.emp-title .pill', { hasText: text })
const tab = (p, name) => p.locator('.emp-tabs button', { hasText: name }).click()
let small

// The chat session made above, which an employee is hired from.
let chatId

await step('hire an employee from a chat session', async () => {
  const row = page.locator('.sess', { hasText: 'Make the greeting friendlier' })
  chatId = await row.getAttribute('title')
  const chooseFromSidebar = async () => {
    await row.hover()
    await row.locator('.sess-actions button').click()
    await page.locator('.popover .menu-item', { hasText: 'Hand to a digital employee…' }).click()
    await page.locator('.modal').getByText('It gets a copy of this session', { exact: false }).waitFor()
    const chosen = [await page.locator('#emp-workspace').inputValue(), await page.locator('#emp-source').inputValue()]
    if (chosen[0] !== ws || chosen[1] !== chatId) throw new Error(`preselected ${chosen.join(', ')}`)
  }
  const create = page.locator('.modal').getByRole('button', { name: 'Create' })

  // Cancel while the session is being copied: nobody is hired and no copy is left.
  const sessionFiles = () => readdirSync(join(base, 'super-claude-mock', 'sessions')).sort().join()
  await chooseFromSidebar()
  await page.locator('#emp-task').fill('one-time: never mind')
  const before = sessionFiles()
  await app.evaluate(() => (process.env.MOCK_SECOND_FORK = 'slow'))
  await create.click()
  await until('the first copy', () => sessionFiles() !== before)
  await page.locator('.modal').getByRole('button', { name: 'Cancel' }).click()
  await page.locator('.modal').waitFor({ state: 'detached' })
  await until('the copies to go', () => sessionFiles() === before)
  await page.waitForTimeout(500)
  if (records().length) throw new Error('the cancelled hire went through')
  await page.getByText('Hire a digital employee').waitFor()
  await app.evaluate(() => delete process.env.MOCK_SECOND_FORK)

  await chooseFromSidebar()
  await page.locator('#emp-task').fill('one-time: carry on with this session')
  await shot('employee-00-from-session')
  await create.click()
  await page.locator('.emp-line', { hasText: 'Inherited the session: Make the greeting friendlier' }).waitFor()
  await page.locator('.task-card.pending').waitFor()
  await shot('employee-00a-inherited')
  if (records()[0].source?.sessionId !== chatId) throw new Error(`source ${JSON.stringify(records()[0].source)}`)

  await page.evaluate(() => window.kiro.prefs.set({ language: 'zh' }))
  await page.reload()
  await page.locator('.sidebar .nav-item', { hasText: '数字员工' }).click()
  await page.locator('.task-card.pending').waitFor()
  await page.locator('.emp-line', { hasText: '已继承会话：Make the greeting friendlier' }).waitFor()
  await shot('employee-00b-inherited-zh')
  await page.evaluate(() => window.kiro.prefs.set({ language: 'en' }))
  await page.reload()

  // The header leads back to the original session, which is as it was. One that
  // is gone is said to be gone, not opened as an empty chat.
  await page.locator('.sidebar .nav-item', { hasText: 'Digital employees' }).click()
  const link = page.locator('.emp-source button', { hasText: 'Inherited from: Make the greeting friendlier' })
  const chatFile = join(base, 'super-claude-mock', 'sessions', `${chatId}.json`)
  renameSync(chatFile, `${chatFile}.gone`)
  await link.click()
  await page.locator('.toast', { hasText: 'That session no longer exists' }).waitFor()
  await shot('employee-00c-source-gone')
  renameSync(`${chatFile}.gone`, chatFile)
  await link.click()
  await page.locator('.msg-user', { hasText: 'Make the greeting friendlier' }).waitFor()
  await page.locator('.msg-agent', { hasText: 'Done. I updated' }).waitFor()
  if (await page.locator('.msg-user').count() !== 1) throw new Error('the original session got more messages')

  // Without it, the steps below start with no employees.
  await page.locator('.sidebar .nav-item', { hasText: 'Digital employees' }).click()
  await page.getByTitle('Delete', { exact: true }).click()
  await page.getByText('Hire a digital employee').waitFor()
})

await step('employee intake', async () => {
  await page.locator('.sidebar .nav-item', { hasText: 'Digital employees' }).click()
  await page.getByText('Hire a digital employee').waitFor()
  await shot('employee-01-empty')
  await page.getByRole('button', { name: 'New digital employee' }).click()
  await page.locator('#emp-task').fill('Summarize new files in inbox')
  await shot('employee-02-new')
  await page.locator('.modal').getByRole('button', { name: 'Create' }).click()
  await page.locator('.emp-chat .msg-agent', { hasText: 'one-time task or a continuous one' }).waitFor()
  await shot('employee-03-intake')
  await say(page, 'continuous, every 1 seconds')
  const card = page.locator('.task-card.pending')
  await card.getByText('Checks inbox every 1 s').waitFor()
  // Watched content reaches an agent that approves its own actions: say so.
  await card.locator('.task-notice', { hasText: 'can steer this agent' }).waitFor()
  // The chat keeps following when content grows between a scroll to the bottom
  // and its scroll event, as a card that renders late does.
  await page.locator('.emp-chat .msg-agent', { hasText: 'press Start.' }).waitFor()
  const behind = await page.evaluate(async () => {
    const el = document.querySelector('.emp-chat-scroll')
    const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r)))
    const added = []
    const grow = () => added.push(el.firstElementChild.appendChild(Object.assign(document.createElement('div'), { style: 'flex: none; height: 40px' })))
    el.scrollTop = el.scrollHeight
    await frame()
    grow()
    el.scrollTop = el.scrollHeight
    grow()
    await frame()
    grow()
    await frame()
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    for (const d of added) d.remove()
    return distance
  })
  if (behind > 8) throw new Error(`the chat stopped following: ${behind}px behind`)
  await shot('employee-04-task-card')
  // Confirming has to name the card revision the user saw.
  const unnamed = await page.evaluate(async () => window.kiro.employee.confirm((await window.kiro.employee.list()).result[0].id, {}))
  if (unnamed.ok) throw new Error('a confirm without the card revision was accepted')
  await card.getByRole('button', { name: 'Start', exact: true }).click()
  await pill(page, 'Watching').waitFor()
  await shot('employee-05-watching')
  // At the main window's minimum size.
  await page.setViewportSize({ width: 880, height: 560 })
  await page.waitForTimeout(300)
  const cut = await page.evaluate(() =>
    [...document.querySelectorAll('.emp-actions button, .emp-tabs button, .emp-composer .send')]
      .filter((b) => b.getBoundingClientRect().right > innerWidth)
      .map((b) => b.title || b.textContent)
  )
  if (cut.length) throw new Error(`clipped at 880px: ${cut.join(', ')}`)
  await shot('employee-05a-min-window')
  await page.setViewportSize({ width: 1320, height: 860 })
  await tab(page, 'Task card')
  await page.locator('.task-card', { hasText: 'Current task card' }).waitFor()
  await shot('employee-05b-card-tab')
})

await step('employee wakes on a new file', async () => {
  await tab(page, 'Activity')
  writeFileSync(join(ws, 'inbox', 'a.txt'), 'hello\n')
  await page.locator('.emp-wake', { hasText: 'added inbox/a.txt' }).locator('.pill', { hasText: 'Round done' }).waitFor({ timeout: 20000 })
  await pill(page, 'Watching').waitFor()
  await shot('employee-06-activity')
  await tab(page, 'Work session')
  await page.locator('.emp-work .msg-agent', { hasText: 'Woken: files changed: added inbox/a.txt' }).waitFor()
  await shot('employee-07-work-session')
})

await step('small chat window', async () => {
  small = await openWindow(() => page.getByRole('button', { name: 'Chat window' }).click())
  await say(small, 'what is the progress?')
  await small.locator('.emp-chat .msg-agent', { hasText: 'Here is where things stand.' }).waitFor({ timeout: 15000 })
  await shot('employee-08-small-window', small)

  // A reply that keeps running commands can be stopped, by button or Escape.
  const stopped = small.locator('.emp-line', { hasText: 'Reply stopped' })
  await say(small, 'LONG_REPLY')
  await small.locator('.emp-chat .msg-agent', { hasText: 'Working on it.' }).waitFor({ timeout: 15000 })
  // Stop stays while something is typed, next to Send.
  await chatInput(small).fill('one more thing')
  const clippedButtons = await small.evaluate(() => [...document.querySelectorAll('.emp-composer button')].filter((b) => b.getBoundingClientRect().right > innerWidth).length)
  if (clippedButtons || (await small.locator('.emp-composer button').count()) !== 2) throw new Error('expected Stop and Send')
  await shot('employee-08a-stop-reply', small)
  await chatInput(small).fill('')
  await small.getByTitle('Stop (Esc)', { exact: true }).click()
  await stopped.waitFor()
  await small.locator('.emp-composer .send.stop').waitFor({ state: 'detached' })
  await say(small, 'LONG_REPLY')
  await small.locator('.emp-composer .send.stop').waitFor()
  await chatInput(small).press('Escape')
  await stopped.nth(1).waitFor()
  await small.locator('.emp-composer .send.stop').waitFor({ state: 'detached' })

  const onTop = () => native(small, (w) => w.isAlwaysOnTop())
  if (!(await onTop())) throw new Error('the small window should stay on top')
  await small.getByTitle('Stop keeping on top').click()
  await until('unpinned', async () => !(await onTop()))
  await small.getByTitle('Keep on top', { exact: true }).click()

  // It has to fit at its minimum width.
  await native(small, (w) => w.setSize(340, 640))
  await small.waitForTimeout(300)
  const clipped = await small.evaluate(() =>
    [...document.querySelectorAll('.emp-window-head button, .emp-window-bar button, .emp-composer .send')]
      .filter((b) => b.getBoundingClientRect().right > innerWidth)
      .map((b) => b.title || b.textContent)
  )
  if (clipped.length) throw new Error(`clipped at 340px: ${clipped.join(', ')}`)
  await shot('employee-09-small-narrow', small)
})

await step('new instructions reach the worker', async () => {
  // The small window does not show the work session, so it gets none of it.
  await small.evaluate(() => {
    window.workEvents = 0
    window.kiro.employee.onEvent((e) => e.type === 'worker' && window.workEvents++)
  })
  await say(small, 'also list file sizes')
  await small.locator('.emp-line', { hasText: 'The task received: also list file sizes' }).waitFor({ timeout: 20000 })
  await page.locator('.emp-work .msg-agent', { hasText: 'Instructions: also list file sizes' }).waitFor({ timeout: 20000 })
  await small.locator('.emp-window-bar .pill', { hasText: 'Watching' }).waitFor({ timeout: 20000 })
  if (await small.evaluate(() => window.workEvents)) throw new Error('the small window got the work session')
  await shot('employee-10-instruction', small)
})

await step('pause and resume', async () => {
  await page.locator('.emp-actions').getByRole('button', { name: 'Pause' }).click()
  await pill(page, 'Paused').waitFor()
  await small.locator('.emp-window-bar .pill', { hasText: 'Paused' }).waitFor()
  await shot('employee-11-paused')
  await shot('employee-11b-paused-small', small)
  await page.locator('.emp-actions').getByRole('button', { name: 'Resume' }).click()
  await pill(page, 'Watching').waitFor()
})

await step('employee sessions stay out of the sidebar and the palette', async () => {
  await page.locator('.ws-head', { hasText: 'demo-project' }).hover()
  await page.locator('.ws-head .ws-actions button').last().click()
  await page.locator('.popover .menu-item', { hasText: 'Refresh sessions' }).click()
  await page.waitForTimeout(800)
  if (await listedSessions(page)) throw new Error('employee sessions are listed')
  await native(page, (w) => w.webContents.send('menu', 'command-palette'))
  await page.locator('.palette-list .menu-item', { hasText: 'Make the greeting friendlier' }).waitFor()
  // They have no title in the mock, so they would show as untitled.
  if (await page.locator('.palette-list .menu-item', { hasText: 'Untitled session' }).count()) throw new Error('employee sessions are in the palette')
  await page.locator('.palette-input').press('Escape')
})

await step('a second instance leaves the employees to the first', async () => {
  const second = await electron.launch({ args: [join(root, 'out', 'main', 'index.js')], env })
  try {
    const p = watch(await second.firstWindow())
    await p.locator('.sidebar .nav-item', { hasText: 'Digital employees' }).waitFor()
    const r = await p.evaluate(async (cwd) => [await window.kiro.employee.list(), await window.kiro.employee.create({ cwd, task: 'x' })], ws)
    if (r[0].result.length || !/Another Super Claude instance/.test(r[1].error?.message)) throw new Error(JSON.stringify(r))
  } finally {
    await second.close()
  }
})

let main
await step('keeps working with the main window closed', async () => {
  await native(page, (w) => w.close())
  await until('the main window to close', async () => (await windowCount()) === 1)
  writeFileSync(join(ws, 'inbox', 'b.txt'), 'more\n')
  await until('a wake without the window', () => records()[0].wakes.some((w) => w.reason.includes('inbox/b.txt') && w.outcome === 'ok'))
  main = await openWindow(() => app.evaluate(({ app }) => app.emit('activate')))
  await main.setViewportSize({ width: 1320, height: 860 }).catch(() => {})
  if (await listedSessions(main)) throw new Error('employee sessions are listed')
  await main.locator('.sidebar .nav-item', { hasText: 'Digital employees' }).click()
  await tab(main, 'Activity')
  await main.locator('.emp-wake', { hasText: 'added inbox/b.txt' }).waitFor()
  await shot('employee-12-woke-while-closed', main)
})

await step('open in the main window', async () => {
  await main.locator('button[title="Back to chat"]:visible').click()
  await small.getByTitle('Open in main window', { exact: true }).click()
  await main.locator('.emp-title', { hasText: 'Summarize new files in inbox' }).waitFor()
  // With the main window closed, a new one opens on the employee.
  await native(main, (w) => w.close())
  await until('the main window to close', async () => (await windowCount()) === 1)
  main = await openWindow(() => small.getByTitle('Open in main window', { exact: true }).click())
  await main.setViewportSize({ width: 1320, height: 860 }).catch(() => {})
  await main.locator('.emp-title', { hasText: 'Summarize new files in inbox' }).waitFor()
})

await step('employees in Chinese', async () => {
  await main.evaluate(() => window.kiro.prefs.set({ language: 'zh' }))
  await main.reload()
  await small.reload()
  await small.locator('.emp-window-bar .pill', { hasText: '监听中' }).waitFor()
  await shot('employee-zh-01-small', small)
  await main.locator('.sidebar .nav-item', { hasText: '数字员工' }).click()
  await main.locator('.emp-chat .msg-agent').first().waitFor()
  await shot('employee-zh-02-chat', main)
  await tab(main, '任务卡')
  await shot('employee-zh-03-card', main)
  await tab(main, '运行记录')
  await shot('employee-zh-04-activity', main)

  // A second one, with a check script, in a folder picked in the (stubbed) system
  // dialog: its pending card in the view and the small window.
  const folder = join(base, '另一个项目')
  mkdirSync(folder)
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, folder)
  await main.getByRole('button', { name: '新建数字员工' }).click()
  // A chosen session says what is copied, and another workspace drops the choice.
  const source = main.locator('#emp-source')
  await source.locator(`option[value="${chatId}"]`).waitFor({ state: 'attached' })
  await source.selectOption(chatId)
  await main.locator('.modal').getByText('它拿到的是这个会话当前内容的副本', { exact: false }).waitFor()
  await shot('employee-zh-04a-from-session', main)
  await main.getByRole('button', { name: '选择文件夹…' }).click()
  await until('the folder to be selected', async () => (await main.locator('#emp-workspace').inputValue()) === folder)
  if (await source.inputValue()) throw new Error('the session choice survived a change of workspace')
  await main.locator('#emp-task').fill('持续监控：用 script 检查 flag.txt，里面有内容就处理掉')
  await main.locator('.modal').getByRole('button', { name: '创建' }).click()
  await main.locator('.task-card.pending .task-script').waitFor()
  await main.locator('.task-card.pending .task-notice', { hasText: '检查脚本直接以你的账户运行' }).waitFor()
  await main.locator('.task-card.pending .task-notice', { hasText: '文字可能左右它的行为' }).waitFor()
  if (records()[0].cwd !== folder) throw new Error(`created in ${records()[0].cwd}`)
  await pill(main, '待确认').waitFor()
  await shot('employee-zh-05-script-card', main)
  const other = await openWindow(() => main.getByRole('button', { name: '小窗' }).click())
  await other.locator('.task-card.pending').waitFor()
  await native(other, (w) => w.setSize(340, 640))
  await other.reload()
  await other.locator('.task-card.pending').waitFor()
  await other.waitForTimeout(500)
  // A card taller than the window starts at its title.
  const above = await other.evaluate(() => document.querySelector('.task-card-title').getBoundingClientRect().top < document.querySelector('.emp-chat-scroll').getBoundingClientRect().top)
  if (above) throw new Error('the card title is scrolled out of view')
  await shot('employee-zh-06-small-card', other)
  await main.getByTitle('删除', { exact: true }).click()
  await until('the second one to go', () => records().length === 1)
  await until('its window to close', async () => (await windowCount()) === 2)
})

await step('a watched folder that goes missing is reported', async () => {
  await tab(main, '对话')
  renameSync(join(ws, 'inbox'), join(ws, 'inbox-away'))
  await main.locator('.emp-detail > .notice', { hasText: 'inbox 不存在' }).waitFor()
  await small.locator('.emp-line', { hasText: 'inbox 不存在' }).waitFor()
  await shot('employee-zh-06a-missing', main)
  await shot('employee-zh-06b-missing-small', small)
  renameSync(join(ws, 'inbox-away'), join(ws, 'inbox'))
  await main.locator('.emp-detail > .notice', { hasText: 'inbox 不存在' }).waitFor({ state: 'detached' })
})

await step('stop', async () => {
  await main.locator('.emp-actions').getByRole('button', { name: '停止' }).click()
  await pill(main, '已停止').waitFor()
  await small.locator('.emp-window-bar .pill', { hasText: '已停止' }).waitFor()
  writeFileSync(join(ws, 'inbox', 'c.txt'), 'late\n')
  await main.waitForTimeout(2500)
  if (records()[0].wakes.some((w) => w.reason.includes('inbox/c.txt'))) throw new Error('it woke after Stop')
  await shot('employee-zh-07-stopped', main)
})

await step('a one-time task pauses after its step, asks, finishes and notifies', async () => {
  await main.getByRole('button', { name: '新建数字员工' }).click()
  await main.locator('#emp-task').fill('one-time SLOW ASK_USER: tidy the notes')
  await main.locator('.modal').getByRole('button', { name: '创建' }).click()
  await main.locator('.task-card.pending').getByRole('button', { name: '开始', exact: true }).click()
  await tab(main, '运行记录')
  await main.locator('.emp-now', { hasText: 'Slow step 1' }).waitFor()
  await shot('employee-zh-08-working', main)
  await main.locator('.emp-now', { hasText: 'Slow step 2' }).waitFor()
  await main.locator('.emp-actions').getByRole('button', { name: '暂停', exact: true }).click()
  await main.locator('.emp-actions').getByRole('button', { name: '立即暂停' }).waitFor()
  await shot('employee-zh-09-pausing', main)
  await pill(main, '已暂停').waitFor()
  await main.locator('.emp-actions').getByRole('button', { name: '继续' }).click()

  await pill(main, '需要你处理').waitFor({ timeout: 20000 })
  await main.locator('.sidebar .badge', { hasText: '1' }).waitFor()
  await tab(main, '对话')
  await main.locator('.emp-note', { hasText: 'Which color should the report use?' }).waitFor()
  // The reply left mid-reveal when the tab changed finishes on the way back.
  await main.locator('.emp-chat .msg-agent', { hasText: 'press Start.' }).waitFor()
  await shot('employee-zh-10-needs-you', main)
  await say(main, 'also the answer is blue')
  await pill(main, '已完成').waitFor({ timeout: 20000 })
  await main.locator('.emp-note', { hasText: '任务完成' }).waitFor()
  await shot('employee-zh-11-done', main)

  const name = '「one-time SLOW ASK_USER: tidy the notes」'
  const notices = await app.evaluate(() => globalThis.notices.map((n) => n.title))
  // The missing folder earlier notified once.
  if (notices.filter((n) => n.endsWith('看不到监听的文件')).length !== 1) throw new Error(`watch notifications: ${notices.join(' | ')}`)
  for (const title of [`${name}需要你处理`, `${name}已完成`]) if (!notices.includes(title)) throw new Error(`notifications: ${notices.join(' | ')}`)
  const clicked = await openWindow(() => app.evaluate(() => globalThis.notices.at(-1).emit('click')))
  await clicked.locator('.emp-note', { hasText: '任务完成' }).waitFor()
  await main.evaluate(() => window.kiro.prefs.set({ language: 'en' }))
})

// ---- Project folders --------------------------------------------------------

// A second project, opened through the stubbed folder dialog, with a library next to it.
const proj = join(base, 'folders-project')
const moved = join(base, 'folders-project-moved')
const lib = join(base, 'shared-lib')
mkdirSync(join(proj, 'src'), { recursive: true })
mkdirSync(join(lib, 'src'), { recursive: true })
writeFileSync(join(proj, 'README.md'), '# Folders project\n')
writeFileSync(join(lib, 'src', 'util.ts'), 'export const util = 1\n')
await app.evaluate(({ ipcMain }) => {
  globalThis.requests = []
  ipcMain.on('acp:request', (_e, _conn, _token, method, params) => globalThis.requests.push({ method, params }))
})
/** The parameters of each ACP request of this method the app has sent since. */
const sent = (method) => app.evaluate((_, m) => globalThis.requests.filter((r) => r.method === m).map((r) => r.params), method)
const pickNext = (dir) =>
  app.evaluate(({ dialog }, d) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] })
  }, dir)
const mockSessions = () => {
  const dir = join(base, 'super-claude-mock', 'sessions')
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ id: f.slice(0, -5), ...JSON.parse(readFileSync(join(dir, f), 'utf8')) }))
}
const projectHead = (name) => main.locator('.ws-head', { has: main.locator('.grow', { hasText: new RegExp(`^${name}$`) }) })
const openSettings = async (name, item = 'Project settings…') => {
  await projectHead(name).hover()
  await projectHead(name).locator('.ws-actions button').last().click()
  await main.locator('.popover .menu-item', { hasText: item }).click()
  await main.locator('.modal .folder').first().waitFor()
}
const modal = main.locator('.modal')
const folderRow = (path) => modal.locator('.folder', { hasText: path })
const addFolder = async (dir) => {
  await pickNext(dir)
  await modal.getByRole('button', { name: 'Add folder…' }).click()
}
const changeMain = async (dir) => {
  await pickNext(dir)
  await modal.getByRole('button', { name: 'Change…' }).click()
}
/** Picks a main folder that the dialog takes. */
const moveTo = async (dir) => {
  await changeMain(dir)
  await modal.locator('.folder').first().getByText(dir, { exact: true }).waitFor()
}
const save = async () => {
  await modal.getByRole('button', { name: 'Save' }).click()
  await modal.waitFor({ state: 'detached' })
}
const newChatHere = () => main.locator('.sidebar .nav-item', { hasText: 'New chat' }).click()
/** Waits until the app has sent one more request of this method, and returns it. */
const next = async (method, act) => {
  const before = (await sent(method)).length
  await act()
  await until(method, async () => (await sent(method)).length > before)
  return (await sent(method)).at(-1)
}
const expectFolders = (params, cwd, extra) => {
  if (params.cwd !== cwd || JSON.stringify(params.additionalDirectories) !== JSON.stringify(extra)) throw new Error(`sent ${JSON.stringify(params)}`)
}
let folderChat

await step('a second project with one folder sends no additional directories', async () => {
  // The language was switched back without telling this window.
  await main.reload()
  await pickNext(proj)
  const created = await next('session/new', () => main.locator('.sidebar .nav-item', { hasText: 'Open folder…' }).click())
  expectFolders(created, proj, undefined)
  if ('additionalDirectories' in created) throw new Error('additionalDirectories without extra folders')
  await main.locator('.header-sub', { hasText: proj }).waitFor()
  await main.getByText('connected').waitFor()
})

await step('add a folder in project settings', async () => {
  await openSettings('folders-project')
  // Another project's main folder cannot be chosen.
  await changeMain(ws)
  await main.locator('.toast', { hasText: 'The project demo-project already uses that folder.' }).waitFor()
  await addFolder(lib)
  await folderRow(lib).waitFor()
  // Neither a repeat nor the main folder is added.
  await addFolder(lib)
  await addFolder(proj)
  await main.waitForTimeout(300)
  const rows = await modal.locator('.folder').allTextContents()
  if (rows.length !== 2 || !rows[0].includes(proj) || !rows[1].includes(lib)) throw new Error(`folders: ${rows}`)
  await shot('folders-01-settings', main)
  // The agent restarts and the open chat is loaded again with both folders.
  const starts = (await sent('initialize')).length
  expectFolders(await next('session/load', save), proj, [lib])
  if ((await sent('initialize')).length !== starts + 1) throw new Error('the agent did not restart')
  await main.locator('.header-sub .pill', { hasText: '+1' }).waitFor()
  await main.locator(`.ws-head .grow[title*="+ ${lib}"]`).waitFor()
})

await step('a chat works in both folders and can mention their files', async () => {
  expectFolders(await next('session/new', newChatHere), proj, [lib])
  await until('a session in both folders', () => mockSessions().some((s) => s.cwd === proj && s.additionalDirectories?.join() === lib))
  await main.getByText('connected').waitFor()
  await main.locator('textarea').fill('Check @util')
  const option = main.locator('.popover .menu-item', { hasText: '[shared-lib]/src/util.ts' })
  await option.waitFor()
  await shot('folders-02-mention', main)
  await option.click()
  const file = join(lib, 'src', 'util.ts')
  await main.locator(`.attachment[title="${file}"]`, { hasText: '[shared-lib]/src/util.ts' }).waitFor()
  // The caret moves on the next frame; until then Enter would pick again.
  await option.waitFor({ state: 'detached' })
  const { prompt } = await next('session/prompt', () => main.locator('textarea').press('Enter'))
  if (!prompt.some((b) => b.type === 'resource_link' && b.uri === `file://${file}`)) throw new Error(JSON.stringify(prompt))
  await main.locator('.perm button', { hasText: 'Allow' }).first().click()
  await main.getByText('Done. I updated').waitFor({ timeout: 10000 })
  folderChat = mockSessions().find((s) => s.title === 'Check @[shared-lib]/src/util.ts').id
  const fork = await next('session/fork', async () => {
    await main.getByTitle('More', { exact: true }).click()
    await main.locator('.popover .menu-item', { hasText: 'Fork session' }).click()
  })
  expectFolders(fork, proj, [lib])
  await main.locator('.toast', { hasText: 'Forked into a new session' }).waitFor()
})

await step('pinning does not restart, and a missing extra folder is left out', async () => {
  const starts = (await sent('initialize')).length
  await openSettings('folders-project')
  await modal.locator('.field', { hasText: 'Pin to top' }).locator('.switch').click()
  await save()
  await main.waitForTimeout(500)
  if ((await sent('initialize')).length !== starts) throw new Error('pinning restarted the agent')
  const gone = join(base, 'old-docs')
  mkdirSync(gone)
  await openSettings('folders-project')
  await addFolder(gone)
  await folderRow(gone).waitFor()
  await next('session/load', save)
  rmSync(gone, { recursive: true })
  expectFolders(await next('session/new', newChatHere), proj, [lib])
  await main.locator('.toast', { hasText: `Folder not found, left out of this session: ${gone}` }).waitFor()
  await openSettings('folders-project')
  await folderRow(gone).getByText('Not found').waitFor()
  await folderRow(gone).getByTitle('Remove').click()
  await next('session/load', save)
})

// The employee hired here moves with the project in the steps below.
let projEmployee
const employee = () => records().find((e) => e.id === projEmployee)

await step('a digital employee in the project works in both folders', async () => {
  mkdirSync(join(proj, 'inbox'))
  await main.locator('.sidebar .nav-item', { hasText: 'Digital employees' }).click()
  await main.getByRole('button', { name: 'New digital employee' }).click()
  await main.locator('#emp-workspace').selectOption(proj)
  await main.locator('#emp-task').fill('continuous, every 1 seconds: keep an eye on the inbox')
  await main.locator('.modal').getByRole('button', { name: 'Create' }).click()
  await main.locator('.task-card.pending').getByRole('button', { name: 'Start', exact: true }).click()
  projEmployee = records()[0].id
  await until('its first round', () => employee().wakes[0]?.outcome === 'ok')
  const { frontSessionId, workerSessionId } = employee()
  for (const id of [frontSessionId, workerSessionId]) {
    const session = mockSessions().find((s) => s.id === id)
    if (session?.cwd !== proj || session.additionalDirectories?.join() !== lib) throw new Error(JSON.stringify(session))
  }
})

await step('a missing main folder is named, with where to fix it', async () => {
  await main.locator(`.sess[title="${folderChat}"]`).click()
  await main.locator('.msg-agent', { hasText: 'Done. I updated' }).waitFor()
  renameSync(proj, moved)
  await main.getByTitle('More', { exact: true }).click()
  await main.locator('.popover .menu-item', { hasText: 'Restart agent' }).click()
  const why = `The folder ${proj} does not exist. Choose its new location in Project settings.`
  await main.locator('.toast', { hasText: why }).waitFor()
  await newChatHere()
  const notice = main.locator('.empty .notice.error', { hasText: why })
  await notice.waitFor()
  await main.waitForTimeout(500)
  if (/ENOENT|exited/.test(await notice.textContent())) throw new Error(await notice.textContent())
  await shot('folders-03-missing-main', main)
  // Its digital employee waits for the folder instead of running and failing.
  await until('the employee to wait', () => employee().watchProblems?.[0].problem === 'no-folder')
  if (employee().phase !== 'active' || employee().wakes.length !== 1 || employee().error) throw new Error(JSON.stringify(employee()))
})

await step('the main folder moves, and its sessions stay', async () => {
  await openSettings('folders-project')
  await folderRow(proj).getByText('Not found').waitFor()
  // Cancel discards.
  await moveTo(moved)
  await modal.getByRole('button', { name: 'Cancel' }).click()
  await modal.waitFor({ state: 'detached' })
  if (!(await main.evaluate(() => window.kiro.prefs.get())).workspaces.some((w) => w.path === proj)) throw new Error('Cancel saved the move')
  await openSettings('folders-project')
  await moveTo(moved)
  // The default name follows the folder, and the dialog says what happens to the sessions.
  if ((await modal.locator('input').inputValue()) !== 'folders-project-moved') throw new Error('the name did not follow')
  await modal.getByText('Sessions from the old folder stay in this project').waitFor()
  await modal.getByText('Digital employees moving to the new folder with it: 1').waitFor()
  await folderRow(moved).getByText('Not found').waitFor({ state: 'detached' })
  await shot('folders-04-move', main)
  await save()
  await main.locator('.header-sub', { hasText: moved }).waitFor()
  const old = main.locator(`.sess[title="${folderChat}"]`)
  await old.waitFor()
  expectFolders(await next('session/load', () => old.click()), moved, [lib])
  await main.locator('.msg-agent', { hasText: 'Done. I updated' }).waitFor()
  await main.getByText('connected').waitFor()
  if (await main.locator('.transcript .notice.error').count()) throw new Error('errors after the move')
  const { workspaces } = await main.evaluate(() => window.kiro.prefs.get())
  const paths = workspaces.map((w) => w.path)
  const mine = workspaces.find((w) => w.path === moved)
  if (paths.includes(proj) || mine?.previousPaths?.join() !== proj || (await projectHead('folders-project').count())) throw new Error(JSON.stringify(workspaces))
  await shot('folders-05-moved', main)
  expectFolders(await next('session/new', newChatHere), moved, [lib])
  await until('a chat in the new folder', () => mockSessions().some((s) => s.cwd === moved))
})

await step('its digital employee moved with it', async () => {
  await main.locator('.sidebar .nav-item', { hasText: 'Digital employees' }).click()
  await main.locator('.emp-item', { hasText: 'keep an eye on the inbox' }).click()
  await main.locator(`.emp-cwd[title="${moved}"]`).waitFor()
  await main.locator('.emp-line', { hasText: `Project folder changed to ${moved}` }).waitFor()
  // The renamed folder alone wakes nothing; a new file in it does.
  await main.waitForTimeout(2500)
  if (employee().wakes.length !== 1 || employee().watchProblems) throw new Error(JSON.stringify(employee()))
  await shot('folders-05a-employee-moved', main)
  writeFileSync(join(moved, 'inbox', 'new.txt'), 'data\n')
  await until('a round in the new folder', () => employee().wakes.some((w) => w.reason.includes('added inbox/new.txt') && w.outcome === 'ok'))
  const worker = mockSessions().find((s) => s.id === employee().workerSessionId)
  if (!worker.history.some((h) => h.text.includes(`changed from ${proj} to ${moved}`))) throw new Error('the worker was not told')
})

await step('moving during a reply asks, and drops it cleanly', async () => {
  const asked = []
  main.on('dialog', (d) => asked.push(d.message()))
  await main.locator(`.sess[title="${folderChat}"]`).click()
  await main.locator('.msg-agent', { hasText: 'Done. I updated' }).waitFor()
  await main.locator('textarea').fill('Once more')
  await main.keyboard.press('Enter')
  await main.locator('.perm').waitFor({ timeout: 10000 })
  renameSync(moved, proj)
  await openSettings('folders-project-moved')
  await moveTo(proj)
  // The open chat is loaded again in the folder it moved back to.
  expectFolders(await next('session/load', save), proj, [lib])
  await main.locator('.header-sub', { hasText: proj }).waitFor()
  await main.locator('.msg-agent', { hasText: 'Done. I updated' }).waitFor()
  await main.getByText('connected').waitFor()
  await main.waitForTimeout(1000)
  if (!asked.some((m) => m.includes('A reply is still being written'))) throw new Error(`asked: ${asked}`)
  if ((await main.locator('.transcript .notice.error').count()) || (await main.locator('.perm').count())) throw new Error('the stopped reply left traces')
  await projectHead('folders-project').waitFor()
})

await step('an untrusted project’s folder joins a trusted one only after a yes', async () => {
  const vendor = join(base, 'vendor')
  mkdirSync(vendor)
  await main.evaluate(async (dir) => {
    const { workspaces } = await window.kiro.prefs.get()
    await window.kiro.prefs.set({ workspaces: [...workspaces, { path: dir, name: 'vendor', trust: 'untrusted', lastOpened: 0 }] })
  }, vendor)
  await main.reload()
  await openSettings('folders-project')
  await addFolder(vendor)
  const asked = []
  const record = (d) => asked.push(d.message())
  main.on('dialog', record)
  refuse = true
  await modal.getByRole('button', { name: 'Save' }).click()
  await until('the question', () => asked.length)
  await main.waitForTimeout(300)
  refuse = false
  main.off('dialog', record)
  if (!asked[0].startsWith('These folders are marked untrusted') || !asked[0].includes(vendor)) throw new Error(`asked: ${asked}`)
  if (!(await modal.count())) throw new Error('the dialog closed')
  await modal.getByRole('button', { name: 'Cancel' }).click()
  await main.evaluate(async (dir) => {
    const { workspaces } = await window.kiro.prefs.get()
    await window.kiro.prefs.set({ workspaces: workspaces.filter((w) => w.path !== dir) })
  }, vendor)
  const mine = (await main.evaluate(() => window.kiro.prefs.get())).workspaces.find((w) => w.path === proj)
  if (mine.extraFolders.join() !== lib) throw new Error(`saved ${mine.extraFolders}`)
  await main.reload()
})

await step('adding a folder during a reply asks, and drops queued messages with it', async () => {
  const more = join(base, 'more-notes')
  mkdirSync(more)
  await main.locator(`.sess[title="${folderChat}"]`).click()
  await main.locator('.msg-agent', { hasText: 'Done. I updated' }).first().waitFor()
  await main.getByText('connected').waitFor()
  await main.locator('textarea').fill('And again')
  await main.keyboard.press('Enter')
  await main.locator('.perm').waitFor({ timeout: 10000 })
  // A message with a file waits for the turn to end.
  await main.locator('textarea').fill('Look at @util')
  const option = main.locator('.popover .menu-item', { hasText: '[shared-lib]/src/util.ts' })
  await option.click()
  await option.waitFor({ state: 'detached' })
  await main.locator('textarea').press('Enter')
  await main.locator('.queue-item').waitFor()
  await openSettings('folders-project')
  await addFolder(more)
  const starts = (await sent('initialize')).length
  const prompts = (await sent('session/prompt')).length
  const asked = []
  const record = (d) => asked.push(d.message())
  main.on('dialog', record)
  refuse = true
  await modal.getByRole('button', { name: 'Save' }).click()
  await until('the question', () => asked.length)
  await main.waitForTimeout(500)
  refuse = false
  main.off('dialog', record)
  if (!asked[0].includes('This change restarts the agent')) throw new Error(`asked: ${asked}`)
  // Refused: nothing is saved or restarted, and the reply goes on.
  if (!(await modal.count()) || (await sent('initialize')).length !== starts) throw new Error('refusing did not keep things')
  if ((await main.locator('.perm').count()) !== 1 || (await main.locator('.queue-item').count()) !== 1) throw new Error('refusing stopped the reply')
  expectFolders(await next('session/load', save), proj, [lib, more])
  await main.locator('.msg-agent', { hasText: 'Done. I updated' }).first().waitFor()
  await main.getByText('connected').waitFor()
  await main.waitForTimeout(1000)
  const left = await Promise.all(['.transcript .notice.error', '.perm', '.queue-item'].map((x) => main.locator(x).count()))
  if (left.some(Boolean) || (await sent('session/prompt')).length !== prompts) throw new Error(`left after the restart: ${left}`)
})

await step('project folders in Chinese, also in a small window', async () => {
  await main.evaluate(() => window.kiro.prefs.set({ language: 'zh' }))
  await main.reload()
  await openSettings('folders-project', '项目设置…')
  await modal.getByText('主文件夹', { exact: true }).waitFor()
  await shot('folders-06-settings-zh', main)
  await main.setViewportSize({ width: 880, height: 560 })
  await main.waitForTimeout(300)
  const [wide, scrolls] = await main.evaluate(() => {
    const body = document.querySelector('.modal-body')
    return [body.scrollWidth > body.clientWidth, body.scrollHeight > body.clientHeight]
  })
  if (wide || !scrolls) throw new Error(`the dialog ${wide ? 'is too wide' : 'does not scroll'}`)
  await shot('folders-07-settings-zh-small', main)
  await modal.getByRole('button', { name: '取消' }).click()
  await main.setViewportSize({ width: 1320, height: 860 })
  // The digital employee moved back with it; its chat says so.
  await main.locator('.sidebar .nav-item', { hasText: '数字员工' }).click()
  await main.locator('.emp-item', { hasText: 'keep an eye on the inbox' }).click()
  await main.locator(`.emp-cwd[title="${proj}"]`).waitFor()
  await main.locator('.emp-line').getByText(`项目文件夹已改为 ${proj}`, { exact: true }).waitFor()
  await shot('folders-08-employee-zh', main)
  // The steps after the relaunch go by the employees made before this one.
  await main.getByTitle('删除', { exact: true }).click()
  await until('the employee to go', () => !employee())
  await main.evaluate(() => window.kiro.prefs.set({ language: 'en' }))
})

await app.close()

// A relaunch with a signed-out account.
const app2 = await electron.launch({ args: [join(root, 'out', 'main', 'index.js')], env: { ...env, MOCK_SIGNED_OUT: '1' } })
const page2 = await app2.firstWindow()
page2.on('pageerror', (e) => errors.push(e.message))
try {
  // Employees come back after a relaunch, and their work session is replayed.
  await page2.locator('.sidebar .nav-item', { hasText: 'Digital employees' }).click()
  await page2.locator('.emp-title', { hasText: 'tidy the notes' }).waitFor()
  await page2.locator('.emp-tabs button', { hasText: 'Work session' }).click()
  await page2.locator('.emp-work .msg-agent', { hasText: 'Woken: resumed' }).waitFor({ timeout: 10000 })
  // The folder picked earlier is now the most recent workspace.
  await page2.locator('.ws-head', { hasText: 'demo-project' }).click()
  if (await listedSessions(page2)) throw new Error('employee sessions are listed after a relaunch')
  await page2.waitForTimeout(400)
  await page2.screenshot({ path: join(shots, 'employee-13-after-relaunch.png') })
  console.log('saved employee-13-after-relaunch')
  // Signed-out account: the chat shows the sign-in screen.
  await page2.getByRole('button', { name: 'New chat' }).last().click()
  await page2.getByText('Sign in to Kiro').waitFor({ timeout: 10000 })
  await page2.getByRole('button', { name: 'Log in to Kiro' }).waitFor()
  await page2.screenshot({ path: join(shots, '12-sign-in.png') })
  console.log('saved 12-sign-in')
} catch (e) {
  await page2.screenshot({ path: join(shots, 'FAIL-sign-in.png') })
  throw e
} finally {
  await app2.close()
}

if (errors.length) {
  console.error('Renderer errors:\n' + errors.join('\n'))
  process.exit(1)
}
console.log(`All steps passed. Screenshots in ${shots}`)
