import { ArrowLeft, Bot, BookOpen, Cpu, Plug, Settings2, ShieldCheck, SlidersHorizontal, Stethoscope, UserRound } from 'lucide-react'
import { set, useStore } from '../lib/store'
import { AccountTab, CliSettingsTab, GeneralTab, ModelsTab } from './settings/basic'
import { DiagnosticsTab } from './settings/diagnostics'
import { AgentsTab, FilesTab, PermissionsTab } from './settings/files'
import { McpTab } from './settings/mcp'
import { tk, useT } from '../lib/i18n'

const TABS = [
  { id: 'general', label: tk('General'), icon: Settings2, view: GeneralTab },
  { id: 'account', label: tk('Account'), icon: UserRound, view: AccountTab },
  { id: 'models', label: tk('Models'), icon: Cpu, view: ModelsTab },
  { id: 'cli', label: tk('CLI settings'), icon: SlidersHorizontal, view: CliSettingsTab },
  { id: 'mcp', label: tk('MCP servers'), icon: Plug, view: McpTab },
  { id: 'agents', label: tk('Agents'), icon: Bot, view: AgentsTab },
  { id: 'files', label: tk('Steering & skills'), icon: BookOpen, view: FilesTab },
  { id: 'permissions', label: tk('Permissions'), icon: ShieldCheck, view: PermissionsTab },
  { id: 'diagnostics', label: tk('Diagnostics'), icon: Stethoscope, view: DiagnosticsTab }
]

export function SettingsView() {
  const t = useT()
  const tab = useStore((s) => s.settingsTab)
  const cwd = useStore((s) => s.activeCwd)
  const active = TABS.find((x) => x.id === tab) || TABS[0]
  const View = active.view
  return (
    <div className="chat">
      <div className="header drag">
        <button className="icon-btn" onClick={() => set({ view: 'chat' })} title={t('Back to chat')}>
          <ArrowLeft size={16} />
        </button>
        <div className="header-title">{t('Settings')}</div>
        <div className="header-sub grow">{cwd ? t('Workspace: {path}', { path: cwd }) : t('No workspace selected: workspace files are hidden')}</div>
      </div>
      <div className="settings">
        <nav className="settings-nav">
          {TABS.map((tab) => (
            <button key={tab.id} className={`nav-item ${tab.id === active.id ? 'active' : ''}`} onClick={() => set({ settingsTab: tab.id })}>
              <tab.icon size={15} /> {t(tab.label)}
            </button>
          ))}
        </nav>
        <div className="settings-body">
          <View key={`${active.id}:${cwd}`} />
        </div>
      </div>
    </div>
  )
}
