import { LogIn, LogOut, Plus, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ComputerStatus, Prefs } from '../../../../shared/ipc'
import { Smart } from '../../components/Smart'
import { Field, Seg, Spinner, Switch } from '../../components/ui'
import { api, cli } from '../../lib/api'
import { openTerminal, set, toast, useStore } from '../../lib/store'
import { Loading, ReloadBtn, Section, parseJson, runAction, useAsync } from './common'
import { useT } from '../../lib/i18n'
import { SKINS } from '../../lib/skins'

async function savePrefs(patch: Partial<Prefs>) {
  set({ prefs: await api.prefs.set(patch) })
}


function ComputerUse() {
  const t = useT()
  const on = useStore((s) => !!s.prefs?.computerUse)
  const [status, setStatus] = useState<ComputerStatus | null>(null)
  const refresh = () => api.computer.status().then(setStatus)
  useEffect(() => {
    refresh()
    // Permissions change in System Settings; re-check when the user comes back.
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  if (status && !status.supported) return null
  const perm = (ok: boolean, kind: 'accessibility' | 'screen') =>
    ok ? (
      <span className="pill ok">
        <span className="dot" />
        {t('Allowed')}
      </span>
    ) : (
      <button className="btn sm" onClick={() => api.computer.request(kind).then(refresh)}>
        {t('Allow…')}
      </button>
    )
  return (
    <>
      <h3>{t('Computer use')}</h3>
      <div className="panel">
        <Field
          label={t('Let the agent see and operate this Mac')}
          desc={t('Adds screenshot, click, type, key and scroll tools to sessions. Each action asks for approval under your approval policy. Applies to sessions you start or open from now on.')}
        >
          <Switch
            on={on}
            onChange={async (v) => {
              await savePrefs({ computerUse: v })
              if (v) toast(t('Computer use is on for sessions you start or open from now on.'))
            }}
          />
        </Field>
        {on && status && (
          <>
            <Field label={t('Screen Recording')} desc={t('Needed for screenshots. macOS may ask you to restart Super Claude after allowing it.')}>
              {perm(status.screen === 'granted', 'screen')}
            </Field>
            <Field label={t('Accessibility')} desc={t('Needed to move the mouse, click and type.')}>
              {perm(status.accessibility, 'accessibility')}
            </Field>
          </>
        )}
      </div>
    </>
  )
}

export function GeneralTab() {
  const t = useT()
  const prefs = useStore((s) => s.prefs)!
  const cliInfo = useStore((s) => s.cli)
  const [path, setPath] = useState(prefs.cliPath || '')
  const recheck = async () => set({ cli: await api.cli.info() })
  return (
    <Section title={t('General')} lead={t('How Super Claude finds kiro-cli and how it looks.')}>
      <h3>{t('Language')}</h3>
      <div className="panel">
        <Field label={t('Interface language')} desc={t('Applies immediately. “System” follows your operating system language.')}>
          <Seg
            value={prefs.language}
            onChange={(v) => savePrefs({ language: v })}
            options={[
              { value: 'system', label: t('System') },
              { value: 'zh', label: '中文' },
              { value: 'en', label: 'English' }
            ]}
          />
        </Field>
      </div>
      <h3>Kiro CLI</h3>
      <div className="panel">
        <Field
          label={t('kiro-cli binary')}
          desc={cliInfo?.path ? `${cliInfo.path} · ${cliInfo.version || t('unknown version')}` : cliInfo?.error || t('Detecting…')}
        >
          <input className="input mono" style={{ width: 280 }} placeholder={t('Auto-detect from PATH')} value={path} onChange={(e) => setPath(e.target.value)} />
          <button
            className="btn sm"
            onClick={async () => {
              const p = await api.dialog.pickFile()
              if (p) setPath(p)
            }}
          >
            {t('Browse')}
          </button>
          <button
            className="btn sm accent"
            onClick={async () => {
              await savePrefs({ cliPath: path.trim() || null })
              await recheck()
              toast(t('Saved. New agent processes use this binary.'))
            }}
          >
            {t('Save')}
          </button>
        </Field>
        <Field label={t('Approval policy for new sessions')} desc={t('Requested as permission presets when a session opens. Your permissions.yaml deny rules still win.')}>
          <Seg
            value={prefs.approvalPreset}
            onChange={(v) => savePrefs({ approvalPreset: v })}
            options={[
              { value: 'ask', label: t('Ask') },
              { value: 'read', label: t('Read only') },
              { value: 'auto', label: t('Auto edit') },
              { value: 'full', label: t('Full access') }
            ]}
          />
        </Field>
        <Field label={t('Local command sandbox')} desc={t('Per-session sandbox for shell commands, when kiro-cli supports it. Default follows sandbox.json.')}>
          <Seg
            value={prefs.sandbox}
            onChange={(v) => savePrefs({ sandbox: v })}
            options={[
              { value: 'default', label: t('Default') },
              { value: 'on', label: t('On') },
              { value: 'off', label: t('Off') }
            ]}
          />
        </Field>
      </div>
      <ComputerUse />
      <h3>{t('Appearance')}</h3>
      <div className="panel">
        <div className="field" style={{ display: 'block' }}>
          <div className="field-label">{t('Skin')}</div>
          <div className="field-desc">{t('A complete look with its own colours, background, border and motion. Skins keep their own light or dark tone.')}</div>
          <div className="skin-grid">
            {SKINS.map((s) => (
              <button key={s.id} className={`skin-card ${prefs.skin === s.id ? 'on' : ''}`} onClick={() => savePrefs({ skin: s.id })}>
                <span className="skin-swatch" style={{ background: s.preview }} />
                <span className="skin-name">{t(s.name)}</span>
                <span className="skin-desc">{t(s.desc)}</span>
              </button>
            ))}
          </div>
        </div>
        {prefs.skin !== 'none' && (
          <Field label={t('Animate skin background')} desc={t('Falling leaves, petals, rain and code rain. Turn off to save battery.')}>
            <Switch on={prefs.skinMotion} onChange={(v) => savePrefs({ skinMotion: v })} />
          </Field>
        )}
        <Field label={t('Theme')} desc={prefs.skin !== 'none' ? t('The current skin sets its own tone. Choose “No skin” to use this.') : undefined}>
          <div style={prefs.skin !== 'none' ? { opacity: 0.45, pointerEvents: 'none' } : undefined}>
            <Seg
              value={prefs.theme}
              onChange={(v) => savePrefs({ theme: v })}
              options={[
                { value: 'system', label: t('System') },
                { value: 'light', label: t('Light') },
                { value: 'dark', label: t('Dark') }
              ]}
            />
          </div>
        </Field>
        <Field label={t('Font size')}>
          <Seg
            value={String(prefs.fontSize)}
            onChange={(v) => savePrefs({ fontSize: Number(v) })}
            options={['13', '14', '15', '16'].map((v) => ({ value: v, label: v }))}
          />
        </Field>
        <Field label={t('Show model thinking')}>
          <Switch on={prefs.showThoughts} onChange={(v) => savePrefs({ showThoughts: v })} />
        </Field>
        <Field label={t('Send message with')}>
          <Seg
            value={prefs.sendWith}
            onChange={(v) => savePrefs({ sendWith: v })}
            options={[
              { value: 'enter', label: t('Enter') },
              { value: 'mod-enter', label: '⌘/Ctrl + Enter' }
            ]}
          />
        </Field>
      </div>
    </Section>
  )
}

export function AccountTab() {
  const t = useT()
  const cwd = useStore((s) => s.activeCwd) || '~'
  const who = useAsync(async () => {
    try {
      const out = await cli(['whoami', '--format', 'json'])
      return { json: parseJson(out), text: out }
    } catch (e: any) {
      return { json: null, text: e.message, signedOut: true }
    }
  }, [])
  const [idp, setIdp] = useState('')
  const [region, setRegion] = useState('')
  const login = (args: string[], title = 'kiro-cli login') => openTerminal(['login', ...args], cwd === '~' ? '' : cwd, title)
  const signedOut = (who.data as any)?.signedOut
  return (
    <Section title={t('Account')} lead={t('Sign in, sign out and see who kiro-cli is using.')} actions={<ReloadBtn onClick={who.reload} loading={who.loading} />}>
      <div className="panel" style={{ padding: 16 }}>
        <Loading state={who}>
          {who.data?.json ? <Smart v={who.data.json} /> : <pre className="out">{who.data?.text}</pre>}
        </Loading>
      </div>
      <div className="row wrap">
        <button className="btn accent" onClick={() => login([])}>
          <LogIn size={14} /> {t('Sign in')}
        </button>
        <button className="btn" onClick={() => login(['--social', 'google'])}>
          Google
        </button>
        <button className="btn" onClick={() => login(['--social', 'github'])}>
          GitHub
        </button>
        <button className="btn" onClick={() => login(['--use-device-flow'], t('Device sign-in'))}>
          {t('Device code')}
        </button>
        {!signedOut && (
          <button
            className="btn danger"
            onClick={async () => {
              if (!confirm(t('Sign out of Kiro CLI on this machine? This affects all workspaces.'))) return
              await runAction(['logout'])
              who.reload()
            }}
          >
            <LogOut size={14} /> {t('Sign out')}
          </button>
        )}
      </div>
      <h3>{t('Organization sign-in (IAM Identity Center or work email)')}</h3>
      <div className="panel" style={{ padding: 14 }}>
        <div className="row wrap">
          <input className="input" style={{ flex: 2, minWidth: 240 }} placeholder={t('Start URL, Kiro start URL or work email')} value={idp} onChange={(e) => setIdp(e.target.value)} />
          <input className="input" style={{ flex: 1, minWidth: 120 }} placeholder={t('Region (e.g. us-east-1)')} value={region} onChange={(e) => setRegion(e.target.value)} />
          <button
            className="btn"
            disabled={!idp}
            onClick={() =>
              login(['--license', 'pro', '--identity-provider', idp, ...(region ? ['--region', region] : [])], t('Organization sign-in'))
            }
          >
            {t('Sign in')}
          </button>
          <button className="btn" disabled={!idp} onClick={() => login(['--use-device-flow', '--identity-provider', idp, ...(region ? ['--region', region] : [])], t('Organization sign-in'))}>
            {t('Device code')}
          </button>
        </div>
      </div>
      <p className="small muted">{t('Sign-in runs in the Terminal panel so you can follow the browser or device-code prompts. Reconnect chats afterwards.')}</p>
    </Section>
  )
}

export function ModelsTab() {
  const t = useT()
  const models = useAsync(async () => {
    const out = await cli(['chat', '--list-models', '--format', 'json'])
    return parseJson(out) ?? out
  }, [])
  const current = useAsync(() => cli(['settings', 'chat.defaultModel']).then((s) => s.trim()).catch(() => ''), [])
  const list: any[] = Array.isArray(models.data) ? models.data : Array.isArray((models.data as any)?.models) ? (models.data as any).models : []
  const idOf = (m: any) => m.id || m.modelId || m.model_id || m.name
  return (
    <Section
      title={t('Models')}
      lead={t('Models your account can use. The default applies to new sessions; change the model of a running chat from the composer.')}
      actions={<ReloadBtn onClick={models.reload} loading={models.loading} />}
    >
      <div className="small muted" style={{ marginBottom: 10 }}>
        {t('Default model:')} <b className="mono">{current.data || t('not set')}</b>
        {current.data && (
          <button
            className="btn sm ghost"
            onClick={async () => {
              await runAction(['settings', '--delete', 'chat.defaultModel'], undefined, t('Default model cleared'))
              current.reload()
            }}
          >
            {t('Clear')}
          </button>
        )}
      </div>
      <Loading state={models}>
        {list.length ? (
          <div className="panel" style={{ padding: 0 }}>
            <table className="table">
              <thead>
                <tr>
                  <th>{t('Model')}</th>
                  <th>{t('Details')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((m) => (
                  <tr key={idOf(m)}>
                    <td className="mono">{idOf(m)}</td>
                    <td className="small muted">{m.description || m.name || ''}</td>
                    <td style={{ textAlign: 'right' }}>
                      {current.data === idOf(m) ? (
                        <span className="pill accent">{t('default')}</span>
                      ) : (
                        <button
                          className="btn sm"
                          onClick={async () => {
                            await runAction(['settings', 'chat.defaultModel', idOf(m)], undefined, t('Default model: {id}', { id: idOf(m) }))
                            current.reload()
                          }}
                        >
                          {t('Make default')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <pre className="out">{typeof models.data === 'string' ? models.data : JSON.stringify(models.data, null, 2)}</pre>
        )}
      </Loading>
    </Section>
  )
}

interface SettingRow {
  key: string
  value?: unknown
  description?: string
  type?: string
}

function normalizeSettings(data: any): SettingRow[] {
  if (!data) return []
  if (Array.isArray(data)) return data.map((x) => ({ key: x.key || x.name, value: x.value ?? x.current ?? x.default, description: x.description, type: x.type }))
  if (Array.isArray(data.settings)) return normalizeSettings(data.settings)
  return Object.entries(data).map(([key, v]: any) =>
    v && typeof v === 'object' && !Array.isArray(v) && ('description' in v || 'value' in v || 'type' in v)
      ? { key, value: v.value ?? v.current, description: v.description, type: v.type }
      : { key, value: v }
  )
}

export function CliSettingsTab() {
  const t = useT()
  const all = useAsync(async () => {
    const [allOut, setOut] = await Promise.all([
      cli(['settings', 'list', '--all', '--format', 'json']).catch(() => ''),
      cli(['settings', 'list', '--format', 'json']).catch(() => '')
    ])
    const configured = normalizeSettings(parseJson(setOut))
    const available = normalizeSettings(parseJson(allOut))
    const map = new Map<string, SettingRow & { configured?: unknown; isSet: boolean }>()
    for (const a of available) map.set(a.key, { ...a, isSet: false })
    for (const c of configured) map.set(c.key, { ...(map.get(c.key) || { key: c.key }), configured: c.value, isSet: true })
    return { rows: [...map.values()].sort((a, b) => a.key.localeCompare(b.key)), raw: allOut || setOut }
  }, [])
  const [filter, setFilter] = useState('')
  const [edit, setEdit] = useState<Record<string, string>>({})
  const [newKey, setNewKey] = useState('')
  const [newVal, setNewVal] = useState('')
  const rows = (all.data?.rows || []).filter((r) => !filter || r.key.toLowerCase().includes(filter.toLowerCase()) || r.description?.toLowerCase().includes(filter.toLowerCase()))
  const saveOne = async (key: string, value: string) => {
    if ((await runAction(['settings', key, value], undefined, `${key} = ${value}`)) !== null) all.reload()
  }
  const show = (v: unknown) => (v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v))
  return (
    <Section title={t('Kiro CLI settings')} lead={t('Everything kiro-cli settings manages, stored in ~/.kiro/settings/cli.json.')} actions={<ReloadBtn onClick={all.reload} loading={all.loading} />}>
      <div className="row" style={{ marginBottom: 12 }}>
        <input className="input" placeholder={t('Filter settings')} value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <Loading state={all}>
        {all.data && all.data.rows.length === 0 && <pre className="out">{all.data.raw || t('No settings reported.')}</pre>}
        {rows.length > 0 && (
          <div className="panel" style={{ padding: 0 }}>
            <table className="table">
              <tbody>
                {rows.map((r) => {
                  const cur = edit[r.key] ?? show(r.isSet ? r.configured : '')
                  const dirty = edit[r.key] !== undefined && edit[r.key] !== show(r.configured)
                  const bool = r.type === 'boolean' || typeof r.value === 'boolean' || typeof r.configured === 'boolean'
                  return (
                    <tr key={r.key}>
                      <td style={{ width: '45%' }}>
                        <div className="mono small">{r.key}</div>
                        {r.description && <div className="small muted">{r.description}</div>}
                      </td>
                      <td>
                        {bool ? (
                          <Switch on={String(r.isSet ? r.configured : r.value) === 'true'} onChange={(v) => saveOne(r.key, String(v))} />
                        ) : (
                          <div className="row">
                            <input
                              className="input mono"
                              value={cur}
                              placeholder={r.value !== undefined && !r.isSet ? t('default: {value}', { value: show(r.value) }) : ''}
                              onChange={(e) => setEdit({ ...edit, [r.key]: e.target.value })}
                              onKeyDown={(e) => e.key === 'Enter' && dirty && saveOne(r.key, cur)}
                            />
                            {dirty && (
                              <button className="btn sm accent" onClick={() => saveOne(r.key, cur)}>
                                {t('Save')}
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                      <td style={{ width: 40 }}>
                        {r.isSet && (
                          <button
                            className="icon-btn sm"
                            title={t('Reset to default')}
                            onClick={async () => {
                              await runAction(['settings', '--delete', r.key], undefined, t('{key} reset', { key: r.key }))
                              setEdit((e) => {
                                const n = { ...e }
                                delete n[r.key]
                                return n
                              })
                              all.reload()
                            }}
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Loading>
      <h3>{t('Set any key')}</h3>
      <div className="row">
        <input className="input mono" placeholder="chat.enableWorkflows" value={newKey} onChange={(e) => setNewKey(e.target.value)} />
        <input className="input mono" placeholder={t('value')} value={newVal} onChange={(e) => setNewVal(e.target.value)} />
        <button
          className="btn accent"
          disabled={!newKey}
          onClick={async () => {
            await saveOne(newKey.trim(), newVal)
            setNewKey('')
            setNewVal('')
          }}
        >
          <Plus size={14} /> {t('Set')}
        </button>
      </div>
      {all.loading && all.data && <Spinner />}
    </Section>
  )
}
