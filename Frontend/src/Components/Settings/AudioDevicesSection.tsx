import { useEffect, useId } from 'react';
import DropdownSelect from '../DropdownSelect';
import { Settings as SettingsType, DeviceSetting } from '../../Models/types';
import { useAppState } from '../../Context/AppStateContext';
import { SettingRow, SettingToggle, SettingWarning } from './Rows';
import { useDraftNumber } from './useDraftNumber';

interface AudioDevicesSectionProps {
  settings: SettingsType;
  updateSettings: (updates: Partial<SettingsType>) => void;
}

interface DeviceRowProps {
  name: string;
  /** The saved selection, or undefined while the device is not recorded. */
  selected: DeviceSetting | undefined;
  note?: string;
  onToggle: () => void;
  onVolumeChange: (volume: number) => void;
}

function DeviceRow({ name, selected, note, onToggle, onVolumeChange }: DeviceRowProps) {
  const id = useId();
  const volume = useDraftNumber(selected?.volume ?? 1, onVolumeChange, {
    min: 0,
    max: 2,
    step: 0.02,
  });

  return (
    <li className="device-row">
      <input
        id={id}
        type="checkbox"
        className="checkbox checkbox-sm checkbox-primary shrink-0"
        checked={selected !== undefined}
        onChange={onToggle}
      />
      <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer py-2" title={name}>
        <span className="block truncate">{name}</span>
        {note && <span className="block text-xs text-warning">{note}</span>}
      </label>
      {selected && (
        <div className="flex w-32 shrink-0 items-center gap-2">
          <input
            {...volume.range}
            aria-label={`${name} volume`}
            className="range range-xs range-primary min-w-0 [--range-fill:0]"
          />
          <span className="setting-unit w-9 shrink-0 text-right">
            {Math.round(volume.current * 100)}%
          </span>
        </div>
      )}
    </li>
  );
}

export default function AudioDevicesSection({
  settings,
  updateSettings,
}: AudioDevicesSectionProps) {
  const appState = useAppState();

  useEffect(() => {
    // GameOnly and GameAndDiscord are retired modes from older settings files.
    if (settings.audioOutputMode !== 'All' && settings.audioOutputMode !== 'PerApp') {
      updateSettings({ audioOutputMode: 'All' });
    }
  }, [settings.audioOutputMode, updateSettings]);

  // Multi-track audio: Track 1 is the Full Mix, every other track can hold one source.
  const maxIsolatedTracks = (appState.maxAudioTracks ?? 6) - 1;
  const perAppAudio = settings.audioOutputMode === 'PerApp';
  const inputCount = settings.inputDevices.length;
  // Output devices are not recorded in per-app mode, so they take no track.
  const sourceCount = inputCount + (perAppAudio ? 0 : settings.outputDevices.length);
  // With separate tracks on, the last free track is shared by all remaining apps.
  const appOwnTracks = Math.max(0, maxIsolatedTracks - inputCount - 1);

  const renderDeviceList = (deviceType: 'input' | 'output') => {
    const isInput = deviceType === 'input';
    const selectedDevices = isInput ? settings.inputDevices : settings.outputDevices;
    const available = isInput ? appState.inputDevices : appState.outputDevices;
    // Inputs take the separate tracks first.
    const firstTrack = isInput ? 0 : inputCount;

    const saveDevices = (devices: DeviceSetting[]) =>
      updateSettings(isInput ? { inputDevices: devices } : { outputDevices: devices });

    const rows = [
      {
        id: 'default',
        name: isInput ? 'Follow Windows default input' : 'Follow Windows default output',
        savedName: 'Default Device',
        missing: false,
      },
      ...available.map(({ id, name }) => ({ id, name, savedName: name, missing: false })),
      // Selected devices that are unplugged stay listed so they can be turned off.
      ...selectedDevices
        .filter(({ id }) => id && id !== 'default' && !available.some((device) => device.id === id))
        .map(({ id, name }) => ({
          id,
          name: name.replace(' (Default)', ''),
          savedName: name,
          missing: true,
        })),
    ];

    return (
      <ul className="device-list">
        {rows.map(({ id, name, savedName, missing }) => {
          const index = selectedDevices.findIndex((device) => device.id === id);
          const fullMixOnly =
            settings.enableSeparateAudioTracks &&
            index >= 0 &&
            firstTrack + index >= maxIsolatedTracks;
          return (
            <DeviceRow
              key={id}
              name={name}
              selected={selectedDevices[index]}
              note={
                missing
                  ? 'Not connected, so it is not recorded'
                  : fullMixOnly
                    ? 'Full Mix only, no track of its own'
                    : undefined
              }
              onToggle={() =>
                saveDevices(
                  index >= 0
                    ? selectedDevices.filter((device) => device.id !== id)
                    : [...selectedDevices, { id, name: savedName, volume: 1.0 }],
                )
              }
              onVolumeChange={(volume) =>
                saveDevices(
                  selectedDevices.map((device) =>
                    device.id === id ? { ...device, volume } : device,
                  ),
                )
              }
            />
          );
        })}
      </ul>
    );
  };

  return (
    <section>
      <div className="setting-rows">
        <SettingToggle
          name="enableSeparateAudioTracks"
          label="Record each audio source on a separate track"
          help="Lets you mute or adjust one source later in the editor. Track 1 is always the Full Mix."
          warning={
            settings.enableSeparateAudioTracks && sourceCount > maxIsolatedTracks
              ? `${sourceCount} sources are selected and there are ${maxIsolatedTracks} separate tracks. The marked sources are recorded in the Full Mix only.`
              : undefined
          }
          checked={settings.enableSeparateAudioTracks}
          onChange={(enableSeparateAudioTracks) => updateSettings({ enableSeparateAudioTracks })}
        />
      </div>

      <h3 className="mt-6">Microphones and audio inputs</h3>
      {renderDeviceList('input')}
      <div className="setting-rows">
        <SettingToggle
          name="forceMonoInputSources"
          label="Record microphones in mono"
          help="Use this if your voice is only heard on one side."
          checked={settings.forceMonoInputSources}
          onChange={(forceMonoInputSources) => updateSettings({ forceMonoInputSources })}
        />
      </div>

      <h3 className="mt-6">Sound from apps</h3>
      <div className="setting-rows">
        <SettingRow
          label="What to record"
          help={
            perAppAudio
              ? 'Records every app that plays sound, found automatically. Windows system sounds and apps without a window are not recorded.'
              : 'Records all sound playing through each selected output device.'
          }
        >
          <DropdownSelect
            ariaLabel="Sound from apps"
            items={[
              { value: 'All', label: 'Everything playing on a device' },
              { value: 'PerApp', label: 'Each app separately' },
            ]}
            value={perAppAudio ? 'PerApp' : 'All'}
            onChange={(value) =>
              updateSettings({ audioOutputMode: value === 'PerApp' ? 'PerApp' : 'All' })
            }
          />
        </SettingRow>
      </div>
      {perAppAudio ? (
        settings.enableSeparateAudioTracks && (
          <p className="setting-help">
            {appOwnTracks > 0
              ? `The first ${appOwnTracks} ${appOwnTracks === 1 ? 'app' : 'apps'} to play sound ${appOwnTracks === 1 ? 'gets its' : 'each get their'} own track. Apps after that share one "Other apps" track.`
              : inputCount >= maxIsolatedTracks
                ? `Your microphones use all ${maxIsolatedTracks} separate tracks, so apps are recorded in the Full Mix only.`
                : 'One track is left, so all apps share an "Other apps" track.'}
          </p>
        )
      ) : (
        <>
          {renderDeviceList('output')}
          {settings.outputDevices.length === 0 && (
            <SettingWarning>
              No output device is selected, so recordings have no app or game sound.
            </SettingWarning>
          )}
        </>
      )}
    </section>
  );
}
