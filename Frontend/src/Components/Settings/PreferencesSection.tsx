import { VolumeX, Volume2 } from 'lucide-react';
import { Settings as SettingsType } from '../../Models/types';
import { SettingRow, SettingToggle } from './Rows';
import { useDraftNumber } from './useDraftNumber';

interface PreferencesSectionProps {
  settings: SettingsType;
  updateSettings: (updates: Partial<SettingsType>) => void;
}

export default function PreferencesSection({ settings, updateSettings }: PreferencesSectionProps) {
  const volume = useDraftNumber(
    settings.soundEffectsVolume,
    (soundEffectsVolume) => updateSettings({ soundEffectsVolume }),
    { min: 0, max: 1, step: 0.02 },
  );

  return (
    <section>
      <h3>Startup and playback</h3>
      <div className="setting-rows">
        <SettingToggle
          name="runOnStartup"
          label="Start ScreenLoop with Windows"
          checked={settings.runOnStartup}
          onChange={(runOnStartup) => updateSettings({ runOnStartup })}
        />
        <SettingToggle
          name="runAsAdmin"
          label="Run as administrator"
          help="Needed for hotkeys in games that run as administrator, like League of Legends via WeGame. Turning it on shows a Windows admin prompt and restarts ScreenLoop; unsaved replay buffer footage is lost."
          checked={settings.runAsAdmin}
          onChange={(runAsAdmin) => updateSettings({ runAsAdmin })}
        />
        <SettingToggle
          name="showAudioWaveformInTimeline"
          label="Show audio waveforms in the player timeline"
          checked={settings.showAudioWaveformInTimeline}
          onChange={(checked) => updateSettings({ showAudioWaveformInTimeline: checked })}
        />
        <SettingToggle
          name="showNewBadgeOnVideos"
          label={
            <>
              Show a <span className="badge badge-primary badge-sm text-base-300">NEW</span> badge
              on new recordings and replay buffers
            </>
          }
          checked={settings.showNewBadgeOnVideos}
          onChange={(showNewBadgeOnVideos) => updateSettings({ showNewBadgeOnVideos })}
        />
        <SettingRow label="App sound effects volume">
          <div className="flex items-center gap-3">
            <VolumeX className="h-4 w-4 shrink-0 text-screen-muted" aria-hidden="true" />
            <input
              {...volume.range}
              aria-label="App sound effects volume"
              name="soundEffectsVolume"
              className="range range-xs range-primary min-w-0 flex-1 [--range-fill:0]"
            />
            <Volume2 className="h-4 w-4 shrink-0 text-screen-muted" aria-hidden="true" />
            <span className="setting-unit w-10 text-right">
              {Math.round(volume.current * 100)}%
            </span>
          </div>
        </SettingRow>
      </div>
    </section>
  );
}
