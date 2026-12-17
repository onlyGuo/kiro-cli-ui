import { Activity, FileUp, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Field, Modal, Seg, Switch } from '../../components/ui'
import { api, cli } from '../../lib/api'
import { toast, useStore } from '../../lib/store'
import { Loading, ReloadBtn, Section, parseJson, runAction, useAsync } from './common'
import { useT } from '../../lib/i18n'

type Scope = 'global' | 'workspace'

interface ServerRow {
  name: string
  scope: Scope
  file: string
  cfg: any
}

async function readServers(globalDir: string, cwd: string | null): Promise<{ rows: ServerRow[]; files: Record<Scope, string | null>; idp: any }> {
  const files: Record<Scope, string | null> = {
    global: `${globalDir}/settings/mcp.json`,
    workspace: cwd ? `${cwd}/.kiro/settings/mcp.json` : null
  }
  const rows: ServerRow[] = []
  let idp: any = null
  for (const scope of ['global', 'workspace'] as Scope[]) {
    const f = files[scope]
    if (!f) continue
    const r = await api.fs.read(f)
    if (!r.ok) continue
    const json = parseJson(r.result) || {}
    if (scope === 'global') idp = json.identityProvider || null
    for (const [name, cfg] of Object.entries(json.mcpServers || {})) rows.push({ name, scope, file: f, cfg })
  }
  return { rows, files, idp }
}

function AddServer({ cwd, onDone }: { cwd: string | null; onDone: () => void }) {
  const t = useT()
  const [kind, setKind] = useState<'stdio' | 'http'>('stdio')
  const [scope, setScope] = useState<Scope>(cwd ? 'workspace' : 'global')
  const [f, setF] = useState({ name: '', command: '', args: '', url: '', env: '', timeout: '', oauthMode: 'browser', clientId: '', issuer: '' })
  const [disabled, setDisabled] = useState(false)
  const [busy, setBusy] = useState(false)
  const up = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value })
  const submit = async () => {
    const args = ['mcp', 'add', '--name', f.name.trim(), '--scope', scope, '--force']
    if (kind === 'stdio') {
      args.push('--command', f.command.trim())
      if (f.args.trim()) args.push('--args', JSON.stringify(f.args.trim().split(/\s+/)))
    } else {
      args.push('--url', f.url.trim())
      if (f.oauthMode !== 'browser') args.push('--oauth-mode', f.oauthMode)
      if (f.clientId) args.push('--oauth-client-id', f.clientId)
      if (f.issuer) args.push('--oauth-issuer', f.issuer)
    }
    if (f.env.trim()) args.push('--env', f.env.trim())
    if (f.timeout.trim()) args.push('--timeout', f.timeout.trim())
    if (disabled) args.push('--disabled')
    setBusy(true)
    const ok = await runAction(args, scope === 'workspace' ? cwd! : undefined, t('Added {name}', { name: f.name }))
    setBusy(false)
    if (ok !== null) onDone()
  }
  const valid = f.name.trim() && (kind === 'stdio' ? f.command.trim() : /^https?:\/\//.test(f.url.trim()))
  return (
    <div className="col">
      <div className="row">
        <Seg value={kind} onChange={setKind} options={[{ value: 'stdio', label: t('Local (stdio)') }, { value: 'http', label: t('Remote (HTTP)') }]} />
        <Seg value={scope} onChange={setScope} options={[...(cwd ? [{ value: 'workspace' as Scope, label: t('This workspace') }] : []), { value: 'global' as Scope, label: t('Global') }]} />
      </div>
      <label className="label">{t('Name')}</label>
      <input className="input" value={f.name} onChange={up('name')} placeholder="github" />
      {kind === 'stdio' ? (
        <>
          <label className="label">{t('Command')}</label>
          <input className="input mono" value={f.command} onChange={up('command')} placeholder="npx" />
          <label className="label">{t('Arguments (space separated)')}</label>
          <input className="input mono" value={f.args} onChange={up('args')} placeholder="-y @modelcontextprotocol/server-github" />
        </>
      ) : (
        <>
          <label className="label">URL</label>
          <input className="input mono" value={f.url} onChange={up('url')} placeholder="https://mcp.example.com/mcp" />
          <label className="label">{t('OAuth mode')}</label>
          <select className="select" value={f.oauthMode} onChange={up('oauthMode')}>
            <option value="browser">{t('browser (default)')}</option>
            <option value="enterprise">{t('enterprise (organization sign-in)')}</option>
            <option value="auto">auto</option>
            <option value="client-credentials">{t('client-credentials (service client)')}</option>
          </select>
          <div className="row">
            <input className="input mono" value={f.clientId} onChange={up('clientId')} placeholder={t('OAuth client ID (optional)')} />
            <input className="input mono" value={f.issuer} onChange={up('issuer')} placeholder={t('OAuth issuer URL (optional)')} />
          </div>
        </>
      )}
      <label className="label">{t('Environment (KEY=value,KEY2=value)')}</label>
      <input className="input mono" value={f.env} onChange={up('env')} placeholder="GITHUB_TOKEN=${env:GITHUB_TOKEN}" />
      <div className="row">
        <input className="input mono" style={{ width: 200 }} value={f.timeout} onChange={up('timeout')} placeholder={t('Launch timeout (ms)')} />
        <span className="small muted">{t('Add disabled')}</span>
        <Switch on={disabled} onChange={setDisabled} />
      </div>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn accent" disabled={!valid || busy} onClick={submit}>
          {t('Add server')}
        </button>
      </div>
    </div>
  )
}

function IdpPanel({ idp, reload }: { idp: any; reload: () => void }) {
  const t = useT()
  const [issuer, setIssuer] = useState('')
  const [clientId, setClientId] = useState('')
  const [name, setName] = useState('')
  return (
    <div className="panel" style={{ padding: 14 }}>
      {idp ? (
        <div className="row">
          <div className="grow small">
            <div>
              <b>{idp.name || idp.issuer}</b>
            </div>
            <div className="mono muted">
              {idp.issuer} · {idp.clientId}
            </div>
          </div>
          <button
            className="btn sm danger"
            onClick={async () => {
              if (!confirm(t('Remove the organization sign-in? Servers in enterprise mode will fail until it is set up again.'))) return
              await runAction(['mcp', 'idp', 'remove'])
              reload()
            }}
          >
            {t('Remove')}
          </button>
        </div>
      ) : (
        <div className="col">
          <div className="small muted">{t('Used by HTTP servers with OAuth mode enterprise or auto. Sign in from the MCP panel of a chat afterwards.')}</div>
          <div className="row wrap">
            <input className="input mono" style={{ flex: 2, minWidth: 220 }} placeholder={t('Issuer URL')} value={issuer} onChange={(e) => setIssuer(e.target.value)} />
            <input className="input mono" style={{ flex: 1, minWidth: 160 }} placeholder={t('Client ID')} value={clientId} onChange={(e) => setClientId(e.target.value)} />
            <input className="input" style={{ flex: 1, minWidth: 120 }} placeholder={t('Display name')} value={name} onChange={(e) => setName(e.target.value)} />
            <button
              className="btn"
              disabled={!issuer || !clientId}
              onClick={async () => {
                await runAction(['mcp', 'idp', 'setup', '--issuer', issuer, '--client-id', clientId, ...(name ? ['--name', name] : [])])
                reload()
              }}
            >
              {t('Set up')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export function McpTab() {
  const t = useT()
  const cwd = useStore((s) => s.activeCwd)
  const data = useAsync(async () => readServers(await api.fs.globalDir(), cwd), [cwd])
  const [adding, setAdding] = useState(false)
  const [status, setStatus] = useState<{ name: string; out: string } | null>(null)

  const toggle = async (r: ServerRow, enabled: boolean) => {
    const read = await api.fs.read(r.file)
    if (!read.ok) return toast(read.error.message, 'error')
    const json = parseJson(read.result)
    if (!json?.mcpServers?.[r.name]) return toast(t('Server not found in file'), 'error')
    if (enabled) delete json.mcpServers[r.name].disabled
    else json.mcpServers[r.name].disabled = true
    const w = await api.fs.write(r.file, JSON.stringify(json, null, 2) + '\n')
    if (!w.ok) toast(w.error.message, 'error')
    data.reload()
  }

  return (
    <Section
      title={t('MCP servers')}
      lead={t('Servers configured for kiro-cli. Changes apply to sessions started afterwards; live status of a chat is in its MCP panel.')}
      actions={
        <div className="row">
          <ReloadBtn onClick={data.reload} loading={data.loading} />
          <button
            className="btn"
            onClick={async () => {
              const f = await api.dialog.pickFile([{ name: 'JSON', extensions: ['json'] }])
              if (!f) return
              const scope = cwd && confirm(t('Import into this workspace? Cancel imports globally.')) ? 'workspace' : 'global'
              await runAction(['mcp', 'import', '--file', f, scope], scope === 'workspace' ? cwd! : undefined, t('Imported'))
              data.reload()
            }}
          >
            <FileUp size={14} /> {t('Import')}
          </button>
          <button className="btn accent" onClick={() => setAdding(true)}>
            <Plus size={14} /> {t('Add server')}
          </button>
        </div>
      }
    >
      <Loading state={data}>
        <div className="panel" style={{ padding: 0 }}>
          <table className="table">
            <thead>
              <tr>
                <th>{t('Server')}</th>
                <th>{t('Scope')}</th>
                <th>{t('Launch')}</th>
                <th>{t('Enabled')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.data?.rows.length === 0 && (
                <tr>
                  <td colSpan={5} className="muted">
                    {t('No MCP servers configured.')}
                  </td>
                </tr>
              )}
              {data.data?.rows.map((r) => (
                <tr key={r.scope + r.name}>
                  <td>
                    <b style={{ fontWeight: 500 }}>{r.name}</b>
                    {r.cfg.oauth?.mode && <span className="pill" style={{ marginLeft: 6 }}>oauth: {r.cfg.oauth.mode}</span>}
                  </td>
                  <td>
                    <span className="pill">{r.scope === 'global' ? t('global') : t('workspace')}</span>
                  </td>
                  <td className="mono small ellipsis" style={{ maxWidth: 280 }} title={r.cfg.url || [r.cfg.command, ...(r.cfg.args || [])].join(' ')}>
                    {r.cfg.url || [r.cfg.command, ...(r.cfg.args || [])].join(' ')}
                  </td>
                  <td>
                    <Switch on={!r.cfg.disabled} onChange={(v) => toggle(r, v)} />
                  </td>
                  <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                    <button
                      className="icon-btn sm"
                      title={t('Status')}
                      onClick={async () => {
                        const out = await cli(['mcp', 'status', '--name', r.name], cwd || undefined).catch((e) => e.message)
                        setStatus({ name: r.name, out })
                      }}
                    >
                      <Activity size={13} />
                    </button>
                    <button
                      className="icon-btn sm"
                      title={t('Remove')}
                      onClick={async () => {
                        if (!confirm(t('Remove MCP server "{name}" ({scope})?', { name: r.name, scope: r.scope }))) return
                        await runAction(['mcp', 'remove', '--name', r.name, '--scope', r.scope], r.scope === 'workspace' ? cwd! : undefined, t('Removed {name}', { name: r.name }))
                        data.reload()
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Field label={t('Configuration files')} desc={[data.data?.files.global, data.data?.files.workspace].filter(Boolean).join(' · ')}>
          <span />
        </Field>
        <h3>{t('Organization sign-in')}</h3>
        <IdpPanel idp={data.data?.idp} reload={data.reload} />
      </Loading>
      {adding && (
        <Modal title={t('Add MCP server')} onClose={() => setAdding(false)} width={560}>
          <AddServer
            cwd={cwd}
            onDone={() => {
              setAdding(false)
              data.reload()
            }}
          />
        </Modal>
      )}
      {status && (
        <Modal title={t('Status: {name}', { name: status.name })} onClose={() => setStatus(null)}>
          <pre className="out">{status.out}</pre>
        </Modal>
      )}
    </Section>
  )
}
