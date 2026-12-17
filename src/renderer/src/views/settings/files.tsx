import { CheckCircle2, FilePlus, FolderOpen, Save, Sparkles, Star, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { KiroFile } from '../../../../shared/ipc'
import { Modal, Seg } from '../../components/ui'
import { api, cli } from '../../lib/api'
import { openTerminal, toast, useStore } from '../../lib/store'
import { Loading, ReloadBtn, Section, runAction, useAsync } from './common'
import { tk, useT } from '../../lib/i18n'

type Scope = 'global' | 'workspace'

interface Template {
  label: string
  /** Path relative to the .kiro folder; NAME is replaced. */
  path: string
  body: (name: string) => string
}

export const TEMPLATES: Record<string, Template> = {
  steering: {
    label: tk('Steering file'),
    path: 'steering/NAME.md',
    body: (n) => `---\ninclusion: always\n---\n\n# ${n}\n\nDescribe the conventions Kiro should follow.\n`
  },
  skills: {
    label: tk('Skill'),
    path: 'skills/NAME/SKILL.md',
    body: (n) => `---\nname: ${n}\ndescription: Describe when Kiro should use this skill.\n---\n\n# ${n}\n\nStep-by-step instructions.\n`
  },
  hooks: {
    label: tk('Hook'),
    path: 'hooks/NAME.json',
    body: (n) =>
      JSON.stringify(
        { version: 'v1', hooks: [{ name: n, trigger: 'PostFileSave', matcher: '\\.(ts|tsx)$', action: { type: 'command', command: 'npx eslint --fix' } }] },
        null,
        2
      ) + '\n'
  },
  prompts: { label: tk('Prompt'), path: 'prompts/NAME.md', body: (n) => `# ${n}\n\nWrite the reusable prompt here. Invoke it with /${n}.\n` },
  agents: {
    label: tk('Agent'),
    path: 'agents/NAME.json',
    body: (n) =>
      JSON.stringify(
        {
          name: n,
          description: 'What this agent is for',
          prompt: 'You are a focused assistant for this project.',
          tools: ['read', 'write', 'shell', 'web'],
          resources: ['file://README.md', 'file://.kiro/steering/**/*.md', 'skill://.kiro/skills/*/SKILL.md'],
          includeMcpJson: true
        },
        null,
        2
      ) + '\n'
  },
  specs: {
    label: tk('Spec'),
    path: 'specs/NAME/requirements.md',
    body: (n) => `# Requirements: ${n}\n\n## User stories\n\n- As a …, I want …, so that …\n\n## Acceptance criteria\n\n1. WHEN … THEN the system SHALL …\n`
  },
  settings: { label: tk('Settings file'), path: 'settings/NAME.json', body: () => '{}\n' }
}

function language(p: string) {
  return p.endsWith('.json') ? 'json' : p.endsWith('.yaml') || p.endsWith('.yml') ? 'yaml' : 'markdown'
}

export function FileEditor({ file, onSaved, onDeleted, extra }: { file: string; onSaved?: () => void; onDeleted?: () => void; extra?: React.ReactNode }) {
  const t = useT()
  const [text, setText] = useState<string | null>(null)
  const [orig, setOrig] = useState('')
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    setText(null)
    setErr(null)
    api.fs.read(file).then((r) => {
      if (r.ok) {
        setText(r.result)
        setOrig(r.result)
      } else if (/ENOENT/.test(r.error.message)) {
        setText('')
        setOrig('')
      } else setErr(r.error.message)
    })
  }, [file])
  const save = async () => {
    if (text === null) return
    if (language(file) === 'json') {
      try {
        JSON.parse(text)
      } catch (e: any) {
        return toast(t('Invalid JSON: {error}', { error: e.message }), 'error')
      }
    }
    const r = await api.fs.write(file, text)
    if (!r.ok) return toast(r.error.message, 'error')
    setOrig(text)
    toast(t('Saved'))
    onSaved?.()
  }
  if (err) return <div className="notice error">{err}</div>
  return (
    <div className="editor">
      <div className="row">
        <span className="mono small grow ellipsis" title={file}>
          {file}
        </span>
        {extra}
        <button className="icon-btn sm" title={t('Reveal')} onClick={() => api.shell.reveal(file)}>
          <FolderOpen size={14} />
        </button>
        {onDeleted && (
          <button
            className="icon-btn sm"
            title={t('Move to Trash')}
            onClick={async () => {
              if (!confirm(t('Move {file} to the Trash?', { file }))) return
              const r = await api.fs.trash(file)
              if (!r.ok) return toast(r.error.message, 'error')
              onDeleted()
            }}
          >
            <Trash2 size={14} />
          </button>
        )}
        <button className="btn sm accent" disabled={text === null || text === orig} onClick={save}>
          <Save size={13} /> {t('Save')}
        </button>
      </div>
      <textarea
        className="textarea"
        spellCheck={false}
        value={text ?? t('Loading…')}
        disabled={text === null}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 's') {
            e.preventDefault()
            save()
          }
        }}
      />
    </div>
  )
}

function NewFile({ roots, category, onCreate, onClose }: { roots: Record<Scope, string | null>; category: string; onCreate: (path: string) => void; onClose: () => void }) {
  const [scope, setScope] = useState<Scope>(roots.workspace ? 'workspace' : 'global')
  const [name, setName] = useState('')
  const t = useT()
  const tpl = TEMPLATES[category]
  const clean = name.trim().replace(/[^\w.-]+/g, '-')
  const target = clean && roots[scope] ? `${roots[scope]}/${tpl.path.replace('NAME', clean)}` : ''
  const create = async () => {
    const exists = await api.fs.read(target)
    if (exists.ok) return toast(t('A file with that name already exists'), 'warning')
    const r = await api.fs.write(target, tpl.body(clean))
    if (!r.ok) return toast(r.error.message, 'error')
    onCreate(target)
  }
  return (
    <Modal
      title={t('New {kind}', { kind: t(tpl.label).toLowerCase() })}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button className="btn accent" disabled={!target} onClick={create}>
            {t('Create')}
          </button>
        </>
      }
    >
      <div className="col">
        <Seg
          value={scope}
          onChange={setScope}
          options={[...(roots.workspace ? [{ value: 'workspace' as Scope, label: t('This workspace') }] : []), { value: 'global' as Scope, label: t('Global (~/.kiro)') }]}
        />
        <input className="input" autoFocus placeholder={t('name')} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && target && create()} />
        {target && <div className="mono small muted">{target}</div>}
      </div>
    </Modal>
  )
}

const CATEGORY_LABELS: Record<string, string> = {
  steering: tk('Steering'),
  skills: tk('Skills'),
  hooks: tk('Hooks'),
  prompts: tk('Prompts'),
  agents: tk('Agents'),
  specs: tk('Specs'),
  powers: tk('Powers'),
  workflows: tk('Workflows'),
  settings: tk('Settings'),
  'workspace-roots': tk('Workspace permissions')
}

/** Two-pane browser over ~/.kiro and <workspace>/.kiro for the given categories. */
export function KiroFiles({ categories, extraFiles = [], renderExtra }: { categories: string[]; extraFiles?: { path: string; label: string }[]; renderExtra?: (f: string) => React.ReactNode }) {
  const t = useT()
  const cwd = useStore((s) => s.activeCwd)
  const tree = useAsync(() => api.fs.kiroTree(cwd), [cwd])
  const [sel, setSel] = useState<string | null>(null)
  const [creating, setCreating] = useState<string | null>(null)
  const groups = useMemo(() => {
    const out: { label: string; scope: Scope; files: KiroFile[] }[] = []
    const add = (scope: Scope, tree: any) => {
      if (!tree) return
      for (const c of categories) {
        const files = tree.files.filter((f: KiroFile) => f.category === c)
        out.push({ label: `${t(CATEGORY_LABELS[c] || c)} · ${scope === 'global' ? t('global') : t('workspace')}`, scope, files })
      }
    }
    add('workspace', tree.data?.workspace)
    add('global', tree.data?.global)
    return out
  }, [tree.data, categories, t])
  const roots = { global: tree.data?.global.root || null, workspace: tree.data?.workspace?.root || null }
  return (
    <Loading state={tree}>
      <div className="row" style={{ marginBottom: 10 }}>
        {categories
          .filter((c) => TEMPLATES[c])
          .map((c) => (
            <button key={c} className="btn sm" onClick={() => setCreating(c)}>
              <FilePlus size={13} /> {t('New {kind}', { kind: t(TEMPLATES[c].label).toLowerCase() })}
            </button>
          ))}
        <span className="spacer" />
        <ReloadBtn onClick={tree.reload} loading={tree.loading} />
      </div>
      <div className="files">
        <div className="file-list">
          {extraFiles.map((f) => (
            <div key={f.path} className={`file-item ${sel === f.path ? 'sel' : ''}`} onClick={() => setSel(f.path)} title={f.path}>
              <span className="ellipsis">{f.label}</span>
            </div>
          ))}
          {groups.every((g) => g.files.length === 0) && extraFiles.length === 0 && <div className="file-item muted">{t('No files yet. Create one above.')}</div>}
          {groups.filter((g) => g.files.length > 0).map((g) => (
            <div key={g.label}>
              <div className="menu-group">{g.label}</div>
              {g.files.map((f) => (
                <div key={f.path} className={`file-item ${sel === f.path ? 'sel' : ''}`} onClick={() => setSel(f.path)} title={f.path}>
                  <span className="ellipsis">{f.rel.split('/').slice(1).join('/')}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
        {sel ? (
          <FileEditor
            file={sel}
            extra={renderExtra?.(sel)}
            onSaved={tree.reload}
            onDeleted={() => {
              setSel(null)
              tree.reload()
            }}
          />
        ) : (
          <div className="editor muted" style={{ alignItems: 'center', justifyContent: 'center' }}>
            {t('Select a file to edit')}
          </div>
        )}
      </div>
      {creating && (
        <NewFile
          roots={roots}
          category={creating}
          onClose={() => setCreating(null)}
          onCreate={(p) => {
            setCreating(null)
            tree.reload()
            setSel(p)
          }}
        />
      )}
    </Loading>
  )
}

export function FilesTab() {
  const t = useT()
  const cwd = useStore((s) => s.activeCwd)
  return (
    <Section title={t('Steering, skills, hooks & prompts')} lead={t('Project files live in .kiro/ of the current workspace; global files in ~/.kiro/. Kiro picks up changes in new sessions.')}>
      <KiroFiles
        categories={['steering', 'skills', 'hooks', 'prompts', 'specs', 'powers', 'workflows']}
        extraFiles={cwd ? [{ path: `${cwd}/AGENTS.md`, label: t('AGENTS.md (workspace)') }] : []}
      />
    </Section>
  )
}

export function AgentsTab() {
  const t = useT()
  const cwd = useStore((s) => s.activeCwd)
  const list = useAsync(() => cli(['agent', 'list'], cwd || undefined), [cwd])
  const [aiName, setAiName] = useState('')
  const [validation, setValidation] = useState<string | null>(null)
  const agentName = (f: string) => f.split('/').pop()!.replace(/\.(json|md)$/, '')
  return (
    <Section
      title={t('Custom agents')}
      lead={t("Agents appear as modes in the chat's agent picker. JSON or Markdown with front matter.")}
      actions={<ReloadBtn onClick={list.reload} loading={list.loading} />}
    >
      <Loading state={list}>
        <pre className="out" style={{ marginBottom: 12 }}>
          {list.data?.trim() || t('No agents reported.')}
        </pre>
      </Loading>
      <div className="row wrap" style={{ marginBottom: 14 }}>
        <input className="input" style={{ maxWidth: 240 }} placeholder={t('agent name')} value={aiName} onChange={(e) => setAiName(e.target.value)} />
        <button className="btn" disabled={!aiName.trim()} onClick={() => openTerminal(['agent', 'create', aiName.trim()], cwd || '', `agent create ${aiName}`)}>
          <Sparkles size={13} /> {t('Create with AI')}
        </button>
        <button
          className="btn"
          onClick={async () => {
            if (!confirm(t('Migrate legacy profiles to agents? This can overwrite existing agents with the same names.'))) return
            await runAction(['agent', 'migrate'], cwd || undefined)
            list.reload()
          }}
        >
          {t('Migrate profiles')}
        </button>
      </div>
      <KiroFiles
        categories={['agents']}
        renderExtra={(f) =>
          /\/agents\//.test(f) ? (
            <>
              <button
                className="btn sm"
                title="kiro-cli agent validate"
                onClick={async () => {
                  const r = await api.cli.run(['agent', 'validate', '--path', f], cwd || undefined)
                  setValidation(r.ok ? (r.result.stdout + r.result.stderr).trim() || (r.result.code === 0 ? t('Valid') : t('Invalid')) : r.error.message)
                }}
              >
                <CheckCircle2 size={13} /> {t('Validate')}
              </button>
              <button className="btn sm" onClick={() => runAction(['agent', 'set-default', agentName(f)], cwd || undefined, t('Default agent: {name}', { name: agentName(f) }))}>
                <Star size={13} /> {t('Set default')}
              </button>
            </>
          ) : null
        }
      />
      {validation !== null && (
        <Modal title={t('Validation')} onClose={() => setValidation(null)}>
          <pre className="out">{validation}</pre>
        </Modal>
      )}
    </Section>
  )
}

const PERMISSIONS_TEMPLATE = `# Kiro permission rules. Deny wins over ask, ask over allow.
# Capabilities: fs_read, fs_write, shell, web_fetch, web_search, mcp, subagent, all
rules:
  - capability: shell
    effect: allow
    match:
      - "npm test*"
      - "git status"
  - capability: fs_read
    effect: deny
    match:
      - "**/.env"
      - "**/*.pem"
# policies:
#   - approve-for-me
`

export function PermissionsTab() {
  const t = useT()
  const globalDir = useAsync(() => api.fs.globalDir(), [])
  const userFile = globalDir.data ? `${globalDir.data}/settings/permissions.yaml` : null
  const [seeded, setSeeded] = useState(0)
  return (
    <Section
      title={t('Permissions')}
      lead={t('Capability rules in permissions.yaml. User rules apply everywhere; workspace rules live under ~/.kiro/workspace-roots/ so a cloned repository cannot add them.')}
    >
      {userFile && (
        <div className="row" style={{ marginBottom: 10 }}>
          <button
            className="btn sm"
            onClick={async () => {
              const r = await api.fs.read(userFile)
              if (r.ok && r.result.trim()) return toast(t('permissions.yaml already has content'), 'warning')
              await api.fs.write(userFile, PERMISSIONS_TEMPLATE)
              setSeeded((x) => x + 1)
            }}
          >
            <FilePlus size={13} /> {t('Start from an example')}
          </button>
          <button className="btn sm" onClick={() => api.shell.openExternal('https://kiro.dev/docs/permissions/')}>
            {t('Rule reference')}
          </button>
        </div>
      )}
      <KiroFiles key={seeded} categories={['workspace-roots', 'settings']} extraFiles={userFile ? [{ path: userFile, label: t('permissions.yaml (user)') }] : []} />
    </Section>
  )
}
