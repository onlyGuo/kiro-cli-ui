// End-to-end smoke test: launches the built app against the mock kiro-cli,
// drives a full chat turn and saves screenshots. Run `npm run build` first.
//   node scripts/e2e.mjs [screenshot-dir]

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright-core'

const root = join(import.meta.dirname, '..')
const shots = process.argv[2] || join(tmpdir(), 'super-claude-shots')
mkdirSync(shots, { recursive: true })

const base = mkdtempSync(join(tmpdir(), 'super-claude-e2e-'))
const ws = join(base, 'demo-project')
mkdirSync(join(ws, 'src'), { recursive: true })
writeFileSync(join(ws, 'README.md'), '# Demo project\n')
writeFileSync(join(ws, 'src', 'hello.ts'), "export function hello(name: string) {\n  return 'Hello ' + name\n}\n")
const userData = join(base, 'user-data')
mkdirSync(userData, { recursive: true })
writeFileSync(
  join(userData, 'prefs.json'),
  JSON.stringify({
    cliPath: join(root, 'scripts', 'mock-kiro-cli.mjs'),
    theme: process.env.THEME || 'dark',
    language: 'en',
    workspaces: [{ path: ws, name: 'demo-project', trust: 'trusted', lastOpened: Date.now() }]
  })
)

const app = await electron.launch({
  args: [join(root, 'out', 'main', 'index.js')],
  env: { ...process.env, SUPER_CLAUDE_USER_DATA: userData, TMPDIR: base, KIRO_HOME: join(base, 'kiro-home') }
})
const page = await app.firstWindow()
await page.setViewportSize({ width: 1320, height: 860 }).catch(() => {})
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
const shot = async (name) => {
  await page.waitForTimeout(250)
  await page.screenshot({ path: join(shots, `${name}.png`) })
  console.log('saved', name)
}
const step = async (name, fn) => {
  try {
    await fn()
  } catch (e) {
    await shot(`FAIL-${name}`)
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

await app.close()

// Signed-out account: the chat shows the sign-in screen.
const app2 = await electron.launch({
  args: [join(root, 'out', 'main', 'index.js')],
  env: { ...process.env, SUPER_CLAUDE_USER_DATA: userData, TMPDIR: base, KIRO_HOME: join(base, 'kiro-home'), MOCK_SIGNED_OUT: '1' }
})
const page2 = await app2.firstWindow()
page2.on('pageerror', (e) => errors.push(e.message))
try {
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
