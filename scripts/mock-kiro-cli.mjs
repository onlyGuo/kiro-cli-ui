#!/usr/bin/env node
// A stand-in for kiro-cli used to develop and test Super Claude without an
// account. It speaks the CLI V3 ACP dialect over stdio (`acp`) and fakes the
// plain subcommands the GUI calls. Run the app against it with:
//   npm run dev:mock
// Set MOCK_SIGNED_OUT=1 to exercise the sign-in flow, MOCK_PROMPT_LOG=<file>
// to record each prompt it receives as a JSON line. Sessions opened with the
// app's 'digital-employee' MCP server play a digital employee (see below);
// with MOCK_MCP_SIGNIN=1 they report an MCP server that needs a sign-in.

import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
const STORE = join(tmpdir(), 'super-claude-mock')
const SESSIONS_DIR = join(STORE, 'sessions')
mkdirSync(SESSIONS_DIR, { recursive: true })
const SETTINGS_FILE = join(STORE, 'settings.json')

const readJson = (f, d) => {
  try {
    return JSON.parse(readFileSync(f, 'utf8'))
  } catch {
    return d
  }
}
const out = (s) => process.stdout.write(s.endsWith('\n') ? s : s + '\n')
const has = (f) => args.includes(f)

const MODELS = [
  { id: 'auto', name: 'Auto', description: 'Picks the best model per task' },
  { id: 'claude-sonnet-4.6', name: 'Claude Sonnet 4.6', description: 'Balanced speed and quality' },
  { id: 'claude-opus-4.8', name: 'Claude Opus 4.8', description: 'Most capable' }
]

function plain() {
  const [cmd, sub] = args
  const settings = readJson(SETTINGS_FILE, { 'chat.defaultModel': 'auto' })
  switch (cmd) {
    case '--version':
    case 'version':
      if (args.some((a) => a.startsWith('--changelog'))) return out('## 3.11.0 (mock)\n- Mock changelog entry\n- Another change')
      return out('kiro-cli 3.11.0 (mock)')
    case 'whoami':
      if (process.env.MOCK_SIGNED_OUT) {
        process.stderr.write('Not logged in\n')
        process.exit(1)
      }
      return has('--format') || has('-f')
        ? out(JSON.stringify({ accountType: 'BuilderId', email: 'dev@example.com', region: 'us-east-1' }))
        : out('Logged in with Builder ID\nEmail: dev@example.com')
    case 'logout':
      return out('You are now logged out')
    case 'login':
      out('Opening browser for sign-in…')
      out('If the browser does not open, visit https://view.awsapps.com/start/#/device?user_code=ABCD-EFGH')
      setTimeout(() => {
        out('Logged in successfully')
        process.exit(0)
      }, 1500)
      return
    case 'settings': {
      if (sub === 'list') {
        const all = {
          'chat.defaultModel': { value: settings['chat.defaultModel'], description: 'Default model for new sessions', type: 'string' },
          'chat.enableWorkflows': { value: false, description: 'Enable declarative workflows', type: 'boolean' },
          'chat.enableCheckpoint': { value: false, description: 'Enable workspace checkpoints', type: 'boolean' },
          'telemetry.enabled': { value: true, description: 'Send usage telemetry', type: 'boolean' }
        }
        if (has('--all')) return out(JSON.stringify(all))
        return out(JSON.stringify(settings))
      }
      if (has('--delete') || has('-d')) {
        delete settings[args[args.length - 1]]
        writeFileSync(SETTINGS_FILE, JSON.stringify(settings))
        return out('Deleted')
      }
      if (args.length === 2) return out(String(settings[sub] ?? ''))
      settings[sub] = args[2] === 'true' ? true : args[2] === 'false' ? false : args[2]
      writeFileSync(SETTINGS_FILE, JSON.stringify(settings))
      return out(`Set ${sub} = ${args[2]}`)
    }
    case 'chat':
      if (has('--list-models')) return out(JSON.stringify(MODELS))
      if (has('--delete-session')) return out('Deleted session')
      if (has('--list-sessions')) return out('No sessions')
      break
    case 'agent':
      if (sub === 'list') return out('* kiro_default    Default agent\n  kiro_planner    Planning agent\n  reviewer        Code reviewer (workspace)')
      if (sub === 'validate') return out('✓ Agent configuration is valid')
      if (sub === 'set-default') return out(`Default agent set to ${args[2]}`)
      break
    case 'mcp':
      if (sub === 'status') return out(`${args[args.indexOf('--name') + 1]}: running, 4 tools`)
      if (sub === 'add') return out('Added MCP server')
      if (sub === 'remove') return out('Removed MCP server')
      if (sub === 'idp') return out('No organization sign-in is set up.')
      return out('No MCP servers')
    case 'diagnostic':
      return out(JSON.stringify({ 'q-details': { version: '3.11.0-mock' }, 'system-info': { os: process.platform, arch: process.arch } }, null, 2))
    case 'update':
      return out(has('--check') ? 'You are on the latest version (3.11.0)' : 'Already up to date')
    case 'integrations':
      return out('kiro-command-router: not installed')
    case 'issue':
      return out('Opened https://github.com/kirodotdev/Kiro/issues/new')
    case undefined:
      out('Kiro CLI (mock) interactive mode. Type anything; Ctrl+D to exit.')
      process.stdin.on('data', (d) => out(`> ${d.toString().trim()}`))
      return
  }
  process.stderr.write(`mock: unsupported command ${args.join(' ')}\n`)
  process.exit(2)
}

// ---------------------------------------------------------------------------
// MCP client, to call a session's tools the way kiro-cli does

async function mcpClient(server) {
  const env = { ...process.env, ...Object.fromEntries((server.env || []).map((e) => [e.name, e.value])) }
  const child = spawn(server.command, server.args || [], { env, stdio: ['pipe', 'pipe', 'inherit'] })
  const pending = new Map()
  let next = 1
  const fail = () => {
    for (const resolve of pending.values()) resolve({ error: { message: 'MCP server exited' } })
    pending.clear()
  }
  child.on('error', fail)
  child.on('exit', fail)
  child.stdin.on('error', () => {})
  createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line)
    pending.get(m.id)?.(m)
    pending.delete(m.id)
  })
  const write = (m) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = next++
      pending.set(id, resolve)
      write({ id, method, params })
    })
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mock-kiro-cli', version: '1' } })
  write({ method: 'notifications/initialized' })
  return {
    tools: async () => ((await request('tools/list', {})).result?.tools || []).map((t) => t.name),
    call: async (name, args) => {
      const r = await request('tools/call', { name, arguments: args })
      return r.error || r.result?.isError ? { ok: false, text: r.error?.message || r.result.content?.[0]?.text } : { ok: true }
    },
    close: () => child.stdin.end()
  }
}

const PERMISSION_OPTIONS = [
  { optionId: 'accept', name: 'Allow', kind: 'allow_once' },
  { optionId: 'always-accept', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'reject', name: 'Deny', kind: 'reject_once' }
]

// ---------------------------------------------------------------------------
// ACP server

function acp() {
  // One file per session, so that several mock processes (a chat tab, the two
  // sessions of a digital employee) do not overwrite each other's sessions.
  const sessions = {}
  const sessionFile = (id) => join(SESSIONS_DIR, `${id}.json`)
  // Another process may have changed the session since this one last read it.
  // A session with a turn running here is newer in memory than on disk.
  const reload = (id) => {
    if (running.has(id)) return sessions[id]
    const s = /^[\w-]+$/.test(id || '') ? readJson(sessionFile(id), undefined) : undefined
    if (s) sessions[id] = s
    else delete sessions[id]
    return s
  }
  const session = (id) => sessions[id] || reload(id)
  const save = (id) => {
    if (!sessions[id]) return
    const tmp = `${sessionFile(id)}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(sessions[id]))
    renameSync(tmp, sessionFile(id))
  }
  // mcpServers each session was opened with in this process.
  const mcpServers = new Map()
  // The folders each session was opened with in this process, its cwd first.
  const live = new Map()
  /** The folder a session's tools work in: the cwd it was last opened with. */
  const workDir = (id) => live.get(id)?.[0] || session(id).cwd
  // What the client declared in initialize; like kiro-cli, some requests are
  // only sent to clients that say they handle them.
  let clientKiro = {}
  // Steered messages not yet handed to the agent, per session.
  const steers = new Map()
  let nextId = 1
  const waiting = new Map()
  const running = new Map()
  // Copies this process has been asked for.
  let forks = 0
  const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
  const notify = (method, params) => send({ method, params })
  const update = (sessionId, u) => notify('session/update', { sessionId, update: u })
  const ask = (method, params) =>
    new Promise((resolve) => {
      const id = 10_000 + nextId++
      waiting.set(id, resolve)
      send({ id, method, params })
    })
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

  // Same modes and options kiro-cli 3.11.1 reports on session/new.
  const MODES = [
    { id: 'vibe', name: 'Default', description: 'General coding assistance' },
    { id: 'spec', name: 'Spec', description: 'Structured feature development' },
    { id: 'quick-spec', name: 'Quick Spec', description: 'Fast spec workflow: clarify, then auto-generate requirements, design, and tasks' },
    { id: 'bug-fix', name: 'Bug Fix', description: 'Structured bug-fix workflow: investigate, diagnose, and resolve bugs' },
    { id: 'plan', name: 'Plan', description: 'Plan-only mode that helps break ideas down into an implementation plan without making any changes' },
    { id: 'autonomous', name: 'Autonomous', description: 'Autonomous agent execution' },
    { id: 'reviewer', name: 'reviewer', description: 'Custom agent from .kiro/agents' },
    { id: '.crew/skill-view-1a2b', name: '.crew/skill-view-1a2b', description: '' }
  ]
  const modes = (current = 'vibe') => ({ currentModeId: current, availableModes: MODES })
  const onOff = [
    { value: 'on', name: 'On' },
    { value: 'off', name: 'Off' }
  ]
  const config = (s) => [
    { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: s.mode, options: MODES.map((m) => ({ value: m.id, name: m.name, description: m.description })) },
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: s.model, options: MODELS.map((m) => ({ value: m.id, name: m.name, description: m.description })) },
    {
      id: 'effortLevel',
      name: 'Effort',
      category: 'thought_level',
      type: 'select',
      currentValue: s.effort,
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
        { value: 'xhigh', name: 'xHigh' },
        { value: 'max', name: 'Max' }
      ]
    },
    { id: 'memoryReflection', name: 'Memory reflection', type: 'select', currentValue: s.opts.memoryReflection, description: 'Allow this session to reflect on new memory', options: onOff },
    {
      id: 'autopilot',
      name: 'Autopilot',
      type: 'select',
      currentValue: s.opts.autopilot,
      options: [
        { value: 'on', name: 'Autopilot', description: 'Agent executes tools without confirmation' },
        { value: 'off', name: 'Supervised', description: 'Agent asks for approval before file changes' }
      ]
    },
    { id: 'sessionToolsMessaging', name: 'Session messaging', type: 'select', currentValue: s.opts.sessionToolsMessaging, description: 'Let other sessions message this session, and let it message them', options: onOff },
    {
      id: 'contentCollection',
      name: 'Content Collection',
      type: 'select',
      currentValue: s.opts.contentCollection,
      options: [
        { value: 'enabled', name: 'Enabled', description: 'Allow content to be used for service improvement' },
        { value: 'disabled', name: 'Disabled', description: 'Opt out of content collection' }
      ]
    }
  ]
  const announce = (id) => {
    update(id, {
      sessionUpdate: 'available_commands_update',
      availableCommands: [
        { name: 'spec', description: 'List specs or run spec tasks', input: { hint: 'new|run|view <feature>' } },
        { name: 'goal', description: 'Work toward a goal until it is verified', input: { hint: '<goal>' } },
        { name: 'knowledge', description: 'Manage the knowledge base', input: { hint: 'show|add|search' } },
        { name: 'review', description: 'Review the changes on this branch' },
        { name: 'pr-review', description: 'Skill: review pull requests' }
      ]
    })
    // Digital employee sessions report the unauthorized server only when asked.
    const signedOut = !mcpServers.get(id)?.some((x) => x.name === 'digital-employee') || process.env.MOCK_MCP_SIGNIN
    notify('_kiro/mcp/status', {
      sessionId: id,
      servers: [
        { name: 'github', status: 'connected', tools: ['search', 'create_issue', 'get_pr'] },
        ...(signedOut ? [{ name: 'linear', status: 'failed', failedAuthorization: true, error: 'Authorization required' }] : [])
      ]
    })
    notify('_kiro/tools/didChange', {
      sessionId: id,
      tools: [
        { id: 'read_file', origin: 'native', permission: 'Allowed' },
        { id: 'write_file', origin: 'native', permission: 'Ask' },
        { id: 'shell', origin: 'native', permission: 'Ask' },
        { id: '@github/search', origin: 'github', permission: 'Ask' }
      ]
    })
    update(id, { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'context_usage', usagePercentage: sessions[id].ctx } } })
  }

  const text = async (id, s, chunk = 'agent_message_chunk', messageId) => {
    for (const part of s.match(/[\s\S]{1,14}/g) || []) {
      update(id, { sessionUpdate: chunk, content: { type: 'text', text: part }, ...(messageId ? { messageId } : {}) })
      await sleep(12)
    }
  }

  async function turn(id, prompt, signal) {
    const s = session(id)
    const cwd = workDir(id)
    const userText = prompt.filter((b) => b.type === 'text').map((b) => b.text).join('\n')
    const userMsgId = `m${Date.now()}`
    update(id, { sessionUpdate: 'cursor_update', cursorId: `cur-${userMsgId}`, anchor: { type: 'user_message', messageId: userMsgId, position: 'before' } })
    s.history.push({ role: 'user', text: userText, messageId: userMsgId })
    if (!s.title) {
      s.title = userText.slice(0, 48) || 'New chat'
      update(id, { sessionUpdate: 'session_info_update', title: s.title, updatedAt: new Date().toISOString() })
    }
    const heard = []
    const check = () => {
      if (signal.cancelled) throw new Error('cancelled')
      // Steered messages reach the agent between steps.
      for (const m of steers.get(id) || []) {
        update(id, { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'steering_injected', messageId: m.messageId, content: m.content } } })
        heard.push(m)
      }
      steers.delete(id)
    }
    await text(id, 'The user wants help. I will read the project files, then propose a small edit.', 'agent_thought_chunk')
    check()
    update(id, {
      sessionUpdate: 'plan',
      entries: [
        { content: 'Read the project README', priority: 'high', status: 'in_progress' },
        { content: 'Update the greeting in src/hello.ts', priority: 'medium', status: 'pending' },
        { content: 'Run the tests', priority: 'low', status: 'pending' }
      ]
    })
    const readId = `tc-${Date.now()}-r`
    update(id, { sessionUpdate: 'tool_call', toolCallId: readId, title: 'Reading README.md', kind: 'read', status: 'in_progress', locations: [{ path: `${cwd}/README.md` }] })
    await sleep(300)
    update(id, {
      sessionUpdate: 'tool_call_update',
      toolCallId: readId,
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: '# Demo project\n\nA tiny project used by the mock agent.' } }]
    })
    check()
    update(id, {
      sessionUpdate: 'plan',
      entries: [
        { content: 'Read the project README', priority: 'high', status: 'completed' },
        { content: 'Update the greeting in src/hello.ts', priority: 'medium', status: 'in_progress' },
        { content: 'Run the tests', priority: 'low', status: 'pending' }
      ]
    })
    const editId = `tc-${Date.now()}-e`
    const diff = {
      type: 'diff',
      path: `${cwd}/src/hello.ts`,
      oldText: "export function hello(name: string) {\n  return 'Hello ' + name\n}\n",
      newText: "export function hello(name: string): string {\n  return `Hello, ${name}!`\n}\n"
    }
    update(id, { sessionUpdate: 'tool_call', toolCallId: editId, title: 'Edit src/hello.ts', kind: 'edit', status: 'pending', content: [diff], locations: [{ path: diff.path, line: 1 }] })
    const res = await ask('session/request_permission', {
      sessionId: id,
      toolCall: { toolCallId: editId, title: 'Edit src/hello.ts', status: 'pending' },
      options: [
        { optionId: 'accept', name: 'Allow', kind: 'allow_once' },
        { optionId: 'always-accept', name: 'Always allow', kind: 'allow_always' },
        { optionId: 'reject', name: 'Deny', kind: 'reject_once' }
      ],
      _meta: { kiro: { consent: { capability: 'fs_write', resource: diff.path, triggeringResource: diff.path, workspaceRoot: cwd, persistableConsent: true } } }
    })
    check()
    const allowed = res?.outcome?.outcome === 'selected' && String(res.outcome.optionId).includes('accept')
    update(id, {
      sessionUpdate: 'tool_call_update',
      toolCallId: editId,
      status: allowed ? 'completed' : 'failed',
      ...(allowed ? {} : { _meta: { kiro: { failureReason: res?.outcome?.outcome === 'cancelled' ? 'cancelled' : 'denied' } } })
    })
    if (allowed) {
      const shId = `tc-${Date.now()}-x`
      update(id, { sessionUpdate: 'tool_call', toolCallId: shId, title: 'npm test', kind: 'execute', status: 'in_progress', rawInput: { command: 'npm test' } })
      await sleep(500)
      check()
      update(id, {
        sessionUpdate: 'tool_call_update',
        toolCallId: shId,
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: '> demo@1.0.0 test\n> node --test\n\n✔ hello greets (0.8ms)\nℹ tests 1\nℹ pass 1' } }]
      })
    }
    update(id, {
      sessionUpdate: 'plan',
      entries: [
        { content: 'Read the project README', priority: 'high', status: 'completed' },
        { content: 'Update the greeting in src/hello.ts', priority: 'medium', status: allowed ? 'completed' : 'pending' },
        { content: 'Run the tests', priority: 'low', status: allowed ? 'completed' : 'pending' }
      ]
    })
    const answerId = `a${Date.now()}`
    const answer = allowed
      ? `Done. I updated **\`hello()\`** to use a template literal and added a return type.\n\n\`\`\`ts\nexport function hello(name: string): string {\n  return \`Hello, \${name}!\`\n}\n\`\`\`\n\n| Step | Result |\n| --- | --- |\n| Edit | applied |\n| Tests | 1 passed |\n\nYou said: _${userText.replace(/[_*`]/g, '')}_`
      : 'Understood, I left `src/hello.ts` unchanged. Tell me if you want a different approach.'
    check()
    const extra = heard.map((m) => `\n\nYou added: _${m.content.replace(/[_*`]/g, '')}_\n\n[STEERING ${m.messageId}: Answered the added message.]`).join('')
    await text(id, answer + extra, 'agent_message_chunk', answerId)
    s.history.push({ role: 'agent', text: answer + extra, messageId: answerId })
    s.ctx = Math.min(97, s.ctx + 7.5)
    update(id, { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'context_usage', usagePercentage: s.ctx } } })
    update(id, {
      sessionUpdate: 'session_info_update',
      _meta: { kiro: { kind: 'turn_completion', status: 'completed', elapsedMs: 2300, promptTurnSummaries: [{ credits: 0.42, model: s.model }] } }
    })
    update(id, { sessionUpdate: 'prompt_suggestions_update', suggestions: [{ prompt: [{ type: 'text', text: 'Add a test for an empty name' }] }] })
    s.updatedAt = new Date().toISOString()
    save(id)
  }

  // ---- Digital employee ------------------------------------------------------
  // The front session is told apart from the worker by the role in the env of
  // its MCP server. Test goals steer the worker: SLOW runs three 700ms steps,
  // WRITE_REPORT writes inbox/report.md, ASK_USER asks until it gets an answer,
  // NO_FINISH leaves a one-time task unfinished, ARCHIVE moves inbox files away,
  // SIGNIN asks to open a sign-in page if the client declared it can, CUT_OFF
  // hits the request limit until told so, ALWAYS_CUT_OFF the token limit every
  // time, ANNOTATE edits the inbox files it was woken for, DEAF_WORK finishes
  // its turn despite a cancel. A continuous worker finishes once the file named
  // by an end condition "<path> exists" is there.

  /** The stop reason of a worker turn that hits one of kiro-cli's limits. */
  const limitHit = (said) =>
    said.includes('ALWAYS_CUT_OFF') ? 'max_tokens' : said.includes('CUT_OFF') && !said.startsWith('Your last turn hit') ? 'max_turn_requests' : undefined

  async function employeeTurn(id, prompt, server, signal) {
    const s = session(id)
    const role = server.env?.find((e) => e.name === 'SUPER_CLAUDE_EMPLOYEE_ROLE')?.value
    const said = prompt.filter((b) => b.type === 'text').map((b) => b.text).join('\n')
    s.history.push({ role: 'user', text: said, messageId: `m${Date.now()}` })
    const heard = []
    // Cancel and steered messages take effect between steps.
    const check = () => {
      if (signal.cancelled && !(role === 'worker' && said.includes('DEAF_WORK'))) throw new Error('cancelled')
      for (const m of steers.get(id) || []) {
        update(id, { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'steering_injected', messageId: m.messageId, content: m.content } } })
        heard.push(m.content)
      }
      steers.delete(id)
    }
    const client = await mcpClient(server)
    try {
      const reply = role === 'worker' ? await employeeWorker(id, said, client, check, heard) : await employeeFront(id, said, client, check)
      const answerId = `a${Date.now()}`
      await text(id, reply, 'agent_message_chunk', answerId)
      s.history.push({ role: 'agent', text: reply, messageId: answerId })
    } finally {
      client.close()
      update(id, {
        sessionUpdate: 'session_info_update',
        _meta: { kiro: { kind: 'turn_completion', status: signal.cancelled ? 'cancelled' : 'completed', elapsedMs: 100, promptTurnSummaries: [{ unit: 'credit', unitPlural: 'credits', usage: 0.42, credits: 0.42 }] } }
      })
      s.updatedAt = new Date().toISOString()
      save(id)
    }
    return (role === 'worker' && limitHit(said)) || 'end_turn'
  }

  async function employeeFront(id, said, client, check) {
    const s = session(id)
    const task = /\[Task\]\n([\s\S]*?)\n\n\[Workspace\]/.exec(said)?.[1]
    if (task) s.task = task
    const at = said.lastIndexOf('[User message]\n')
    const msg = (at >= 0 ? said.slice(at + '[User message]\n'.length) : task || '').trim()
    const hasCard = /^Task card: (?!none)/m.test(said)
    const title = (s.task || msg).split('\n')[0].slice(0, 60)
    // Like kiro-cli under a read-only preset, ask before calling an MCP tool.
    const tool = async (name, args, done) => {
      const toolCallId = `tc-${Date.now()}-m`
      update(id, { sessionUpdate: 'tool_call', toolCallId, title: `@digital-employee/${name}`, kind: 'other', status: 'pending' })
      const res = await ask('session/request_permission', {
        sessionId: id,
        toolCall: { toolCallId, title: `@digital-employee/${name}`, status: 'pending' },
        options: PERMISSION_OPTIONS,
        _meta: { kiro: { consent: { capability: 'mcp', resource: `digital-employee/${name}`, persistableConsent: true }, mcpTool: { identity: { serverName: 'digital-employee', toolName: name } } } }
      })
      const allowed = res?.outcome?.outcome === 'selected' && res.outcome.optionId === 'accept'
      const r = allowed ? await client.call(name, args) : { ok: false, text: 'not allowed' }
      update(id, { sessionUpdate: 'tool_call_update', toolCallId, status: r.ok ? 'completed' : 'failed' })
      return r.ok ? done : `That did not work: ${r.text}`
    }
    const card = (mode, trigger) =>
      tool('submit_task_card', { title, goal: s.task || msg, mode, ...(trigger ? { trigger } : {}) }, 'I prepared a task card. Review it and press Start.')
    // LONG_REPLY asks to run one command after another until it is cancelled;
    // DEAF_REPLY goes on even then. Nothing is run.
    const long = /LONG_REPLY|DEAF_REPLY/.exec(msg)?.[0]
    if (long) {
      await text(id, 'Working on it. ')
      for (let n = 1; n <= 300; n++) {
        await ask('session/request_permission', {
          sessionId: id,
          toolCall: { toolCallId: `tc-${Date.now()}-l`, title: `echo ${n}`, status: 'pending' },
          options: PERMISSION_OPTIONS,
          _meta: { kiro: { consent: { capability: 'shell', resource: `echo ${n}`, persistableConsent: true } } }
        })
        await sleep(100)
        if (long === 'LONG_REPLY') check()
      }
      return 'Ran them all.'
    }
    // RUN_SHELL and DELETE_HOME ask to run a command, the second one flagged by
    // kiro-cli's safety check, and report the answer. Nothing is run.
    const shell = /RUN_SHELL|DELETE_HOME/.exec(msg)?.[0]
    if (shell) {
      const home = shell === 'DELETE_HOME'
      const command = home ? 'rm -rf ~' : 'cat notes.txt; tail -5 notes.txt'
      const toolCallId = `tc-${Date.now()}-x`
      update(id, { sessionUpdate: 'tool_call', toolCallId, title: command, kind: 'execute', status: 'pending', rawInput: { command } })
      const res = await ask('session/request_permission', {
        sessionId: id,
        toolCall: { toolCallId, title: command, status: 'pending' },
        options: PERMISSION_OPTIONS,
        _meta: {
          kiro: {
            consent: {
              capability: 'shell',
              resource: command,
              persistableConsent: !home,
              ...(home ? { persistableConsentReason: 'This command deletes `~` and everything in it. That is your home folder.' } : {})
            }
          }
        }
      })
      const chosen = res?.outcome?.outcome === 'selected' ? res.outcome.optionId : 'none'
      update(id, { sessionUpdate: 'tool_call_update', toolCallId, status: chosen === 'accept' ? 'completed' : 'failed' })
      const why = res?._meta?.kiro?.rejectionReason
      return `Shell: ${chosen}.${why ? ` Reason: ${why}` : ''}`
    }
    // READ_FILE <path> asks to read it, and reports the answer. Nothing is read.
    const read = /^READ_FILE (.+)$/.exec(msg)?.[1]
    if (read) {
      const res = await ask('session/request_permission', {
        sessionId: id,
        toolCall: { toolCallId: `tc-${Date.now()}-f`, title: `Read ${read}`, status: 'pending' },
        options: PERMISSION_OPTIONS,
        _meta: { kiro: { consent: { capability: 'fs_read', resource: read, persistableConsent: true } } }
      })
      return `Read: ${res?.outcome?.outcome === 'selected' ? res.outcome.optionId : 'none'}.`
    }
    if (/continuous|持续/i.test(msg)) {
      const everySeconds = Number(/every (\d+)/i.exec(msg)?.[1] || 60)
      return card(
        'continuous',
        /script/i.test(msg) ? { type: 'script', everySeconds, script: 'cat flag.txt 2>/dev/null; rm -f flag.txt' } : { type: 'files', everySeconds, paths: ['inbox'] }
      )
    }
    if (/one-?time|\bonce\b|一次性/i.test(msg)) return card('once')
    if (/\bpause\b/i.test(msg) && hasCard) return tool('control_task', { action: 'pause' }, 'Paused.')
    if (/\bresume\b/i.test(msg) && hasCard) return tool('control_task', { action: 'resume' }, 'Resumed.')
    if (/\bstop\b/i.test(msg) && hasCard) return tool('control_task', { action: 'stop' }, 'I stopped the task.')
    if (/^(also|tell the worker)/i.test(msg)) return tool('relay_instruction', { text: msg }, 'I passed that on to the worker.')
    if (!hasCard) return 'Is this a one-time task or a continuous one? If continuous, how often should I check, and what counts as a change?'
    return `Here is where things stand. ${/^State: .*$/m.exec(said)?.[0] || 'State: unknown'}`
  }

  async function employeeWorker(id, said, client, check, heard) {
    const cwd = workDir(id)
    const reason = /^You were woken because: (.*)$/m.exec(said)?.[1] || (/^You were paused/m.test(said) ? 'resumed' : 'continued')
    const mode = /^Mode: (\w+)$/m.exec(said)?.[1]
    const block = /\[New instructions from the user\]\n([\s\S]*?)(\n\n|$)/.exec(said)?.[1] || ''
    const instructions = block
      .split('\n')
      .filter((l) => l.startsWith('- '))
      .map((l) => l.slice(2))
    check()
    update(id, { sessionUpdate: 'plan', entries: [{ content: 'Handle the wake', priority: 'medium', status: 'in_progress' }] })
    await client.call('report_progress', { summary: `Started: ${reason}` })
    // A server whose sign-in expired mid-session.
    if (said.includes('SIGNIN') && clientKiro.openExternalUrl) {
      await ask('_kiro/openExternalUrl', { url: 'https://auth.example.com/authorize', serverName: 'notion' })
    }

    const write = said.includes('WRITE_REPORT')
    const path = join(cwd, write ? join('inbox', 'report.md') : 'notes.txt')
    const toolCallId = `tc-${Date.now()}-w`
    const title = write ? 'Write inbox/report.md' : 'Update notes.txt'
    update(id, { sessionUpdate: 'tool_call', toolCallId, title, kind: 'edit', status: 'pending', locations: [{ path }] })
    const res = await ask('session/request_permission', {
      sessionId: id,
      toolCall: { toolCallId, title, status: 'pending' },
      options: PERMISSION_OPTIONS,
      _meta: { kiro: { consent: { capability: 'fs_write', resource: path, workspaceRoot: cwd, persistableConsent: true } } }
    })
    check()
    const chosen = res?.outcome?.outcome === 'selected' ? res.outcome.optionId : 'none'
    const allowed = chosen.includes('accept')
    if (allowed && write) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, `# Report\n\nWoken: ${reason}\n`)
    }
    update(id, { sessionUpdate: 'tool_call_update', toolCallId, status: allowed ? 'completed' : 'failed' })

    if (said.includes('ARCHIVE')) {
      // Like `mv` in a shell: the tool call reports no paths.
      const moveId = `tc-${Date.now()}-m`
      update(id, { sessionUpdate: 'tool_call', toolCallId: moveId, title: 'mv inbox/* done/', kind: 'execute', status: 'in_progress' })
      mkdirSync(join(cwd, 'done'), { recursive: true })
      for (const f of readdirSync(join(cwd, 'inbox'))) renameSync(join(cwd, 'inbox', f), join(cwd, 'done', f))
      update(id, { sessionUpdate: 'tool_call_update', toolCallId: moveId, status: 'completed' })
    }

    if (said.includes('ANNOTATE')) {
      // Edits in place each file it was woken for.
      for (const [, f] of reason.matchAll(/(?:added|modified) (inbox\/[\w.-]+)/g)) {
        const editId = `tc-${Date.now()}-n`
        update(id, { sessionUpdate: 'tool_call', toolCallId: editId, title: `Edit ${f}`, kind: 'edit', status: 'in_progress', locations: [{ path: join(cwd, f) }] })
        appendFileSync(join(cwd, f), 'seen\n')
        update(id, { sessionUpdate: 'tool_call_update', toolCallId: editId, status: 'completed' })
      }
    }

    if (said.includes('SLOW')) {
      for (let n = 1; n <= 3; n++) {
        const stepId = `tc-${Date.now()}-s${n}`
        update(id, { sessionUpdate: 'tool_call', toolCallId: stepId, title: `Slow step ${n}`, kind: 'execute', status: 'in_progress' })
        await sleep(700)
        update(id, { sessionUpdate: 'tool_call_update', toolCallId: stepId, status: 'completed' })
        // Time for the next model call: a cancel or steered message lands here.
        await sleep(200)
        check()
      }
    }
    check()
    const told = [...instructions, ...heard]
    if (said.includes('ASK_USER') && !told.some((t) => /answer/i.test(t))) {
      await client.call('ask_user', { question: 'Which color should the report use?' })
      return 'I need one decision before I can finish.'
    }
    if (mode === 'once' && !said.includes('NO_FINISH') && !limitHit(said) && (await client.tools()).includes('finish_task')) await client.call('finish_task', { summary: `Handled: ${reason}` })
    const endFile = /^End the watch when: (\S+) exists$/m.exec(said)?.[1]
    if (endFile && existsSync(join(cwd, endFile)) && (await client.tools()).includes('finish_task')) await client.call('finish_task', { summary: `Ended: ${endFile} exists` })
    update(id, { sessionUpdate: 'plan', entries: [{ content: 'Handle the wake', priority: 'medium', status: 'completed' }] })
    return `Woken: ${reason}.\nInstructions: ${told.join('; ') || 'none'}.\nApproval: ${chosen}.`
  }

  /** cwd and additionalDirectories of session/new, load and fork. */
  const foldersOf = (p) => {
    const extra = p.additionalDirectories || []
    const rel = extra.findIndex((d) => !isAbsolute(d))
    // The error of kiro-cli 3.14. A folder that does not exist is taken as it is.
    if (rel >= 0) throw { code: -32602, message: `additionalDirectories[${rel}] must be an absolute path: ${extra[rel]}` }
    return [p.cwd, ...extra]
  }

  // Like kiro-cli, a session takes on the folders it runs in once a message is
  // written to it, and session/list finds it under any of them.
  const attach = (id) => {
    const s = session(id)
    if (!s) return
    const known = [s.cwd, ...(s.additionalDirectories || [])]
    const added = (live.get(id) || []).filter((d) => !known.includes(d))
    if (!added.length) return
    s.additionalDirectories = [...(s.additionalDirectories || []), ...added]
    save(id)
  }

  const newSession = ([cwd, ...extra], from) => {
    const id = `sess-${Math.random().toString(36).slice(2, 10)}`
    sessions[id] = { cwd, ...(extra.length ? { additionalDirectories: extra } : {}), title: from ? `${from.title || 'chat'} (fork)` : null, history: from ? [...from.history] : [], model: 'auto', effort: 'medium', mode: 'vibe', ctx: 3, opts: { memoryReflection: 'off', autopilot: 'off', sessionToolsMessaging: 'off', contentCollection: 'enabled' }, updatedAt: new Date().toISOString() }
    live.set(id, [cwd, ...extra])
    save(id)
    return id
  }

  const handlers = {
    initialize: (p) => {
      clientKiro = p.clientCapabilities?._meta?.kiro || {}
      return {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true, embeddedContext: true },
          sessionCapabilities: { list: {}, ...(process.env.MOCK_NO_FORK ? {} : { fork: {} }), delete: {}, title: {} },
          _meta: {
            kiro: {
              sessionSandbox: true,
              extensionMethods: ['_kiro/session/compact', '_kiro/session/context', '_kiro/account/getUsage', '_kiro/hooks/list', '_kiro/mcp/resetServer']
            }
          }
        },
        authMethods: process.env.MOCK_SIGNED_OUT ? [{ id: 'kiro-login', name: 'Log in to Kiro', type: 'terminal', args: ['login'] }] : [],
        agentInfo: { name: 'kiro-cli', version: '3.11.0-mock' }
      }
    },
    'session/new': (p) => {
      if (process.env.MOCK_SIGNED_OUT) throw { code: -32000, message: 'Authentication required' }
      const id = newSession(foldersOf(p))
      mcpServers.set(id, p.mcpServers || [])
      setTimeout(() => announce(id), 30)
      return { sessionId: id, modes: modes(), configOptions: config(sessions[id]) }
    },
    'session/list': (p) => ({
      sessions: readdirSync(SESSIONS_DIR)
        .filter((f) => f.endsWith('.json'))
        .map((f) => [f.slice(0, -5), reload(f.slice(0, -5))])
        .filter(([, s]) => s && (!p?.cwd || s.cwd === p.cwd || s.additionalDirectories?.includes(p.cwd)))
        .map(([sessionId, s]) => ({ sessionId, cwd: s.cwd, ...(s.additionalDirectories ? { additionalDirectories: s.additionalDirectories } : {}), title: s.title, updatedAt: s.updatedAt }))
    }),
    'session/load': async (p) => {
      const folders = foldersOf(p)
      const s = reload(p.sessionId)
      if (!s) throw { code: -32602, message: 'Unknown session' }
      mcpServers.set(p.sessionId, p.mcpServers || [])
      live.set(p.sessionId, folders)
      for (const h of s.history) {
        if (h.role === 'user') {
          update(p.sessionId, { sessionUpdate: 'cursor_update', cursorId: `cur-${h.messageId}`, anchor: { type: 'user_message', messageId: h.messageId, position: 'before' } })
          update(p.sessionId, { sessionUpdate: 'user_message_chunk', messageId: h.messageId, content: { type: 'text', text: h.text }, _meta: { kiro: { replay: true } } })
        } else update(p.sessionId, { sessionUpdate: 'agent_message_chunk', messageId: h.messageId, content: { type: 'text', text: h.text }, _meta: { kiro: { replay: true } } })
      }
      if (s.title) update(p.sessionId, { sessionUpdate: 'session_info_update', title: s.title })
      setTimeout(() => announce(p.sessionId), 30)
      return { modes: modes(s.mode), configOptions: config(s) }
    },
    'session/fork': async (p) => {
      const from = reload(p.sessionId)
      // The errors of kiro-cli 3.14.
      const refuse = (details) => {
        throw { code: -32603, message: 'Internal error', data: { details } }
      }
      // MOCK_SECOND_FORK: the second copy a process makes fails, answers late
      // ('slow') or never ('hang').
      if (++forks === 2) {
        if (process.env.MOCK_SECOND_FORK === 'fail') refuse('No space left on device')
        if (process.env.MOCK_SECOND_FORK === 'slow') await sleep(2000)
        if (process.env.MOCK_SECOND_FORK === 'hang') await new Promise(() => {})
      }
      if (!from) refuse(`Parent session "${p.sessionId}" not found`)
      if (!from.history.length) refuse('No effective messages to fork from')
      const id = newSession(foldersOf(p), from)
      const { title, modeId } = p._meta?.kiro || {}
      if (title) sessions[id].title = title
      sessions[id].mode = modeId || from.mode
      if (p.cursorId) {
        const mid = p.cursorId.replace(/^cur-/, '')
        const idx = from.history.findIndex((h) => h.messageId === mid)
        if (idx >= 0) sessions[id].history = from.history.slice(0, idx)
      }
      save(id)
      return { sessionId: id, modes: modes(sessions[id].mode), configOptions: config(sessions[id]) }
    },
    'session/delete': (p) => {
      if (reload(p.sessionId)) rmSync(sessionFile(p.sessionId), { force: true })
      delete sessions[p.sessionId]
      return {}
    },
    'session/set_title': (p) => {
      session(p.sessionId).title = p.title
      save(p.sessionId)
      return {}
    },
    'session/set_mode': (p) => {
      session(p.sessionId).mode = p.modeId
      update(p.sessionId, { sessionUpdate: 'current_mode_update', currentModeId: p.modeId })
      return {}
    },
    'session/set_config_option': (p) => {
      const s = session(p.sessionId)
      if (p.configId === 'model') s.model = p.value
      if (p.configId === 'effortLevel') s.effort = p.value
      if (p.configId === 'mode') {
        s.mode = p.value
        update(p.sessionId, { sessionUpdate: 'current_mode_update', currentModeId: p.value })
      }
      if (p.configId in (s.opts ||= {})) s.opts[p.configId] = p.value
      save(p.sessionId)
      return { configOptions: config(s) }
    },
    'session/prompt': async (p) => {
      attach(p.sessionId)
      const signal = { cancelled: false }
      running.set(p.sessionId, signal)
      // Tests read the prompts the app sent from here.
      if (process.env.MOCK_PROMPT_LOG) appendFileSync(process.env.MOCK_PROMPT_LOG, JSON.stringify(p.prompt) + '\n')
      try {
        const employee = mcpServers.get(p.sessionId)?.find((x) => x.name === 'digital-employee')
        if (employee) {
          const stopReason = await employeeTurn(p.sessionId, p.prompt || [], employee, signal)
          return { stopReason }
        }
        const first = p.prompt?.[0]?.text || ''
        if (first.startsWith('/')) {
          await text(p.sessionId, `Ran \`${first}\` (mock). In a real kiro-cli this command is handled by the agent.`)
          return { stopReason: 'end_turn' }
        }
        await turn(p.sessionId, p.prompt || [], signal)
        return { stopReason: 'end_turn' }
      } catch (e) {
        if (signal.cancelled) return { stopReason: 'cancelled' }
        throw { code: -32603, message: String(e?.message || e) }
      } finally {
        const left = (steers.get(p.sessionId) || []).map((x) => x.messageId)
        steers.delete(p.sessionId)
        if (left.length) update(p.sessionId, { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'steering_cleared', messageIds: left } } })
        running.delete(p.sessionId)
      }
    },
    // Like kiro-cli 3.12: a plain-text message for the running turn, handed to
    // the agent at its next step. Not listed in extensionMethods there either.
    '_session/steer': (p) => {
      if (typeof p.message !== 'string' || !p.message.trim()) throw { code: -32603, message: 'Internal error', data: { details: '_session/steer: missing or empty message' } }
      const messageId = `steer-${Date.now()}`
      const list = steers.get(p.sessionId) || []
      list.push({ messageId, content: p.message })
      steers.set(p.sessionId, list)
      update(p.sessionId, { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'steering_queued', messageId, content: p.message } } })
      return { queued: true, messageId }
    },
    '_session/steer/clear': (p) => {
      const ids = (steers.get(p.sessionId) || []).map((x) => x.messageId)
      steers.delete(p.sessionId)
      if (ids.length) update(p.sessionId, { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'steering_cleared', messageIds: ids } } })
      return { cleared: true, messageIds: ids }
    },
    '_kiro/session/compact': (p) => {
      const cid = `c${Date.now()}`
      update(p.sessionId, { sessionUpdate: 'compaction_update', compactionId: cid, status: 'in_progress' })
      setTimeout(() => {
        update(p.sessionId, { sessionUpdate: 'compaction_update', compactionId: cid, status: 'completed', summary: [{ type: 'text', text: 'Summary of the conversation so far.' }] })
        session(p.sessionId).ctx = 5
        update(p.sessionId, { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'context_usage', usagePercentage: 5 } } })
      }, 800)
      return {}
    },
    '_kiro/session/context': (p) => ({
      usagePercentage: sessions[p.sessionId]?.ctx,
      rules: ['AGENTS.md', '.kiro/steering/**/*.md'],
      files: [
        { path: 'AGENTS.md', tokens: 420 },
        { path: '.kiro/steering/tech.md', tokens: 880 }
      ]
    }),
    '_kiro/account/getUsage': () => ({
      success: true,
      message: 'Plan: KIRO PRO | 1 usage breakdowns',
      data: {
        planName: 'KIRO PRO',
        billingCycleReset: '2027-01-01',
        overagesEnabled: false,
        isEnterprise: false,
        usageBreakdowns: [
          { resourceType: 'CREDIT', displayName: 'Credits', used: 132.5, limit: 1000, percentage: 13, currentOverages: 0, overageRate: 0.04, overageCharges: 0, currency: 'USD', hasLimit: true }
        ],
        bonusCredits: [],
        addOnCredits: [],
        overageCapable: true
      }
    }),
    '_kiro/hooks/list': () => ({ hooks: [{ name: 'Lint on save', trigger: 'PostFileSave', source: 'workspace' }] }),
    '_kiro/mcp/resetServer': (p) => {
      if (p.startOAuth) setTimeout(() => ask('_kiro/openExternalUrl', { url: 'https://auth.example.com/authorize?client=kiro', reason: `Sign in to ${p.serverName}` }), 100)
      return {}
    }
  }

  const rl = createInterface({ input: process.stdin })
  rl.on('line', async (line) => {
    if (!line.trim()) return
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg.id != null && !msg.method) {
      waiting.get(msg.id)?.(msg.result ?? { outcome: { outcome: 'cancelled' } })
      waiting.delete(msg.id)
      return
    }
    if (msg.method === 'session/cancel') {
      const r = running.get(msg.params?.sessionId)
      if (r) r.cancelled = true
      for (const [, resolve] of waiting) resolve({ outcome: { outcome: 'cancelled' } })
      waiting.clear()
      return
    }
    const h = handlers[msg.method]
    if (msg.id == null) return
    if (!h) return send({ id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } })
    try {
      send({ id: msg.id, result: (await h(msg.params || {})) ?? null })
    } catch (e) {
      send({ id: msg.id, error: e?.code ? e : { code: -32603, message: String(e) } })
    }
  })
  rl.on('close', () => process.exit(0))
}

if (args[0] === 'acp') acp()
else plain()
