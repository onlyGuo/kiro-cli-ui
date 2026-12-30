import {
  ArrowUp,
  AtSign,
  Bot,
  ChevronDown,
  Cpu,
  Gauge,
  ImagePlus,
  Maximize2,
  Minimize2,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldHalf,
  Slash,
  SlidersHorizontal,
  Square,
  X
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ApprovalPreset } from '../../../shared/ipc'
import { extraFolders, mentionList } from '../../../shared/workspace'
import { api, basename } from '../lib/api'
import { cancelTurn, caps, removeQueued, sendPrompt, setConfig, setMode, updateWorkspace } from '../lib/client'
import { effortOption, flatOptions, modelOption, modeOption, paletteEntries, runSlash, type PaletteEntry } from '../lib/commands'
import { attachNote, describeBlock } from '../lib/session'
import { set, toast, useStore } from '../lib/store'
import type { ConfigOption, ContentBlock, SessionState } from '../lib/types'
import { ContextRing, Dropdown, Popover, Switch, type MenuEntry } from './ui'
import { tk, useT, useTc, type TFn } from '../lib/i18n'

interface ImageAttachment {
  id: string
  name: string
  mimeType: string
  data: string
}

const PRESETS: { value: ApprovalPreset; label: string; desc: string; icon: ReactNode }[] = [
  { value: 'ask', label: tk('Ask'), desc: tk('Follow your permission rules; ask for everything else'), icon: <Shield size={14} /> },
  { value: 'read', label: tk('Read only'), desc: tk('Read workspace files and run read-only commands without asking'), icon: <ShieldCheck size={14} /> },
  { value: 'auto', label: tk('Auto edit'), desc: tk('Edit workspace files and run dev commands (git, npm, cargo…) without asking'), icon: <ShieldHalf size={14} /> },
  { value: 'full', label: tk('Full access'), desc: tk('Allow every action. Use only in disposable environments'), icon: <ShieldAlert size={14} /> }
]

function fuzzy(q: string, s: string): number {
  if (!q) return 1
  const ql = q.toLowerCase()
  const sl = s.toLowerCase()
  const idx = sl.indexOf(ql)
  if (idx >= 0) return 1000 - idx - (sl.length - ql.length) * 0.1 + (sl.lastIndexOf('/') < idx ? 200 : 0)
  let i = 0
  for (const ch of sl) if (ch === ql[i]) i++
  return i === ql.length ? 100 - sl.length * 0.1 : -1
}

function readImage(file: File): Promise<ImageAttachment> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => {
      const url = String(r.result)
      const comma = url.indexOf(',')
      resolve({ id: crypto.randomUUID(), name: file.name || 'image', mimeType: file.type || 'image/png', data: url.slice(comma + 1) })
    }
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}

const BUILTIN_MODES = new Set(['vibe', 'spec', 'quick-spec', 'bug-fix', 'plan', 'autonomous', 'kiro_default', 'kiro_planner', 'kiro_help', 'default'])

/** Last path segment, for agents loaded from nested folders. */
function shortName(n: string) {
  const parts = n.split('/')
  return parts[parts.length - 1] || n
}

function ConfigChip({
  session,
  option,
  icon,
  openId,
  setOpenId,
  isMode
}: {
  session: SessionState
  option: ConfigOption
  icon: ReactNode
  openId: string | null
  setOpenId: (v: string | null) => void
  isMode?: boolean
}) {
  const t = useT()
  const tc = useTc()
  const opts = flatOptions(option)
  const current = opts.find((o) => o.value === option.currentValue)
  const groupOf = (o: (typeof opts)[number]) => {
    if (!isMode) return o.group
    if (BUILTIN_MODES.has(o.value)) return t('Built-in')
    return o.value.startsWith('.') ? t('Other') : t('Custom agents')
  }
  const sorted = isMode ? [...opts].sort((x, y) => rank(x.value) - rank(y.value)) : opts
  function rank(v: string) {
    return BUILTIN_MODES.has(v) ? 0 : v.startsWith('.') ? 2 : 1
  }
  const entries: MenuEntry[] = sorted.map((o) => ({
    key: o.value,
    label: tc(shortName(o.name)),
    search: `${o.name} ${tc(o.name)} ${o.value}`,
    desc: tc(o.description) || undefined,
    group: groupOf(o),
    checked: o.value === option.currentValue,
    onSelect: () => setConfig(session.id, option.id, o.value)
  }))
  const label = current ? tc(shortName(current.name)) : String(option.currentValue ?? option.name)
  return (
    <Dropdown
      up
      width={320}
      open={openId === option.id}
      onOpenChange={(v) => setOpenId(v ? option.id : null)}
      entries={entries}
      trigger={(_o, toggle) => (
        <button className="chip" onClick={toggle} title={`${tc(option.name)}: ${label}${isMode ? ` · ${t('Shift+Tab toggles plan')}` : ''}`}>
          {icon}
          <span>{label}</span>
          <ChevronDown size={12} className="chev" />
        </button>
      )}
    />
  )
}

/** One kiro-cli session option as a labelled row with the right control. */
function OptionRow({ session, option }: { session: SessionState; option: ConfigOption }) {
  const tc = useTc()
  const opts = flatOptions(option)
  const current = opts.find((o) => o.value === option.currentValue)
  const onOff = opts.length === 2 && opts.some((o) => o.value === 'on') && opts.some((o) => o.value === 'off')
  let control: ReactNode
  if (option.type === 'boolean') {
    control = <Switch on={!!option.currentValue} onChange={(v) => setConfig(session.id, option.id, v)} />
  } else if (onOff) {
    control = <Switch on={option.currentValue === 'on'} onChange={(v) => setConfig(session.id, option.id, v ? 'on' : 'off')} />
  } else if (opts.length <= 3) {
    control = (
      <div className="seg">
        {opts.map((o) => (
          <button key={o.value} className={o.value === option.currentValue ? 'on' : ''} title={tc(o.description) || undefined} onClick={() => setConfig(session.id, option.id, o.value)}>
            {tc(o.name)}
          </button>
        ))}
      </div>
    )
  } else {
    control = (
      <select className="select" style={{ width: 150 }} value={String(option.currentValue)} onChange={(e) => setConfig(session.id, option.id, e.target.value)}>
        {opts.map((o) => (
          <option key={o.value} value={o.value}>
            {tc(o.name)}
          </option>
        ))}
      </select>
    )
  }
  const desc = tc(option.description) || tc(current?.description)
  return (
    <div className="opt-row">
      <div className="grow">
        <div className="opt-name">{tc(option.name)}</div>
        {desc && <div className="opt-desc">{desc}</div>}
      </div>
      {control}
    </div>
  )
}

const OFFICE = /\.(pptx|docx|xlsx)$/i

/** A file offered for an @mention. */
interface Mention {
  label: string
  path: string
}

/** The files of the project's folders. */
async function mentionFiles(cwd: string, extras: string[]): Promise<Mention[]> {
  const folders = [cwd, ...extras]
  return mentionList(folders, await Promise.all(folders.map((f) => api.fs.workspaceFiles(f))))
}

/**
 * The prompt block for a file. The agent reads Office files as zip bytes, so
 * their text goes along as embedded context; other files are linked.
 */
async function fileBlock(l: { path: string; name: string }, t: TFn): Promise<ContentBlock> {
  const link: ContentBlock = { type: 'resource_link', uri: 'file://' + l.path, name: l.name }
  if (!OFFICE.test(l.path)) return link
  const r = await api.fs.extractText(l.path)
  if (!r.ok || !r.result) {
    toast(t('Could not read the text of {name}: {error}', { name: l.name, error: r.ok ? '' : r.error.message }), 'warning')
    return link
  }
  const head = `Text extracted from ${l.path}${r.result.truncated ? ' (truncated)' : ''}:\n\n`
  return { type: 'resource', resource: { uri: 'file://' + l.path, mimeType: 'text/plain', text: head + r.result.text } }
}

export function Composer({ session }: { session: SessionState }) {
  const t = useT()
  const tc = useTc()
  const prefs = useStore((s) => s.prefs)
  const [text, setText] = useState('')
  const [images, setImages] = useState<ImageAttachment[]>([])
  // `attached` files came from a drop, paste or the picker; the rest are @mentions.
  const [links, setLinks] = useState<{ path: string; name: string; attached?: boolean }[]>([])
  const [dragging, setDragging] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [popupSel, setPopupSel] = useState(0)
  const [caret, setCaret] = useState(0)
  // The files offered for @mentions, and which folders they were listed from.
  const [files, setFiles] = useState<{ folders: string; list: Mention[] } | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [histIdx, setHistIdx] = useState(-1)
  const ta = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const supportsImages = caps(session.connId)?.promptCapabilities?.image === true

  // Focus the composer when switching sessions.
  useEffect(() => {
    ta.current?.focus()
    setHistIdx(-1)
  }, [session.id])

  // Autosize.
  useEffect(() => {
    const el = ta.current
    if (!el || expanded) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, window.innerHeight * 0.4) + 'px'
  }, [text, expanded])

  const addImages = useCallback(
    async (list: File[]) => {
      const imgs = list.filter((f) => f.type.startsWith('image/'))
      const others = list.filter((f) => !f.type.startsWith('image/'))
      if (imgs.length && !supportsImages) toast(t('This agent does not accept images.'), 'warning')
      else if (imgs.length) {
        const read = await Promise.all(imgs.map(readImage))
        setImages((x) => [...x, ...read])
      }
      for (const f of others) {
        const p = api.fs.pathForFile(f)
        if (p) setLinks((x) => (x.some((l) => l.path === p) ? x : [...x, { path: p, name: basename(p), attached: true }]))
        else toast(t('Could not get the path of {name}.', { name: f.name }), 'warning')
      }
    },
    [supportsImages, t]
  )

  // Files can be dropped anywhere in the window, not only on the composer.
  useEffect(() => {
    let depth = 0
    const files = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')
    const enter = (e: DragEvent) => {
      if (!files(e)) return
      depth++
      setDragging(true)
    }
    const leave = (e: DragEvent) => {
      if (!files(e)) return
      depth = Math.max(0, depth - 1)
      if (!depth) setDragging(false)
    }
    const over = (e: DragEvent) => {
      if (!files(e)) return
      e.preventDefault()
      e.dataTransfer!.dropEffect = 'copy'
    }
    const drop = (e: DragEvent) => {
      if (!files(e)) return
      e.preventDefault()
      depth = 0
      setDragging(false)
      addImages([...e.dataTransfer!.files])
      ta.current?.focus()
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('dragover', over)
      window.removeEventListener('drop', drop)
    }
  }, [addImages])

  useEffect(() => {
    const onPicker = (e: Event) => setOpenId((e as CustomEvent).detail)
    const onInsert = (e: Event) => {
      setText((t) => t + (e as CustomEvent).detail)
      ta.current?.focus()
    }
    const onExpand = () => setExpanded(true)
    const onPaste = async () => {
      try {
        const items = await navigator.clipboard.read()
        const out: File[] = []
        for (const it of items) {
          const type = it.types.find((t) => t.startsWith('image/'))
          if (type) out.push(new File([await it.getType(type)], 'clipboard.png', { type }))
        }
        if (!out.length) toast(t('No image on the clipboard.'), 'warning')
        else addImages(out)
      } catch (e: any) {
        toast(e.message, 'error')
      }
    }
    window.addEventListener('kiro:open-picker', onPicker)
    window.addEventListener('kiro:insert', onInsert)
    window.addEventListener('kiro:expand', onExpand)
    window.addEventListener('kiro:paste-image', onPaste)
    return () => {
      window.removeEventListener('kiro:open-picker', onPicker)
      window.removeEventListener('kiro:insert', onInsert)
      window.removeEventListener('kiro:expand', onExpand)
      window.removeEventListener('kiro:paste-image', onPaste)
    }
  }, [addImages, t])

  // ---- popups -------------------------------------------------------------
  const before = text.slice(0, caret)
  const slashMatch = /^\/(\S*)$/.exec(before)
  const mentionMatch = /(?:^|\s)@([^\s@]*)$/.exec(before)

  const ws = prefs?.workspaces.find((w) => w.path === session.cwd)
  const extras = ws ? extraFolders(ws) : []
  const folders = [session.cwd, ...extras].join('\n')
  // The list is listed again once the project's folders change.
  const wanted = useRef(folders)
  wanted.current = folders
  const mentionable = files?.folders === folders ? files.list : null

  useEffect(() => {
    if (mentionMatch && !mentionable) mentionFiles(session.cwd, extras).then((list) => wanted.current === folders && setFiles({ folders, list }))
  }, [!!mentionMatch, folders]) // eslint-disable-line react-hooks/exhaustive-deps

  const slashItems: PaletteEntry[] = useMemo(() => {
    if (!slashMatch) return []
    const q = slashMatch[1]
    return paletteEntries(session)
      .map((e) => ({ e, score: fuzzy(q, e.name) }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 40)
      .map((x) => x.e)
  }, [slashMatch?.[1], session.commands]) // eslint-disable-line react-hooks/exhaustive-deps

  const mentionItems: Mention[] = useMemo(() => {
    if (!mentionMatch || !mentionable) return []
    const q = mentionMatch[1]
    return mentionable
      .map((f) => ({ f, score: fuzzy(q, f.label) }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 30)
      .map((x) => x.f)
  }, [mentionMatch?.[1], mentionable]) // eslint-disable-line react-hooks/exhaustive-deps

  const popup: 'slash' | 'mention' | null = slashItems.length ? 'slash' : mentionMatch ? 'mention' : null
  const popupLen = popup === 'slash' ? slashItems.length : mentionItems.length

  useEffect(() => setPopupSel(0), [popup, slashMatch?.[1], mentionMatch?.[1]])

  const pickSlash = (e: PaletteEntry, submitNow: boolean) => {
    const next = `/${e.name} `
    if (submitNow && !e.hint) {
      setText('')
      void submit(next)
      return
    }
    setText(next + text.slice(caret))
    requestAnimationFrame(() => {
      ta.current?.setSelectionRange(next.length, next.length)
      setCaret(next.length)
    })
  }

  const pickMention = (f: Mention) => {
    const start = caret - (mentionMatch?.[1].length || 0) - 1
    const next = text.slice(0, start) + '@' + f.label + ' ' + text.slice(caret)
    setText(next)
    setLinks((x) => (x.some((l) => l.path === f.path) ? x : [...x, { path: f.path, name: f.label }]))
    const pos = start + f.label.length + 2
    requestAnimationFrame(() => {
      ta.current?.setSelectionRange(pos, pos)
      setCaret(pos)
    })
  }

  // ---- submit ---------------------------------------------------------------
  const submit = async (override?: string) => {
    const raw = override ?? text
    const trimmed = raw.trim()
    if (!trimmed && !images.length && !links.length) return
    if (trimmed.startsWith('/') && !images.length && !links.length) {
      setText('')
      if (await runSlash(session, trimmed)) return
    }
    const blocks: ContentBlock[] = []
    // Name attached files in the text too, so the agent knows their paths
    // even if it ignores resource links.
    const notes = links.filter((l) => l.attached).map((l) => attachNote(l.path))
    const body = [trimmed, notes.join('\n')].filter(Boolean).join('\n\n')
    if (body) blocks.push({ type: 'text', text: body })
    for (const l of links) blocks.push(await fileBlock(l, t))
    for (const im of images) blocks.push({ type: 'image', mimeType: im.mimeType, data: im.data })
    setText('')
    setImages([])
    setLinks([])
    setExpanded(false)
    setHistIdx(-1)
    await sendPrompt(session.id, blocks)
  }

  const history = useMemo(
    () =>
      session.items
        .filter((i) => i.kind === 'user')
        .map((i: any) => i.blocks.filter((b: any) => b.type === 'text').map(describeBlock).join('\n'))
        .filter(Boolean)
        .reverse(),
    [session.items]
  )

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (popup && popupLen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setPopupSel((i) => (i + 1) % popupLen)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setPopupSel((i) => (i - 1 + popupLen) % popupLen)
        return
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault()
        if (popup === 'slash') pickSlash(slashItems[popupSel], e.key === 'Enter')
        else pickMention(mentionItems[popupSel])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setText(text.replace(/[/@]\S*$/, ''))
        return
      }
    }
    if (e.key === 'Escape' && session.running) {
      e.preventDefault()
      cancelTurn(session.id)
      return
    }
    if (e.key === 'ArrowUp' && (text === '' || histIdx >= 0) && e.currentTarget.selectionStart === 0 && history.length) {
      e.preventDefault()
      const i = Math.min(histIdx + 1, history.length - 1)
      setHistIdx(i)
      setText(history[i])
      return
    }
    if (e.key === 'ArrowDown' && histIdx >= 0) {
      e.preventDefault()
      const i = histIdx - 1
      setHistIdx(i)
      setText(i >= 0 ? history[i] : '')
      return
    }
    if (e.key === 'Tab' && e.shiftKey) {
      // Shift+Tab toggles the planning agent, as in the terminal UI.
      e.preventDefault()
      togglePlan()
      return
    }
    const mod = e.metaKey || e.ctrlKey
    const sendNow = prefs?.sendWith === 'mod-enter' ? e.key === 'Enter' && mod : e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing
    if (sendNow) {
      e.preventDefault()
      void submit()
    }
  }

  // ---- modes / options ------------------------------------------------------
  const modeOpt = modeOption(session)
  const modelOpt = modelOption(session)
  const effortOpt = effortOption(session)
  const otherOpts = session.configOptions.filter((o) => o !== modeOpt && o !== modelOpt && o !== effortOpt)
  const modes = session.modes?.availableModes || []
  const currentMode = modes.find((m) => m.id === session.modes?.currentModeId)
  const prevMode = useRef<string | null>(null)

  const togglePlan = () => {
    const list = modeOpt ? flatOptions(modeOpt).map((o) => ({ id: o.value, name: o.name })) : modes
    const current = modeOpt ? modeOpt.currentValue : session.modes?.currentModeId
    const plan = list.find((m) => /plan/i.test(m.id) || /plan/i.test(m.name))
    if (!plan) return toast(t('No planning mode is available in this session.'), 'warning')
    const target = current === plan.id ? prevMode.current || list.find((m) => m.id !== plan.id)?.id : plan.id
    if (!target) return
    if (current !== plan.id) prevMode.current = current
    if (modeOpt) setConfig(session.id, modeOpt.id, target)
    else setMode(session.id, target)
  }

  // A workspace override, set in project settings, wins over the global preset.
  const wsPreset = ws?.approvalPreset
  const preset = PRESETS.find((p) => p.value === (wsPreset || prefs?.approvalPreset || 'ask'))!
  // The chip shows how tools are approved right now: kiro-cli's live
  // autopilot option when the session has one, otherwise the preset.
  const autopilot = otherOpts.find((o) => o.id === 'autopilot')
  const autoRun = autopilot ? autopilot.currentValue === 'on' : preset.value === 'full'
  const approvalLabel = autopilot
    ? tc(flatOptions(autopilot).find((o) => o.value === autopilot.currentValue)?.name || String(autopilot.currentValue))
    : t(preset.label)
  const canSend = !!(text.trim() || images.length || links.length)
  const ctx = session.contextPct

  return (
    <div className="composer-wrap">
      {session.suggestions.length > 0 && !session.running && (
        <div className="suggestions">
          {session.suggestions.slice(0, 4).map((s, i) => {
            const t = s.map(describeBlock).join(' ')
            return (
              <button key={i} className="btn sm" onClick={() => setText(t)}>
                {t.length > 60 ? t.slice(0, 60) + '…' : t}
              </button>
            )
          })}
        </div>
      )}
      {session.queue.length > 0 && (
        <div className="queue">
          {session.queue.map((q) => (
            <div key={q.id} className="queue-item">
              <span className="pill">{t('queued')}</span>
              <span className="grow ellipsis">{q.blocks.map(describeBlock).join(' ')}</span>
              <button
                className="icon-btn sm"
                onClick={() => removeQueued(session.id, q.id)}
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div
        className={`composer ${expanded ? 'expanded' : ''} ${dragging ? 'drop-target' : ''}`}
      >
        {dragging && <div className="drop-hint">{t('Drop files to attach')}</div>}
        {popup && (
          <div className="popover up" style={{ left: 8, right: 8, maxWidth: 'none' }}>
            {popup === 'slash' &&
              slashItems.map((c, i) => (
                <button key={c.name} className={`menu-item ${i === popupSel ? 'sel' : ''}`} onMouseEnter={() => setPopupSel(i)} onClick={() => pickSlash(c, true)}>
                  <Slash size={13} className="muted" />
                  <span className="mono" style={{ flex: 'none' }}>
                    {c.name}
                  </span>
                  {c.hint && <span className="muted small mono" style={{ flex: 'none' }}>{c.hint}</span>}
                  <span className="desc grow">{t(c.description)}</span>
                  {c.source === 'agent' && <span className="pill accent">kiro</span>}
                </button>
              ))}
            {popup === 'mention' &&
              (!mentionable ? (
                <div className="menu-item muted">{t('Indexing files…')}</div>
              ) : mentionItems.length === 0 ? (
                <div className="menu-item muted">{t('No matching files')}</div>
              ) : (
                mentionItems.map((f, i) => (
                  <button key={f.path} className={`menu-item ${i === popupSel ? 'sel' : ''}`} onMouseEnter={() => setPopupSel(i)} onClick={() => pickMention(f)}>
                    <AtSign size={13} className="muted" />
                    <span className="mono ellipsis">{f.label}</span>
                  </button>
                ))
              ))}
          </div>
        )}
        {(images.length > 0 || links.length > 0) && (
          <div className="attachments">
            {images.map((im) => (
              <span key={im.id} className="attachment">
                <img src={`data:${im.mimeType};base64,${im.data}`} />
                <span className="ellipsis">{im.name}</span>
                <button className="icon-btn sm" onClick={() => setImages((x) => x.filter((y) => y.id !== im.id))}>
                  <X size={12} />
                </button>
              </span>
            ))}
            {links.map((l) => (
              <span key={l.path} className="attachment" title={l.path}>
                <AtSign size={12} />
                <span className="ellipsis mono">{l.name}</span>
                <button className="icon-btn sm" onClick={() => setLinks((x) => x.filter((y) => y.path !== l.path))}>
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={ta}
          rows={1}
          value={text}
          placeholder={session.running ? t('Add to the running task; the agent reads it at its next step…') : t('Ask Kiro anything. / for commands, @ for files')}
          onChange={(e) => {
            setText(e.target.value)
            setCaret(e.target.selectionStart)
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          onPaste={(e) => {
            const fl = [...e.clipboardData.files]
            if (fl.length) {
              e.preventDefault()
              addImages(fl)
            }
          }}
        />
        <div className="composer-bar">
          <div className="bar-left">
            <button className="icon-btn" title={t('Attach image or file')} onClick={() => fileInput.current?.click()}>
              <ImagePlus size={16} />
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                addImages([...(e.target.files || [])])
                e.target.value = ''
              }}
            />
            {modeOpt ? (
              <ConfigChip session={session} option={modeOpt} icon={<Bot size={14} />} openId={openId === '__mode__' ? modeOpt.id : openId} setOpenId={setOpenId} isMode />
            ) : modes.length > 0 ? (
              <Dropdown
                up
                width={320}
                open={openId === '__mode__'}
                onOpenChange={(v) => setOpenId(v ? '__mode__' : null)}
                entries={modes.map((m) => ({
                  key: m.id,
                  label: tc(m.name),
                  search: `${m.name} ${tc(m.name)}`,
                  desc: tc(m.description) || undefined,
                  checked: m.id === session.modes?.currentModeId,
                  onSelect: () => setMode(session.id, m.id)
                }))}
                trigger={(_o, toggle) => (
                  <button className="chip" onClick={toggle} title={t('Agent (Shift+Tab toggles plan)')}>
                    <Bot size={14} />
                    <span>{tc(currentMode?.name || session.modes?.currentModeId)}</span>
                    <ChevronDown size={12} className="chev" />
                  </button>
                )}
              />
            ) : null}
            {modelOpt && <ConfigChip session={session} option={modelOpt} icon={<Cpu size={14} />} openId={openId} setOpenId={setOpenId} />}
            {effortOpt && <ConfigChip session={session} option={effortOpt} icon={<Gauge size={14} />} openId={openId} setOpenId={setOpenId} />}
          </div>
          <div className="bar-right">
            <Popover
              up
              align="right"
              width={380}
              trigger={(open, toggle) => (
                <button
                  className={`chip ${open ? 'active' : ''}`}
                  onClick={toggle}
                  title={t('Session settings')}
                  style={autoRun ? { color: 'var(--warn)' } : undefined}
                >
                  {autoRun ? <ShieldAlert size={14} /> : <ShieldCheck size={14} />}
                  <span>{approvalLabel}</span>
                  <SlidersHorizontal size={12} className="chev" />
                </button>
              )}
            >
              <div className="opt-section">{t('This session')}</div>
              {otherOpts.length === 0 && <div className="opt-desc" style={{ padding: '4px 10px 8px' }}>{t('kiro-cli reports no other options for this session.')}</div>}
              {[...otherOpts].sort((a, b) => (a.id === 'autopilot' ? -1 : b.id === 'autopilot' ? 1 : 0)).map((o) => (
                <OptionRow key={o.id} session={session} option={o} />
              ))}
              <div className="menu-sep" />
              <div className="opt-section">
                {t('Approval policy for new sessions')}
                {wsPreset && ` · ${t('this project')}`}
              </div>
              {PRESETS.map((p) => (
                <button
                  key={p.value}
                  className="menu-item"
                  onClick={async () => {
                    if (wsPreset) await updateWorkspace(session.cwd, { approvalPreset: p.value })
                    else set({ prefs: await api.prefs.set({ approvalPreset: p.value }) })
                    toast(t('{preset} applies to sessions you start or open from now on.', { preset: t(p.label) }))
                  }}
                >
                  {p.icon}
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div>{t(p.label)}</div>
                    <div className="desc" style={{ whiteSpace: 'normal' }}>{t(p.desc)}</div>
                  </div>
                  {p.value === preset.value && <span style={{ color: 'var(--accent)' }}>✓</span>}
                </button>
              ))}
            </Popover>
            {ctx != null && (
              <button className="icon-btn ctx-btn" title={t('Context window {n}% used', { n: Math.round(ctx) })} onClick={() => set({ inspector: 'context' })}>
                <ContextRing pct={ctx} />
              </button>
            )}
            <button className="icon-btn" title={expanded ? t('Collapse') : t('Expand editor')} onClick={() => setExpanded(!expanded)}>
              {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </button>
            {session.running && !canSend ? (
              <button className="send stop" title={t('Stop (Esc)')} onClick={() => cancelTurn(session.id)}>
                <Square size={12} fill="currentColor" />
              </button>
            ) : (
              <button className="send" disabled={!canSend} onClick={() => submit()} title={session.running ? t('Queue message') : t('Send')}>
                <ArrowUp size={17} />
              </button>
            )}
          </div>
        </div>
      </div>
      <div className="composer-hint">
        <span>
          <span className="kbd">{prefs?.sendWith === 'mod-enter' ? '⌘↵' : '↵'}</span> {t('send')}
        </span>
        <span>
          <span className="kbd">⇧↵</span> {t('newline')}
        </span>
        <span>
          <span className="kbd">⇧⇥</span> {t('plan mode')}
        </span>
        {session.running && (
          <span>
            <span className="kbd">esc</span> {t('stop')}
          </span>
        )}
      </div>
    </div>
  )
}
