import { Bug, Download, FileSearch, History, Link2 } from 'lucide-react'
import { useState } from 'react'
import { Smart } from '../../components/Smart'
import { Field, Spinner } from '../../components/ui'
import { api, cli } from '../../lib/api'
import { set, toast, useStore } from '../../lib/store'
import { Section, parseJson, runAction } from './common'
import { useT } from '../../lib/i18n'

function Output({ title, run }: { title: string; run: () => Promise<string> }) {
  const t = useT()
  const [state, setState] = useState<{ loading?: boolean; out?: string }>({})
  return (
    <div style={{ marginBottom: 12 }}>
      <div className="row">
        <b className="grow" style={{ fontWeight: 500 }}>
          {title}
        </b>
        <button
          className="btn sm"
          onClick={async () => {
            setState({ loading: true })
            setState({ out: await run().catch((e) => e.message) })
          }}
        >
          {state.loading ? <Spinner size={12} /> : t('Run')}
        </button>
      </div>
      {state.out !== undefined && (parseJson(state.out) ? <div className="panel" style={{ padding: 12, marginTop: 8 }}><Smart v={parseJson(state.out)} /></div> : <pre className="out" style={{ marginTop: 8 }}>{state.out}</pre>)}
    </div>
  )
}

export function DiagnosticsTab() {
  const t = useT()
  const cliInfo = useStore((s) => s.cli)
  const [routerOut, setRouterOut] = useState<string | null>(null)
  return (
    <Section title={t('Diagnostics & updates')} lead={t('Version, update, troubleshooting and system integrations.')}>
      <div className="panel">
        <Field label={t('Installed version')} desc={cliInfo?.path || t('not found')}>
          <span className="mono">{cliInfo?.version || '—'}</span>
          <button className="btn sm" onClick={async () => set({ cli: await api.cli.info() })}>
            {t('Recheck')}
          </button>
        </Field>
        <Field label={t('Updates')} desc={t('kiro-cli update downloads and installs the latest release.')}>
          <button className="btn sm" onClick={() => runAction(['update', '--check'])}>
            {t('Check')}
          </button>
          <button
            className="btn sm accent"
            onClick={async () => {
              if (!confirm(t('Install the latest Kiro CLI now? Running sessions keep the old binary until restarted.'))) return
              toast(t('Updating kiro-cli…'))
              await runAction(['update'])
              set({ cli: await api.cli.info() })
            }}
          >
            <Download size={13} /> {t('Update')}
          </button>
        </Field>
        <Field label={t('Report an issue')} desc={t('Opens a GitHub issue form that includes the diagnostic report (credentials are redacted).')}>
          <button className="btn sm" onClick={() => runAction(['issue'])}>
            <Bug size={13} /> {t('New issue')}
          </button>
        </Field>
        <Field label={t('Logs')} desc={t('kiro-chat.log in $TMPDIR/kiro-log on macOS, $XDG_RUNTIME_DIR/kiro-log on Linux. The agent output of each chat is under its ⋯ menu.')}>
          <span />
        </Field>
      </div>
      <h3>{t('Reports')}</h3>
      <Output title={t('System diagnostic')} run={() => cli(['diagnostic', '--format', 'json-pretty'])} />
      <Output title={t('Changelog (current version)')} run={() => cli(['version', '--changelog'])} />
      <Output title={t('Changelog (all versions)')} run={() => cli(['version', '--changelog=all'])} />
      <h3>{t('Integrations')}</h3>
      <div className="panel">
        <Field label={t('kiro command router')} desc={t('Routes the `kiro` command to the CLI or the IDE.')}>
          <button
            className="btn sm"
            onClick={async () => setRouterOut(await cli(['integrations', 'status', 'kiro-command-router']).catch((e) => e.message))}
          >
            <FileSearch size={13} /> {t('Status')}
          </button>
          <button className="btn sm" onClick={() => runAction(['integrations', 'install', 'kiro-command-router'])}>
            <Link2 size={13} /> {t('Install')}
          </button>
          <button className="btn sm" onClick={() => runAction(['integrations', 'reinstall', 'kiro-command-router'])}>
            <History size={13} /> {t('Reinstall')}
          </button>
          <button className="btn sm danger" onClick={() => confirm(t('Uninstall the kiro command router?')) && runAction(['integrations', 'uninstall', 'kiro-command-router'])}>
            {t('Uninstall')}
          </button>
        </Field>
      </div>
      {routerOut && <pre className="out">{routerOut}</pre>}
    </Section>
  )
}
