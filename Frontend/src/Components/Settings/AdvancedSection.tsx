import { FileText, RefreshCw } from 'lucide-react';
import { GithubIcon } from '../icons/BrandIcons';
import DropdownSelect from '../DropdownSelect';
import { Settings as SettingsType } from '../../Models/types';
import { sendMessageToBackend } from '../../Utils/MessageUtils';
import Button from '../Button';
import { useAppState } from '../../Context/AppStateContext';
import { SettingRow, SettingToggle } from './Rows';

interface AdvancedSectionProps {
  settings: SettingsType;
  updateSettings: (updates: Partial<SettingsType>) => void;
  openReleaseNotesModal: (version: string | null) => void;
  checkForUpdates: () => void;
}

export default function AdvancedSection({
  settings,
  updateSettings,
  openReleaseNotesModal,
  checkForUpdates,
}: AdvancedSectionProps) {
  const appState = useAppState();
  return (
    <section>
      <div className="setting-rows">
        <SettingRow
          label="Version"
          help={
            __APP_VERSION__ === '0.0.0-development' ? 'Developer Preview' : `v${__APP_VERSION__}`
          }
        >
          <div className="flex flex-wrap justify-end gap-3">
            <Button onClick={() => openReleaseNotesModal(null)}>
              <GithubIcon size={16} aria-hidden="true" />
              Release notes
            </Button>
            <Button onClick={() => checkForUpdates()} loading={appState.isCheckingForUpdates}>
              {!appState.isCheckingForUpdates && (
                <RefreshCw size={16} className="shrink-0" aria-hidden="true" />
              )}
              Check for updates
            </Button>
          </div>
        </SettingRow>
        <SettingToggle
          name="autoInstallUpdates"
          label="Install updates automatically"
          help="ScreenLoop checks for updates every hour. With this on, it installs them and restarts in the tray; footage in the replay buffer that was not saved is lost."
          checked={settings.autoInstallUpdates}
          onChange={(autoInstallUpdates) => updateSettings({ autoInstallUpdates })}
        />
        <SettingRow label="Update channel" help="Beta versions arrive earlier and are less tested.">
          <DropdownSelect
            ariaLabel="Update channel"
            items={[
              { value: 'stable', label: 'Stable' },
              { value: 'beta', label: 'Beta' },
            ]}
            value={settings.receiveBetaUpdates ? 'beta' : 'stable'}
            onChange={(val) => updateSettings({ receiveBetaUpdates: val === 'beta' })}
          />
        </SettingRow>
        <SettingRow
          label="Recording engine (OBS)"
          help="Automatic uses the newest version that is not a beta."
        >
          <DropdownSelect
            ariaLabel="Recording engine version"
            items={[
              { value: '', label: 'Automatic' },
              ...[...appState.availableOBSVersions]
                .sort((a, b) => {
                  return b.version.localeCompare(a.version, undefined, { numeric: true });
                })
                .map((v) => ({
                  value: v.version,
                  label: `${v.version}${v.isBeta ? ' (Beta)' : ''}`,
                })),
            ]}
            value={settings.selectedOBSVersion || ''}
            onChange={(val) => updateSettings({ selectedOBSVersion: val || null })}
          />
        </SettingRow>
        <SettingRow label="Logs" help="Useful when reporting a problem.">
          <div className="flex justify-end">
            <Button onClick={() => sendMessageToBackend('OpenLogsLocation')}>
              <FileText className="h-4 w-4 shrink-0" aria-hidden="true" />
              Open log folder
            </Button>
          </div>
        </SettingRow>
      </div>
    </section>
  );
}
