import { FileText, RefreshCw } from 'lucide-react';
import { GithubIcon } from '../icons/BrandIcons';
import DropdownSelect from '../DropdownSelect';
import { Settings as SettingsType } from '../../Models/types';
import { sendMessageToBackend } from '../../Utils/MessageUtils';
import Button from '../Button';
import { useAppState } from '../../Context/AppStateContext';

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
    <>
      {/* Advanced Settings */}
      <div className="p-4 bg-base-300 rounded-lg shadow-md border border-custom">
        <h2 className="text-xl font-semibold mb-4">Updates and recording engine</h2>
        <div className="bg-base-200 p-4 rounded-lg space-y-4 border border-custom">
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <div className="flex flex-col">
                <div className="mb-1">
                  <span className="text-base-content">Update channel</span>
                </div>
                <div className="flex items-center gap-3">
                  <div className="w-40">
                    <DropdownSelect
                      ariaLabel="Update channel"
                      size="sm"
                      items={[
                        { value: 'stable', label: 'Stable' },
                        { value: 'beta', label: 'Beta' },
                      ]}
                      value={settings.receiveBetaUpdates ? 'beta' : 'stable'}
                      onChange={(val) => updateSettings({ receiveBetaUpdates: val === 'beta' })}
                    />
                  </div>
                  <Button
                    variant="primary"
                    size="sm"
                    className="gap-2"
                    onClick={() => checkForUpdates()}
                    loading={appState.isCheckingForUpdates}
                  >
                    {!appState.isCheckingForUpdates && <RefreshCw size={16} className="shrink-0" />}
                    <span className="inline-block">Check for Updates</span>
                  </Button>
                </div>
              </div>
            </div>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                name="autoInstallUpdates"
                checked={settings.autoInstallUpdates}
                onChange={(e) => updateSettings({ autoInstallUpdates: e.target.checked })}
                className="checkbox checkbox-primary checkbox-sm mt-0.5"
              />
              <span className="flex flex-col cursor-pointer">
                <span>Install updates automatically</span>
                <span className="text-sm text-base-content/70">
                  ScreenLoop checks for updates every hour. With this on, it installs them and
                  restarts in the tray; footage in the replay buffer that was not saved is lost.
                </span>
              </span>
            </label>
            <div className="flex items-center">
              <Button
                variant="primary"
                size="sm"
                className="w-40"
                onClick={() => openReleaseNotesModal(null)}
              >
                <GithubIcon size={16} aria-hidden="true" />
                <span className="inline-block">View Release Notes</span>
              </Button>
            </div>
          </div>

          {/* Recording engine (OBS) Selection */}
          <div className="flex items-center justify-between">
            <div className="flex flex-col">
              <div className="mb-1">
                <span className="text-base-content">Recording engine (OBS)</span>
              </div>
              <div className="w-40">
                <DropdownSelect
                  ariaLabel="OBS version"
                  size="sm"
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
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Version */}
      <div className="text-center mt-4 text-sm text-gray-500">
        <div className="flex flex-col items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            onClick={() => sendMessageToBackend('OpenLogsLocation')}
          >
            <FileText className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span className="leading-none">Open log folder</span>
          </Button>
          <div>
            ScreenLoop{' '}
            {__APP_VERSION__ === '0.0.0-development' ? 'Developer Preview' : `v${__APP_VERSION__}`}
          </div>
        </div>
      </div>
    </>
  );
}
