// Slash command routing. CLI V3 advertises the commands it handles over ACP
// (available_commands_update); those are sent as prompts. Commands that the
// CLI V3 migration guide assigns to the client are implemented here.

import { api, cli } from './api'
import { cancelTurn, ext, forkSession, hasExt, newChat, renameSession, sendPrompt, setConfig, setMode } from './client'
import { addNotice, transcript } from './session'
import { openTerminal, patchSession, set, toast, type Inspector } from './store'
import type { ConfigOption, SessionState } from './types'
import { t, tk } from './i18n'

export interface LocalCommand {
  name: string
  description: string
  hint?: string
  /** Prefer the local route even when the agent advertises the same name. */
  clientOwned?: boolean
  run: (s: SessionState, args: string) => Promise<void> | void
}

export function emit(name: string, detail?: unknown) {
  window.dispatchEvent(new CustomEvent(name, { detail }))
}

function inspect(i: Inspector) {
  set({ inspector: i })
}

export function findOption(s: SessionState, pred: (o: ConfigOption) => boolean): ConfigOption | undefined {
  return s.configOptions.find(pred)
}

export function flatOptions(o: ConfigOption) {
  const out: { value: string; name: string; description?: string | null; group?: string }[] = []
  for (const x of (o.options || []) as any[]) {
    if (Array.isArray(x.options)) for (const y of x.options) out.push({ ...y, group: x.name })
    else out.push(x)
  }
  return out
}

export const modelOption = (s: SessionState) => findOption(s, (o) => o.id === 'model' || o.category === 'model')
export const effortOption = (s: SessionState) =>
  findOption(s, (o) => o.id === 'effortLevel' || o.category === 'thought_level' || /effort/i.test(o.id))
export const modeOption = (s: SessionState) => findOption(s, (o) => o.category === 'mode' || o.id === 'mode')

function matchValue(o: ConfigOption, q: string): string | null {
  const opts = flatOptions(o)
  const ql = q.toLowerCase()
  const exact = opts.find((x) => x.value.toLowerCase() === ql || x.name.toLowerCase() === ql)
  if (exact) return exact.value
  const partial = opts.filter((x) => x.value.toLowerCase().includes(ql) || x.name.toLowerCase().includes(ql))
  return partial.length === 1 ? partial[0].value : null
}

function modes(s: SessionState) {
  const mo = modeOption(s)
  if (mo) return flatOptions(mo).map((x) => ({ id: x.value, name: x.name }))
  return s.modes?.availableModes || []
}

export async function switchMode(s: SessionState, q: string): Promise<boolean> {
  const ql = q.toLowerCase()
  const list = modes(s)
  const m =
    list.find((x) => x.id.toLowerCase() === ql || x.name.toLowerCase() === ql) ||
    list.find((x) => x.id.toLowerCase().includes(ql) || x.name.toLowerCase().includes(ql))
  if (!m) return false
  const mo = modeOption(s)
  if (mo) await setConfig(s.id, mo.id, m.id)
  else await setMode(s.id, m.id)
  return true
}

function lastAgentTexts(s: SessionState): string[] {
  return s.items.filter((i) => i.kind === 'agent').map((i: any) => i.text as string)
}

export const LOCAL_COMMANDS: LocalCommand[] = [
  { name: 'help', description: tk('Show commands and shortcuts'), clientOwned: true, run: () => inspect('help') },
  {
    name: 'clear',
    description: tk('Start a fresh conversation in this workspace'),
    clientOwned: true,
    run: (s) => void newChat(s.cwd)
  },
  {
    name: 'chat',
    description: tk('new [prompt] · resume · save <file>'),
    hint: 'new | resume | save',
    run: async (s, a) => {
      const [sub, ...rest] = a.split(/\s+/)
      if (!sub || sub === 'new') await newChat(s.cwd, rest.length ? [{ type: 'text', text: rest.join(' ') }] : undefined)
      else if (sub === 'resume') toast(t('Pick a session from the sidebar to resume it.'))
      else if (sub === 'save') await api.dialog.saveText(rest[0] || `${s.title || s.id}.md`, transcript(s))
      else toast(t('/chat {sub} is not available in the GUI. Use the sidebar to switch sessions.', { sub }), 'warning')
    }
  },
  {
    name: 'model',
    description: tk('Pick the model for this session'),
    hint: '[model-id]',
    clientOwned: true,
    run: async (s, a) => {
      const o = modelOption(s)
      if (!o) return toast(t('This session does not expose a model option.'), 'warning')
      if (!a) return emit('kiro:open-picker', o.id)
      const v = matchValue(o, a.split(/\s+/)[0])
      if (!v) return toast(t('No unique model matches "{q}".', { q: a }), 'warning')
      await setConfig(s.id, o.id, v)
    }
  },
  {
    name: 'effort',
    description: tk('Set reasoning effort'),
    hint: 'low | medium | high | xhigh | max',
    clientOwned: true,
    run: async (s, a) => {
      const o = effortOption(s)
      if (!o) return toast(t('The current model has no effort setting.'), 'warning')
      if (!a) return emit('kiro:open-picker', o.id)
      const v = matchValue(o, a)
      if (!v) return toast(t('Unknown effort level "{q}".', { q: a }), 'warning')
      await setConfig(s.id, o.id, v)
    }
  },
  {
    name: 'agent',
    description: tk('Switch agent (mode) · create/edit opens the agent editor'),
    hint: '[swap] <name> | list | create | edit',
    clientOwned: true,
    run: async (s, a) => {
      const [sub, ...rest] = a.split(/\s+/).filter(Boolean)
      if (!sub || sub === 'list') return emit('kiro:open-picker', '__mode__')
      if (['create', 'edit', 'generate', 'schema', 'set-default'].includes(sub)) {
        set({ view: 'settings', settingsTab: 'agents' })
        return
      }
      const name = sub === 'swap' ? rest.join(' ') : a
      if (!name) return emit('kiro:open-picker', '__mode__')
      if (!(await switchMode(s, name))) toast(t('No agent named "{name}" in this session.', { name }), 'warning')
    }
  },
  {
    name: 'plan',
    description: tk('Switch to the planning agent, optionally with a prompt'),
    hint: '[prompt]',
    run: async (s, a) => {
      if (!(await switchMode(s, 'plan'))) return toast(t('No planning mode is available.'), 'warning')
      if (a) await sendPrompt(s.id, [{ type: 'text', text: a }])
    }
  },
  { name: 'context', description: tk('Show context window usage and files'), clientOwned: true, run: () => inspect('context') },
  {
    name: 'compact',
    description: tk('Summarize the conversation to free context'),
    clientOwned: true,
    run: async (s) => {
      if (!hasExt(s.connId, '_kiro/session/compact')) return sendPrompt(s.id, [{ type: 'text', text: '/compact' }])
      try {
        await ext(s.connId, '_kiro/session/compact', { sessionId: s.id })
        toast(t('Compaction started'))
      } catch (e: any) {
        toast(e.message, 'error')
      }
    }
  },
  { name: 'usage', description: tk('Credits and billing usage'), clientOwned: true, run: () => inspect('usage') },
  { name: 'mcp', description: tk('MCP servers and their status'), clientOwned: true, run: () => inspect('mcp') },
  { name: 'tools', description: tk('Available tools and permissions'), clientOwned: true, run: () => inspect('tools') },
  { name: 'hooks', description: tk('Active hooks'), clientOwned: true, run: () => inspect('hooks') },
  { name: 'paste', description: tk('Attach an image from the clipboard'), clientOwned: true, run: () => emit('kiro:paste-image') },
  {
    name: 'copy',
    description: tk('Copy a response'),
    hint: '[n] | last <n>',
    clientOwned: true,
    run: async (s, a) => {
      const texts = lastAgentTexts(s)
      const parts = a.split(/\s+/).filter(Boolean)
      let text: string | undefined
      if (parts[0] === 'last') text = texts.slice(-(parseInt(parts[1]) || 1)).join('\n\n---\n\n')
      else text = texts[texts.length - (parseInt(parts[0]) || 1)]
      if (!text) return toast(t('Nothing to copy yet.'), 'warning')
      await navigator.clipboard.writeText(text)
      toast(t('Copied to clipboard'))
    }
  },
  {
    name: 'transcript',
    description: tk('Export the conversation'),
    hint: 'save <file>',
    clientOwned: true,
    run: async (s, a) => {
      const name = a.replace(/^save\s*/, '').split(/\s+/)[0] || `${(s.title || 'kiro-session').replace(/[^\w.-]+/g, '-')}.md`
      const json = /--json/.test(a)
      const p = await api.dialog.saveText(name, json ? JSON.stringify(s.items, null, 2) : transcript(s))
      if (p) toast(t('Saved {path}', { path: p }))
    }
  },
  {
    name: 'rewind',
    description: tk('Fork the conversation at an earlier message'),
    clientOwned: true,
    run: (s) => (Object.keys(s.cursors).length ? inspect('rewind') : forkSession(s.id))
  },
  {
    name: 'session-id',
    description: tk('Copy the current session ID'),
    clientOwned: true,
    run: async (s) => {
      await navigator.clipboard.writeText(s.id)
      toast(t('Copied {text}', { text: s.id }))
    }
  },
  {
    name: 'title',
    description: tk('Rename this session'),
    hint: '<name>',
    clientOwned: true,
    run: (s, a) => (a ? renameSession(s.id, a.replace(/^--clear$/, '')) : emit('kiro:rename'))
  },
  {
    name: 'sessions',
    description: tk('rename <name> · switch sessions in the sidebar'),
    hint: 'rename <name>',
    run: (s, a) => {
      const m = /^rename\s+(.+)/.exec(a)
      if (m) return renameSession(s.id, m[1])
      set({ sidebar: true })
    }
  },
  {
    name: 'reply',
    description: tk('Quote the last response in the composer'),
    clientOwned: true,
    run: (s) => {
      const t = lastAgentTexts(s).pop()
      if (t) emit('kiro:insert', t.split('\n').map((l) => `> ${l}`).join('\n') + '\n\n')
    }
  },
  { name: 'editor', description: tk('Expand the composer for a long prompt'), clientOwned: true, run: () => emit('kiro:expand') },
  {
    name: 'settings',
    description: tk('Open settings'),
    clientOwned: true,
    run: () => set({ view: 'settings', settingsTab: 'general' })
  },
  { name: 'theme', description: tk('Change the theme'), clientOwned: true, run: () => set({ view: 'settings', settingsTab: 'general' }) },
  { name: 'config', description: tk('Agents, steering, skills, hooks and prompts'), run: () => set({ view: 'settings', settingsTab: 'files' }) },
  {
    name: 'changelog',
    description: tk('Release notes'),
    run: async (s) => {
      try {
        const out = await cli(['version', '--changelog'])
        patchSession(s.id, (x) => addNotice(x, 'info', t('Kiro CLI changelog'), out))
      } catch (e: any) {
        toast(e.message, 'error')
      }
    }
  },
  { name: 'stop', description: tk('Stop the running turn'), clientOwned: true, run: (s) => cancelTurn(s.id) },
  { name: 'quit', description: tk('Close this session'), clientOwned: true, run: () => set({ activeSessionId: null }) },
  { name: 'exit', description: tk('Close this session'), clientOwned: true, run: () => set({ activeSessionId: null }) },
  {
    name: 'tui',
    description: tk('Open the full Kiro terminal UI in this workspace'),
    clientOwned: true,
    run: (s) => openTerminal([], s.cwd, 'kiro-cli')
  },
  { name: 'console', description: tk('Call any advertised ACP extension method'), clientOwned: true, run: () => inspect('console') }
]

const byName = new Map(LOCAL_COMMANDS.map((c) => [c.name, c]))

export interface PaletteEntry {
  name: string
  description: string
  hint?: string
  source: 'agent' | 'local'
}

export function paletteEntries(s: SessionState | null): PaletteEntry[] {
  const out = new Map<string, PaletteEntry>()
  for (const c of s?.commands || []) {
    out.set(c.name, { name: c.name, description: c.description, hint: c.input?.hint, source: 'agent' })
  }
  for (const c of LOCAL_COMMANDS) {
    const agent = out.get(c.name)
    if (!agent || c.clientOwned) out.set(c.name, { name: c.name, description: c.description, hint: c.hint, source: 'local' })
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Route one slash command. Returns true when it was handled locally; false
 * means the caller should send the text as a normal prompt.
 */
export async function runSlash(s: SessionState, text: string): Promise<boolean> {
  const m = /^\/(\S+)\s*([\s\S]*)$/.exec(text.trim())
  if (!m) return false
  const [, name, args] = m
  const local = byName.get(name)
  const advertised = s.commands.some((c) => c.name === name)
  if (local && (local.clientOwned || !advertised)) {
    await local.run(s, args.trim())
    return true
  }
  if (advertised) return false
  patchSession(s.id, (x) =>
    addNotice(
      x,
      'warning',
      t('/{name} is not advertised by this kiro-cli session.', { name }),
      t('It may be a terminal-only command. Type /tui to open the full Kiro terminal UI in this workspace, or send the text without the leading slash.')
    )
  )
  return true
}
