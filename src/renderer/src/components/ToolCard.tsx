import {
  ArrowRightLeft,
  Bot,
  Brain,
  Check,
  ChevronRight,
  CircleDashed,
  FileText,
  Globe,
  Pencil,
  Search,
  ShieldQuestion,
  SquareTerminal,
  Trash2,
  Wrench,
  X
} from 'lucide-react'
import { memo, useState } from 'react'
import { api, relPath } from '../lib/api'
import { respondPermission } from '../lib/client'
import type { PendingPermission, ToolState } from '../lib/types'
import { DiffView, diffStats } from './DiffView'
import { Spinner } from './ui'
import { tk, useT } from '../lib/i18n'

const KIND_ICON: Record<string, any> = {
  read: FileText,
  edit: Pencil,
  delete: Trash2,
  move: ArrowRightLeft,
  search: Search,
  execute: SquareTerminal,
  think: Brain,
  fetch: Globe,
  switch_mode: Bot
}

function StatusIcon({ status, waiting }: { status?: string | null; waiting?: boolean }) {
  if (waiting) return <ShieldQuestion size={15} style={{ color: 'var(--accent)' }} />
  if (status === 'completed') return <Check size={15} style={{ color: 'var(--ok)' }} />
  if (status === 'failed') return <X size={15} style={{ color: 'var(--err)' }} />
  if (status === 'in_progress') return <Spinner size={14} />
  return <CircleDashed size={14} className="muted" />
}

function contentText(c: any): string | null {
  const b = c?.content
  if (!b) return null
  if (b.type === 'text') return b.text
  if (b.type === 'resource') return b.resource?.text ?? `[resource ${b.resource?.uri}]`
  if (b.type === 'resource_link') return `${b.name} (${b.uri})`
  return null
}

function ToolContent({ c, cwd }: { c: any; cwd?: string }) {
  if (c?.type === 'diff') return <DiffView path={c.path} oldText={c.oldText} newText={c.newText} cwd={cwd} />
  if (c?.type === 'terminal') return <div className="muted small">Terminal {c.terminalId}</div>
  if (c?.type === 'content') {
    const b = c.content
    if (b?.type === 'image') return <img src={`data:${b.mimeType};base64,${b.data}`} style={{ maxWidth: '100%', borderRadius: 8 }} />
    const t = contentText(c)
    if (t != null) return <pre className="out">{t}</pre>
  }
  return <pre className="out">{JSON.stringify(c, null, 2)}</pre>
}

function hasValue(v: unknown) {
  return v !== undefined && v !== null && !(typeof v === 'object' && Object.keys(v as object).length === 0)
}

const FAILURE: Record<string, string> = { cancelled: tk('Cancelled'), denied: tk('Denied'), error: tk('Failed') }

export const ToolCard = memo(function ToolCard({ tool, cwd }: { tool: ToolState; cwd?: string }) {
  const t = useT()
  const waiting = !!tool.permission && !tool.permission.resolved
  const diffs = tool.content.filter((c) => c?.type === 'diff')
  const [open, setOpen] = useState<boolean | null>(null)
  const expanded = open ?? waiting
  const Icon = KIND_ICON[tool.kind || ''] || Wrench
  const stats = diffs.reduce(
    (acc, d) => {
      const s = diffStats(d.oldText, d.newText)
      return { add: acc.add + s.add, del: acc.del + s.del }
    },
    { add: 0, del: 0 }
  )
  const failure = tool.meta?.kiro?.failureReason
  const mcp = tool.meta?.kiro?.mcpTool?.identity
  const showInput = hasValue(tool.rawInput) && tool.content.length === 0

  return (
    <div className={`tool ${tool.status === 'failed' ? 'failed' : ''} ${waiting ? 'waiting' : ''}`}>
      <div className="tool-head" onClick={() => setOpen(!expanded)}>
        <ChevronRight size={12} className="muted tool-chev" style={{ transform: expanded ? 'rotate(90deg)' : undefined }} />
        <Icon size={13} className="tool-icon" />
        <span className="title" title={tool.title}>
          {mcp ? <span className="muted">@{mcp.serverName}/</span> : null}
          {tool.title}
        </span>
        {diffs.length > 0 && (
          <span className="small mono">
            <span className="add-n">+{stats.add}</span> <span className="del-n">-{stats.del}</span>
          </span>
        )}
        {failure && <span className="pill err">{t(FAILURE[failure] || 'Failed')}</span>}
        {tool.permission?.resolved && <span className="pill">{t(tool.permission.resolved)}</span>}
        <StatusIcon status={tool.status} waiting={waiting} />
      </div>
      {expanded && (
        <div className="tool-body">
          {tool.locations.filter((l) => !diffs.some((d) => d.path === l.path)).length > 0 && (
            <div className="row wrap" style={{ gap: 10 }}>
              {tool.locations.filter((l) => !diffs.some((d) => d.path === l.path)).map((l, i) => (
                <button key={i} className="loc" onClick={() => api.shell.reveal(l.path)} title={t('Reveal in file manager')}>
                  {relPath(cwd, l.path)}
                  {l.line ? `:${l.line}` : ''}
                </button>
              ))}
            </div>
          )}
          {showInput && <pre className="out">{typeof tool.rawInput === 'string' ? tool.rawInput : JSON.stringify(tool.rawInput, null, 2)}</pre>}
          {tool.content.map((c, i) => (
            <ToolContent key={i} c={c} cwd={cwd} />
          ))}
          {(hasValue(tool.rawOutput) || (hasValue(tool.rawInput) && !showInput)) && (
            <details>
              <summary className="muted small" style={{ cursor: 'pointer' }}>
                {t('Raw input / output')}
              </summary>
              {hasValue(tool.rawInput) && <pre className="out" style={{ marginTop: 6 }}>{JSON.stringify(tool.rawInput, null, 2)}</pre>}
              {hasValue(tool.rawOutput) && <pre className="out" style={{ marginTop: 6 }}>{typeof tool.rawOutput === 'string' ? tool.rawOutput : JSON.stringify(tool.rawOutput, null, 2)}</pre>}
            </details>
          )}
        </div>
      )}
      {waiting && <PermissionPrompt perm={tool.permission!} />}
    </div>
  )
})

const HINTS: Record<string, string> = {
  readOnlyHint: tk('read-only'),
  destructiveHint: tk('destructive'),
  idempotentHint: tk('idempotent'),
  openWorldHint: tk('open world')
}

export function PermissionPrompt({ perm, standalone }: { perm: PendingPermission; standalone?: boolean }) {
  const t = useT()
  const [persist, setPersist] = useState<string | null>(null)
  const consent = perm.consent || {}
  const [scope, setScope] = useState<'session' | 'workspace' | 'user'>('workspace')
  const [resource, setResource] = useState<string>(consent.resource || '')
  const annotations = perm.mcpTool?.annotations || {}
  const persistable = consent.persistableConsent === true

  const choose = (optionId: string, kind: string) => {
    if ((kind === 'allow_always' || kind === 'reject_always') && persistable) {
      setPersist(optionId)
      return
    }
    respondPermission(perm, optionId)
  }

  const confirmPersist = () => {
    respondPermission(perm, persist!, {
      scope,
      resource: resource || consent.resource,
      ...(consent.workspaceRoot ? { workspaceRoot: consent.workspaceRoot } : {})
    })
  }

  const body = (
    <div className="perm">
      <div className="perm-q">
        {standalone ? perm.toolCall?.title || t('Kiro wants to run a tool') : t('Allow this action?')}
        {consent.capability && <span className="pill" style={{ marginLeft: 8 }}>{consent.capability}</span>}
        {Object.entries(HINTS).map(([k, label]) =>
          annotations[k] === true ? (
            <span key={k} className="pill" style={{ marginLeft: 6 }} title={t('Reported by the MCP server; not verified')}>
              {t(label)}
            </span>
          ) : null
        )}
      </div>
      {consent.resource && <div className="resource">{consent.resource}</div>}
      {persist ? (
        <div className="col">
          <div className="row wrap">
            <span className="small muted">{t('Remember for')}</span>
            {(['session', 'workspace', 'user'] as const).map((s) => (
              <button key={s} className={`btn sm ${scope === s ? 'accent' : ''}`} onClick={() => setScope(s)}>
                {s === 'user' ? t('all workspaces') : s === 'workspace' ? t('this workspace') : t('this session')}
              </button>
            ))}
          </div>
          <div className="row">
            <span className="small muted" style={{ flex: 'none' }}>
              {t('Pattern')}
            </span>
            <input className="input mono" value={resource} onChange={(e) => setResource(e.target.value)} placeholder="npm run *" />
          </div>
          <div className="row">
            <button className="btn sm accent" onClick={confirmPersist}>
              {t('Save rule')}
            </button>
            <button className="btn sm ghost" onClick={() => setPersist(null)}>
              {t('Back')}
            </button>
          </div>
        </div>
      ) : (
        <div className="row wrap">
          {perm.options.map((o, i) => (
            <button
              key={o.optionId}
              className={`btn sm ${o.kind === 'allow_once' ? 'primary' : ''} ${o.kind.startsWith('reject') ? 'danger' : ''}`}
              onClick={() => choose(o.optionId, o.kind)}
              title={t('Shortcut: {n}', { n: i + 1 })}
            >
              {o.name}
              <span className="kbd" style={{ marginLeft: 2 }}>
                {i + 1}
              </span>
            </button>
          ))}
          {perm.options.length === 0 && (
            <button className="btn sm" onClick={() => respondPermission(perm, null)}>
              {t('Dismiss')}
            </button>
          )}
        </div>
      )}
    </div>
  )
  return standalone ? <div className="perm-standalone">{body}</div> : body
}
