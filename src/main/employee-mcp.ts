// A stdio MCP server for digital employees. The front session (the side chat)
// uses it to propose a task card and to pass things to the worker; the worker
// uses it to report progress, ask the user and finish. Each call is written as
// a file into an outbox folder that the app reads.
//
// Like computer-mcp.ts it runs as its own process (Electron in Node mode),
// started by kiro-cli because the app lists it in the session's mcpServers.

import { randomBytes } from 'node:crypto'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MAX_EVERY_SECONDS, MCP_SERVER_NAME, validateProposal } from '../shared/employee.ts'

const env = process.env
const role = env.SUPER_CLAUDE_EMPLOYEE_ROLE === 'worker' ? 'worker' : 'front'
const minSeconds = Math.max(1, Number(env.SUPER_CLAUDE_EMPLOYEE_MIN_SECONDS) || 60)
const canFinish = env.SUPER_CLAUDE_EMPLOYEE_CAN_FINISH === '1'

interface Tool {
  name: string
  description: string
  inputSchema: object
  /** Returns the arguments to record, or throws with the reason they are wrong. */
  check: (a: any) => object
  done: string
}

function text(v: unknown, name: string, max: number): string {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new Error(`${name} must be 1 to ${max} characters.`)
  return v.trim()
}

function oneString(name: string, description: string) {
  return { type: 'object', properties: { [name]: { type: 'string', description } }, required: [name] }
}

const frontTools: Tool[] = [
  {
    name: 'submit_task_card',
    description:
      'Show the user a task card for this task, or a revised one. Nothing runs until the user reviews it and presses Start.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short name, at most 80 characters' },
        goal: { type: 'string', description: 'Everything the worker needs to know: what to do, where, and the expected result' },
        mode: { type: 'string', enum: ['once', 'continuous'] },
        trigger: {
          type: 'object',
          description: 'Required for continuous tasks. Leave out for one-time tasks.',
          properties: {
            type: { type: 'string', enum: ['interval', 'files', 'script'] },
            everySeconds: { type: 'integer', minimum: minSeconds, maximum: MAX_EVERY_SECONDS },
            paths: { type: 'array', items: { type: 'string' }, description: 'files: files or folders to watch, relative to the workspace, starting with ~/, or absolute (for the project’s other folders)' },
            script: { type: 'string', description: 'script: POSIX sh check script; print a reason to wake, print nothing to stay asleep' }
          },
          required: ['type', 'everySeconds']
        },
        changeNote: { type: 'string', description: 'What counts as a change worth acting on' },
        endsWhen: { type: 'string', description: 'once: done criteria. continuous: condition that ends the watch, leave out to watch until stopped' },
        runNow: { type: 'boolean', description: 'Do a first round right after Start (default true)' }
      },
      required: ['title', 'goal', 'mode']
    },
    check: (a) => {
      const v = validateProposal(a, minSeconds)
      if (!v.ok) throw new Error(v.error)
      return v.card
    },
    done: 'The card is shown to the user. Nothing runs until they review it and press Start; tell them so.'
  },
  {
    name: 'relay_instruction',
    description: 'Pass a new instruction, a correction or an answer from the user on to the worker.',
    inputSchema: oneString('text', 'What the worker should know, in full'),
    check: (a) => ({ text: text(a.text, 'text', 20_000) }),
    done: 'Passed on to the worker.'
  },
  {
    name: 'control_task',
    description: 'Pause, resume or stop the task. Only when the user explicitly asks for it.',
    inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['pause', 'resume', 'stop'] } }, required: ['action'] },
    check: (a) => {
      if (!['pause', 'resume', 'stop'].includes(a.action)) throw new Error("action must be 'pause', 'resume' or 'stop'.")
      return { action: a.action }
    },
    done: 'The app is doing that now.'
  }
]

const workerTools: Tool[] = [
  {
    name: 'report_progress',
    description: 'Record a short progress note after a significant step. Set notify only for results the user should hear about right away.',
    inputSchema: {
      type: 'object',
      properties: { summary: { type: 'string' }, notify: { type: 'boolean', description: 'Also send the user a notification' } },
      required: ['summary']
    },
    check: (a) => ({ summary: text(a.summary, 'summary', 2000), notify: a.notify === true }),
    done: 'Noted.'
  },
  {
    name: 'ask_user',
    description: 'Ask the user a question when you are blocked or need a decision. Then end your turn.',
    inputSchema: oneString('question', 'The question, with the context needed to answer it'),
    check: (a) => ({ question: text(a.question, 'question', 4000) }),
    done: 'The question is shown to the user. End your turn now; you will be woken with the answer.'
  },
  ...(canFinish
    ? [
        {
          name: 'finish_task',
          description: 'Mark the task as finished. Only when it is complete, or when the condition that ends it is met.',
          inputSchema: oneString('summary', 'The result, for the user'),
          check: (a: any) => ({ summary: text(a.summary, 'summary', 4000) }),
          done: 'Recorded. End your turn now.'
        }
      ]
    : [])
]

const tools = role === 'worker' ? workerTools : frontTools

let seq = 0

/** One file per call, named so that sorting gives the call order. */
function record(tool: string, args: object) {
  const dir = env.SUPER_CLAUDE_EMPLOYEE_OUTBOX
  if (!dir) throw new Error('The app did not set an outbox folder.')
  mkdirSync(dir, { recursive: true })
  const name = join(dir, `${String(Date.now()).padStart(15, '0')}-${String(++seq).padStart(6, '0')}-${randomBytes(4).toString('hex')}`)
  writeFileSync(`${name}.tmp`, JSON.stringify({ tool, args }))
  renameSync(`${name}.tmp`, `${name}.json`)
}

// ---------------------------------------------------------------------------
// JSON-RPC over stdio

function send(msg: object) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
}

function handle(m: any) {
  const reply = (result: unknown) => m.id != null && send({ id: m.id, result })
  switch (m.method) {
    case 'initialize':
      return reply({
        protocolVersion: m.params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: MCP_SERVER_NAME, title: 'Digital employee (Super Claude)', version: '1.0.0' },
        instructions:
          role === 'worker'
            ? 'Tools of the digital employee: record progress, ask the user, finish the task.'
            : 'Tools of the digital employee: propose a task card, pass instructions on to the worker, pause or stop it.'
      })
    case 'ping':
      return reply({})
    case 'tools/list':
      return reply({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) })
    case 'tools/call': {
      const tool = tools.find((t) => t.name === m.params?.name)
      if (!tool) return send({ id: m.id, error: { code: -32602, message: `Unknown tool ${m.params?.name}` } })
      try {
        record(tool.name, tool.check(m.params?.arguments || {}))
        return reply({ content: [{ type: 'text', text: tool.done }] })
      } catch (e: any) {
        return reply({ content: [{ type: 'text', text: e.message }], isError: true })
      }
    }
    default:
      if (m.id != null && m.method) send({ id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } })
  }
}

function main() {
  let buf = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk: string) => {
    buf += chunk
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line) continue
      try {
        handle(JSON.parse(line))
      } catch {
        // Not JSON-RPC.
      }
    }
  })
}

if (env.SUPER_CLAUDE_EMPLOYEE_MCP === '1') main()
