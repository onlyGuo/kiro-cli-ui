import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Spinner } from '../../components/ui'
import { cli } from '../../lib/api'
import { toast } from '../../lib/store'
import { t } from '../../lib/i18n'

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ loading: boolean; data?: T; error?: string }>({ loading: true })
  const reload = useCallback(() => {
    setState((s) => ({ ...s, loading: true }))
    fn()
      .then((data) => setState({ loading: false, data }))
      .catch((e) => setState({ loading: false, error: e.message }))
  }, deps) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    reload()
  }, [reload])
  return { ...state, reload }
}

export function parseJson(s: string): any {
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}

/** Run a CLI command for a button, with toast feedback. */
export async function runAction(args: string[], cwd?: string, okText?: string): Promise<string | null> {
  try {
    const out = await cli(args, cwd)
    toast(okText || out.trim().split('\n')[0] || t('Done'))
    return out
  } catch (e: any) {
    toast(e.message, 'error')
    return null
  }
}

export function Section({ title, lead, actions, children }: { title: string; lead?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="section">
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <div className="grow">
          <h2>{title}</h2>
          {lead && <p className="lead">{lead}</p>}
        </div>
        {actions}
      </div>
      {children}
    </div>
  )
}

export function Loading({ state, children }: { state: { loading: boolean; error?: string }; children: ReactNode }) {
  if (state.error) return <div className="notice error">{state.error}</div>
  if (state.loading && !children) return <Spinner />
  return <>{children}</>
}

export function ReloadBtn({ onClick, loading }: { onClick: () => void; loading?: boolean }) {
  return (
    <button className="icon-btn" onClick={onClick} title={t('Refresh')}>
      {loading ? <Spinner size={14} /> : <RefreshCw size={15} />}
    </button>
  )
}
