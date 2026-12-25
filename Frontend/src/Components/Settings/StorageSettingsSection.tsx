import { Settings as SettingsType } from '../../Models/types';
import { sendMessageToBackend } from '../../Utils/MessageUtils';
import { useAppState } from '../../Context/AppStateContext';
import Button from '../Button';
import { SettingRow, SettingWarning } from './Rows';
import { useDraftNumber } from './useDraftNumber';

interface StorageSettingsSectionProps {
  settings: SettingsType;
  updateSettings: (updates: Partial<SettingsType>) => void;
}

// Cleanup keeps 20% of the limit free (StorageService.STORAGE_LIMIT_HEADROOM_PERCENT).
const CLEANUP_START = 0.8;

export default function StorageSettingsSection({
  settings,
  updateSettings,
}: StorageSettingsSectionProps) {
  const {
    contentDriveTotalGb: driveGb,
    contentDriveFreeGb: freeGb,
    currentFolderSizeGb: usedGb,
  } = useAppState();
  const limit = useDraftNumber(
    settings.storageLimit,
    (storageLimit) => updateSettings({ storageLimit }),
    // Never below the saved limit: just focusing the field must not lower it.
    { min: 1, max: Math.max(driveGb > 0 ? Math.floor(driveGb) : 2000, settings.storageLimit) },
  );
  const cleanupGb = limit.current * CLEANUP_START;
  const overGb = usedGb - cleanupGb;
  const usedPercent = Math.min(100, (usedGb / limit.current) * 100);

  const folders = [
    { label: 'Media folder', path: settings.contentFolder, command: 'SetVideoLocation' },
    {
      label: 'Thumbnails and metadata folder',
      path: settings.cacheFolder,
      command: 'SetCacheLocation',
    },
  ];

  return (
    <section>
      <div className="setting-rows">
        <SettingRow
          label="Media folder size limit"
          help={`The oldest captures are deleted once the folder reaches 80% of the limit (${cleanupGb.toFixed(1)} GB). Favorites, imported files and manually added videos are kept.`}
        >
          <div className="flex items-center gap-3">
            <input
              {...limit.range}
              aria-label="Media folder size limit"
              className="range range-xs range-primary min-w-0 flex-1 [--range-fill:0]"
            />
            <input
              {...limit.number}
              aria-label="Media folder size limit in gigabytes"
              className="input w-24 text-right"
            />
            <span className="setting-unit">GB</span>
          </div>
        </SettingRow>
        <div className="pb-3">
          <div className="storage-usage">
            <div style={{ width: `${usedPercent}%` }} />
            <span style={{ left: `${CLEANUP_START * 100}%` }} title="Cleanup starts here" />
          </div>
          <div className="setting-help flex flex-wrap justify-between gap-x-6">
            <span>
              {usedGb.toFixed(1)} GB of {limit.current} GB used
            </span>
            <span>
              {driveGb > 0
                ? `Drive: ${freeGb.toFixed(1)} GB free of ${driveGb.toFixed(1)} GB`
                : 'Drive size unknown'}
            </span>
          </div>
          {overGb > 0 ? (
            <SettingWarning>
              The folder is {overGb.toFixed(1)} GB over the cleanup point. That much of your oldest
              captures is deleted at the next cleanup, after a recording or when ScreenLoop starts.
            </SettingWarning>
          ) : (
            driveGb > 0 &&
            -overGb > freeGb && (
              <SettingWarning>
                The drive has only {freeGb.toFixed(1)} GB free, so it fills up before cleanup
                starts. Lower the limit or free up space.
              </SettingWarning>
            )
          )}
        </div>
        {folders.map(({ label, path, command }) => (
          <SettingRow key={command} label={label}>
            <div className="flex gap-3">
              <input
                aria-label={label}
                className="input min-w-0 flex-1 text-ellipsis text-screen-muted"
                value={path}
                title={path}
                readOnly
              />
              <Button aria-label={`Change ${label}`} onClick={() => sendMessageToBackend(command)}>
                Change
              </Button>
            </div>
          </SettingRow>
        ))}
      </div>
    </section>
  );
}
