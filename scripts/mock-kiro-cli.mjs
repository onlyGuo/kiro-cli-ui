#!/usr/bin/env node
// A stand-in for kiro-cli used to develop and test Super Claude without an
// account. It speaks the CLI V3 ACP dialect over stdio (`acp`) and fakes the
// plain subcommands the GUI calls. Run the app against it with:
//   npm run dev:mock
// Set MOCK_SIGNED_OUT=1 to exercise the sign-in flow.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
const STORE = join(tmpdir(), 'super-claude-mock')
mkdirSync(STORE, { recursive: true })
const SETTINGS_FILE = join(STORE, 'settings.json')
const SESSIONS_FILE = join(STORE, 'sessions.json')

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
// ACP server

function acp() {
  const sessions = readJson(SESSIONS_FILE, {})
  const save = () => writeFileSync(SESSIONS_FILE, JSON.stringify(sessions))
  let nextId = 1
  const waiting = new Map()
  const running = new Map()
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
    notify('_kiro/mcp/status', {
      sessionId: id,
      servers: [
        { name: 'github', status: 'connected', tools: ['search', 'create_issue', 'get_pr'] },
        { name: 'linear', status: 'failed', failedAuthorization: true, error: 'Authorization required' }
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
    const s = sessions[id]
    const userText = prompt.filter((b) => b.type === 'text').map((b) => b.text).join('\n')
    const userMsgId = `m${Date.now()}`
    update(id, { sessionUpdate: 'cursor_update', cursorId: `cur-${userMsgId}`, anchor: { type: 'user_message', messageId: userMsgId, position: 'before' } })
    s.history.push({ role: 'user', text: userText, messageId: userMsgId })
    if (!s.title) {
      s.title = userText.slice(0, 48) || 'New chat'
      update(id, { sessionUpdate: 'session_info_update', title: s.title, updatedAt: new Date().toISOString() })
    }
    const check = () => {
      if (signal.cancelled) throw new Error('cancelled')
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
    update(id, { sessionUpdate: 'tool_call', toolCallId: readId, title: 'Reading README.md', kind: 'read', status: 'in_progress', locations: [{ path: `${s.cwd}/README.md` }] })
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
      path: `${s.cwd}/src/hello.ts`,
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
      _meta: { kiro: { consent: { capability: 'fs_write', resource: diff.path, triggeringResource: diff.path, workspaceRoot: s.cwd, persistableConsent: true } } }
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
    await text(id, answer, 'agent_message_chunk', answerId)
    s.history.push({ role: 'agent', text: answer, messageId: answerId })
    s.ctx = Math.min(97, s.ctx + 7.5)
    update(id, { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'context_usage', usagePercentage: s.ctx } } })
    update(id, {
      sessionUpdate: 'session_info_update',
      _meta: { kiro: { kind: 'turn_completion', status: 'completed', elapsedMs: 2300, promptTurnSummaries: [{ credits: 0.42, model: s.model }] } }
    })
    update(id, { sessionUpdate: 'prompt_suggestions_update', suggestions: [{ prompt: [{ type: 'text', text: 'Add a test for an empty name' }] }] })
    s.updatedAt = new Date().toISOString()
    save()
  }

  const newSession = (cwd, from) => {
    const id = `sess-${Math.random().toString(36).slice(2, 10)}`
    sessions[id] = { cwd, title: from ? `${from.title || 'chat'} (fork)` : null, history: from ? [...from.history] : [], model: 'auto', effort: 'medium', mode: 'vibe', ctx: 3, opts: { memoryReflection: 'off', autopilot: 'off', sessionToolsMessaging: 'off', contentCollection: 'enabled' }, updatedAt: new Date().toISOString() }
    save()
    return id
  }

  const handlers = {
    initialize: () => ({
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: true, embeddedContext: true },
        sessionCapabilities: { list: {}, fork: {}, delete: {}, title: {} },
        _meta: {
          kiro: {
            sessionSandbox: true,
            extensionMethods: ['_kiro/session/compact', '_kiro/session/context', '_kiro/account/getUsage', '_kiro/hooks/list', '_kiro/mcp/resetServer', '_session/steer']
          }
        }
      },
      authMethods: process.env.MOCK_SIGNED_OUT ? [{ id: 'kiro-login', name: 'Log in to Kiro', type: 'terminal', args: ['login'] }] : [],
      agentInfo: { name: 'kiro-cli', version: '3.11.0-mock' }
    }),
    'session/new': (p) => {
      if (process.env.MOCK_SIGNED_OUT) throw { code: -32000, message: 'Authentication required' }
      const id = newSession(p.cwd)
      setTimeout(() => announce(id), 30)
      return { sessionId: id, modes: modes(), configOptions: config(sessions[id]) }
    },
    'session/list': (p) => ({
      sessions: Object.entries(sessions)
        .filter(([, s]) => !p?.cwd || s.cwd === p.cwd)
        .map(([sessionId, s]) => ({ sessionId, cwd: s.cwd, title: s.title, updatedAt: s.updatedAt }))
    }),
    'session/load': async (p) => {
      const s = sessions[p.sessionId]
      if (!s) throw { code: -32602, message: 'Unknown session' }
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
    'session/fork': (p) => {
      const from = sessions[p.sessionId]
      if (!from) throw { code: -32602, message: 'Unknown session' }
      const id = newSession(p.cwd, from)
      if (p.cursorId) {
        const mid = p.cursorId.replace(/^cur-/, '')
        const idx = from.history.findIndex((h) => h.messageId === mid)
        if (idx >= 0) sessions[id].history = from.history.slice(0, idx)
        save()
      }
      return { sessionId: id, modes: modes(), configOptions: config(sessions[id]) }
    },
    'session/delete': (p) => {
      delete sessions[p.sessionId]
      save()
      return {}
    },
    'session/set_title': (p) => {
      sessions[p.sessionId].title = p.title
      save()
      return {}
    },
    'session/set_mode': (p) => {
      sessions[p.sessionId].mode = p.modeId
      update(p.sessionId, { sessionUpdate: 'current_mode_update', currentModeId: p.modeId })
      return {}
    },
    'session/set_config_option': (p) => {
      const s = sessions[p.sessionId]
      if (p.configId === 'model') s.model = p.value
      if (p.configId === 'effortLevel') s.effort = p.value
      if (p.configId === 'mode') {
        s.mode = p.value
        update(p.sessionId, { sessionUpdate: 'current_mode_update', currentModeId: p.value })
      }
      if (p.configId in (s.opts ||= {})) s.opts[p.configId] = p.value
      save()
      return { configOptions: config(s) }
    },
    'session/prompt': async (p) => {
      const signal = { cancelled: false }
      running.set(p.sessionId, signal)
      try {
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
        running.delete(p.sessionId)
      }
    },
    '_session/steer': (p) => {
      update(p.sessionId, { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'steering_queued' } } })
      return {}
    },
    '_kiro/session/compact': (p) => {
      const cid = `c${Date.now()}`
      update(p.sessionId, { sessionUpdate: 'compaction_update', compactionId: cid, status: 'in_progress' })
      setTimeout(() => {
        update(p.sessionId, { sessionUpdate: 'compaction_update', compactionId: cid, status: 'completed', summary: [{ type: 'text', text: 'Summary of the conversation so far.' }] })
        sessions[p.sessionId].ctx = 5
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
