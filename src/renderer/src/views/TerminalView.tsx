import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { ArrowLeft, Plus, SquareTerminal, Terminal as TermIcon, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Dropdown } from '../components/ui'
import { api, basename } from '../lib/api'
import { newChat } from '../lib/client'
import { set, toast, useStore } from '../lib/store'
import { t as tr, useT } from '../lib/i18n'

interface Tab {
  key: string
  title: string
  cwd: string
  kind: 'kiro' | 'shell'
  args: string[]
  ptyId?: string
  exited?: number
}

function theme() {
  const css = getComputedStyle(document.documentElement)
  const v = (n: string) => css.getPropertyValue(n).trim()
  return { background: v('--bg'), foreground: v('--fg'), cursor: v('--accent'), selectionBackground: 'rgba(139,92,246,0.3)' }
}

function TermPane({ tab, visible, onPty, onExit }: { tab: Tab; visible: boolean; onPty: (id: string) => void; onExit: (code: number) => void }) {
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const fit = useRef<FitAddon | null>(null)
  const ptyId = useRef<string | null>(null)

  useEffect(() => {
    const t = new Terminal({
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--mono'),
      fontSize: 13,
      cursorBlink: true,
      allowProposedApi: true,
      theme: theme(),
      scrollback: 10000
    })
    const f = new FitAddon()
    t.loadAddon(f)
    t.open(host.current!)
    term.current = t
    fit.current = f
    try {
      f.fit()
    } catch {}
    let disposed = false
    const offData = api.pty.onData(({ id, data }) => id === ptyId.current && t.write(data))
    const offExit = api.pty.onExit(({ id, code }) => {
      if (id !== ptyId.current) return
      t.write(`\r\n\x1b[2m[${tr('process exited with code {code}', { code })}]\x1b[0m\r\n`)
      onExit(code)
    })
    api.pty.spawn({ cwd: tab.cwd, kind: tab.kind, args: tab.args, cols: t.cols, rows: t.rows }).then((r) => {
      if (disposed) {
        if (r.ok) api.pty.kill(r.result)
        return
      }
      if (!r.ok) {
        t.write(`\x1b[31m${r.error.message}\x1b[0m\r\n`)
        return
      }
      ptyId.current = r.result
      onPty(r.result)
    })
    t.onData((d) => ptyId.current && api.pty.write(ptyId.current, d))
    t.onResize(({ cols, rows }) => ptyId.current && api.pty.resize(ptyId.current, cols, rows))
    // Links in terminal output open in the browser.
    t.registerLinkProvider({
      provideLinks(y, cb) {
        const line = t.buffer.active.getLine(y - 1)?.translateToString() || ''
        const out: any[] = []
        for (const m of line.matchAll(/https?:\/\/[^\s'"<>]+/g)) {
          out.push({
            range: { start: { x: m.index! + 1, y }, end: { x: m.index! + m[0].length, y } },
            text: m[0],
            activate: () => api.shell.openExternal(m[0])
          })
        }
        cb(out)
      }
    })
    const ro = new ResizeObserver(() => {
      try {
        f.fit()
      } catch {}
    })
    ro.observe(host.current!)
    return () => {
      disposed = true
      ro.disconnect()
      offData()
      offExit()
      if (ptyId.current) api.pty.kill(ptyId.current)
      t.dispose()
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!visible) return
    requestAnimationFrame(() => {
      try {
        fit.current?.fit()
      } catch {}
      term.current?.focus()
    })
  }, [visible])

  return <div className="term-host" ref={host} style={{ display: visible ? 'block' : 'none' }} />
}

export function TerminalView({ visible }: { visible: boolean }) {
  const t = useT()
  const req = useStore((s) => s.terminalRequest)
  const activeCwd = useStore((s) => s.activeCwd)
  const [tabs, setTabs] = useState<Tab[]>([])
  const [cur, setCur] = useState<string | null>(null)
  const seen = useRef<number | null>(null)

  const open = (t: Omit<Tab, 'key'>) => {
    const key = crypto.randomUUID()
    setTabs((x) => [...x, { ...t, key }])
    setCur(key)
  }

  useEffect(() => {
    if (!req || req.nonce === seen.current) return
    seen.current = req.nonce
    open({ title: req.title, cwd: req.cwd, kind: 'kiro', args: req.args })
  }, [req])

  useEffect(() => {
    if (visible && tabs.length === 0 && !req) open({ title: 'kiro-cli', cwd: activeCwd || '', kind: 'kiro', args: [] })
  }, [visible]) // eslint-disable-line react-hooks/exhaustive-deps

  const close = (key: string) => {
    setTabs((x) => {
      const next = x.filter((t) => t.key !== key)
      if (cur === key) setCur(next[next.length - 1]?.key || null)
      return next
    })
  }

  const update = (key: string, patch: Partial<Tab>) => setTabs((x) => x.map((t) => (t.key === key ? { ...t, ...patch } : t)))
  const cwdLabel = activeCwd ? basename(activeCwd) : t('home')

  return (
    <div className="term-view" style={{ display: visible ? 'flex' : 'none' }}>
      <div className="header drag">
        <button className="icon-btn" onClick={() => set({ view: 'chat' })} title={t('Back to chat')}>
          <ArrowLeft size={16} />
        </button>
        <div className="header-title">{t('Terminal')}</div>
        <div className="header-sub grow">{t('Full Kiro terminal UI and shell, for anything the GUI does not cover.')}</div>
      </div>
      <div className="term-tabs">
        {tabs.map((tab) => (
          <div key={tab.key} className={`term-tab ${tab.key === cur ? 'on' : ''}`} onClick={() => setCur(tab.key)} title={tab.cwd}>
            {tab.kind === 'kiro' ? <SquareTerminal size={13} /> : <TermIcon size={13} />}
            {tab.title}
            {tab.exited !== undefined && <span className="muted small">{t('exited')}</span>}
            <button
              className="icon-btn sm"
              onClick={(e) => {
                e.stopPropagation()
                close(tab.key)
              }}
            >
              <X size={12} />
            </button>
          </div>
        ))}
        <Dropdown
          entries={[
            { key: 'kiro', label: t('kiro-cli in {dir}', { dir: cwdLabel }), icon: <SquareTerminal size={14} />, onSelect: () => open({ title: 'kiro-cli', cwd: activeCwd || '', kind: 'kiro', args: [] }) },
            {
              key: 'resume',
              label: `kiro-cli --resume-picker`,
              desc: t('Pick a saved session in the terminal UI'),
              icon: <SquareTerminal size={14} />,
              onSelect: () => open({ title: 'resume', cwd: activeCwd || '', kind: 'kiro', args: ['chat', '--resume-picker'] })
            },
            { key: 'shell', label: t('Shell in {dir}', { dir: cwdLabel }), icon: <TermIcon size={14} />, onSelect: () => open({ title: 'shell', cwd: activeCwd || '', kind: 'shell', args: [] }) },
            {
              key: 'chat',
              label: t('Back to a GUI chat here'),
              onSelect: () => (activeCwd ? newChat(activeCwd) : toast(t('Open a workspace first'), 'warning'))
            }
          ]}
          trigger={(_o, toggle) => (
            <button className="icon-btn sm" onClick={toggle} title={t('New terminal')}>
              <Plus size={14} />
            </button>
          )}
        />
      </div>
      {tabs.map((tab) => (
        <TermPane
          key={tab.key}
          tab={tab}
          visible={visible && tab.key === cur}
          onPty={(id) => update(tab.key, { ptyId: id })}
          onExit={(code) => update(tab.key, { exited: code })}
        />
      ))}
      {tabs.length === 0 && <div className="empty muted">{t('No terminals open.')}</div>}
    </div>
  )
}
