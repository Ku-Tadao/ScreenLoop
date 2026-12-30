import DropdownSelect from '../DropdownSelect';
import {
  Settings as SettingsType,
  VideoQualityPreset,
  DisplayCaptureMethod,
  Codec,
} from '../../Models/types';
import { sendMessageToBackend } from '../../Utils/MessageUtils';
import { useAppState } from '../../Context/AppStateContext';
import { RadioGroup, SettingRow, SettingToggle, SettingWarning } from './Rows';
import { useDraftNumber } from './useDraftNumber';

interface VideoSettingsSectionProps {
  settings: SettingsType;
  updateSettings: (updates: Partial<SettingsType>) => void;
}

const presets: Array<{
  value: VideoQualityPreset;
  label: string;
  description: string;
}> = [
  { value: 'low', label: 'Small file', description: '720p · 30 fps' },
  { value: 'standard', label: 'Standard', description: '1080p · 60 fps' },
  { value: 'high', label: 'High quality', description: 'Up to 1440p · 60 fps' },
  { value: 'custom', label: 'Custom', description: 'Your own settings' },
];

const resolutions = [
  { value: '720p', label: '720p (HD)', height: 720 },
  { value: '1080p', label: '1080p (Full HD)', height: 1080 },
  { value: '1440p', label: '1440p (QHD)', height: 1440 },
  { value: '4K', label: '4K (UHD)', height: 2160 },
];

const bitrates = [
  400, 500, 600, 800, 1000, 1500, 2500, 4000, 6000, 9000, 12000, 18000, 24000, 35000, 50000, 70000,
];

const MIN_BUFFER_SECONDS = 5;
const MAX_BUFFER_SECONDS = 3600;

// Puts a saved value that is not a standard choice in its place instead of hiding it.
const withSaved = (choices: number[], saved: number) =>
  choices.includes(saved) ? choices : [...choices, saved].sort((a, b) => a - b);

function getBufferMaxSizeMb(settings: SettingsType, updates: Partial<SettingsType> = {}) {
  const next = { ...settings, ...updates };
  const bitrateKbps = next.rateControl === 'CBR' ? next.bitrate : next.maxBitrate;
  const estimatedVideoMb = (bitrateKbps * next.replayBufferDuration) / 8000;
  return Math.max(128, Math.ceil(estimatedVideoMb * 1.15 + 32));
}

const formatMb = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`);

const formatLength = (seconds: number) =>
  [seconds >= 60 && `${Math.floor(seconds / 60)} min`, seconds % 60 > 0 && `${seconds % 60} s`]
    .filter(Boolean)
    .join(' ');

export default function VideoSettingsSection({
  settings,
  updateSettings,
}: VideoSettingsSectionProps) {
  const appState = useAppState();

  const engineHelp = appState.hasLoadedObs
    ? undefined
    : 'Available once the recording engine has loaded.';
  const isConstantQuality = settings.rateControl === 'CRF' || settings.rateControl === 'CQP';
  const bitrateKbps = settings.rateControl === 'CBR' ? settings.bitrate : settings.maxBitrate;
  const availableRecordingCodecs = appState.codecs.filter((codec) =>
    settings.encoder === 'gpu' ? codec.isHardwareEncoder : !codec.isHardwareEncoder,
  );
  const codecOptions = availableRecordingCodecs.map((codec) => ({
    value: codec.internalEncoderId,
    label: codec.friendlyName,
  }));
  if (
    settings.codec &&
    !codecOptions.some((option) => option.value === settings.codec?.internalEncoderId)
  ) {
    codecOptions.unshift({
      value: settings.codec.internalEncoderId,
      label: settings.codec.friendlyName,
    });
  }

  const savedResolution = resolutions.find((item) => item.value === settings.resolution);
  const savedDisplay = settings.selectedDisplay;
  const displayMissing =
    savedDisplay != null &&
    !appState.displays.some((display) => display.deviceId === savedDisplay.deviceId);

  const bufferLength = useDraftNumber(
    settings.replayBufferDuration,
    (replayBufferDuration) =>
      updateSettings({
        replayBufferDuration,
        replayBufferMaxSize: getBufferMaxSizeMb(settings, { replayBufferDuration }),
      }),
    {
      min: MIN_BUFFER_SECONDS,
      // A longer length from an edited settings file stays valid.
      max: Math.max(MAX_BUFFER_SECONDS, settings.replayBufferDuration),
    },
  );
  const bufferMb =
    bufferLength.current === settings.replayBufferDuration
      ? settings.replayBufferMaxSize
      : getBufferMaxSizeMb(settings, { replayBufferDuration: bufferLength.current });

  // The backend owns the preset table (PresetsService) and broadcasts the resulting
  // settings, so just ask it to apply one. Mirroring the table here meant maintaining
  // the same numbers in two languages and racing the backend's own broadcast.
  // This matches how the clip presets already work.
  const applyPreset = (preset: VideoQualityPreset) => {
    sendMessageToBackend('ApplyVideoPreset', { preset });
  };

  return (
    <>
      {appState.recording && (
        <SettingWarning>
          Recording is on. Quality, buffer, audio and capture method changes apply the next time
          recording starts.
        </SettingWarning>
      )}
      <section>
        <h3>Recording quality</h3>
        <p className="setting-help">
          Used for the replay buffer. Changing a value below switches to Custom.
        </p>
        <RadioGroup
          label="Recording quality"
          className="settings-presets"
          options={presets}
          value={settings.videoQualityPreset}
          onChange={applyPreset}
        />

        <div className="setting-rows">
          <SettingRow label="Encoder" help={engineHelp}>
            <DropdownSelect
              ariaLabel="Encoder"
              // The backend picks the matching codec, which it can only do from a loaded list.
              disabled={!appState.hasLoadedObs}
              items={[
                ...(settings.encoder === 'gpu' ||
                appState.codecs.some((codec) => codec.isHardwareEncoder)
                  ? [{ value: 'gpu', label: 'GPU (hardware)' }]
                  : []),
                { value: 'cpu', label: 'CPU (software)' },
              ]}
              value={settings.encoder}
              onChange={(val) => {
                const encoder = val as SettingsType['encoder'];
                const nextCodec = appState.codecs.find((codec) =>
                  encoder === 'gpu' ? codec.isHardwareEncoder : !codec.isHardwareEncoder,
                );
                updateSettings({
                  encoder,
                  codec: nextCodec ?? null,
                  videoQualityPreset: 'custom',
                });
              }}
            />
          </SettingRow>

          <SettingRow label="Video codec" help={engineHelp}>
            <DropdownSelect
              ariaLabel="Video codec"
              items={codecOptions}
              value={settings.codec?.internalEncoderId}
              placeholder={codecOptions.length > 0 ? 'Not chosen yet' : 'No codec available'}
              onChange={(val) => {
                const codec = appState.codecs.find((item: Codec) => item.internalEncoderId === val);
                if (!codec) return;
                updateSettings({
                  codec,
                  encoder: codec.isHardwareEncoder ? 'gpu' : 'cpu',
                  videoQualityPreset: 'custom',
                });
              }}
              disabled={!appState.hasLoadedObs || codecOptions.length === 0}
            />
          </SettingRow>

          <SettingRow
            label="Resolution"
            help={
              savedResolution && savedResolution.height > appState.maxDisplayHeight
                ? 'Larger than your display. Recordings keep the display size.'
                : undefined
            }
          >
            <DropdownSelect
              ariaLabel="Resolution"
              items={resolutions.filter(
                (item) =>
                  item.height <= Math.max(1080, appState.maxDisplayHeight) ||
                  item === savedResolution,
              )}
              value={settings.resolution}
              onChange={(val) =>
                updateSettings({
                  resolution: val as SettingsType['resolution'],
                  videoQualityPreset: 'custom',
                })
              }
            />
          </SettingRow>

          <SettingRow
            label={settings.rateControl === 'VBR' ? 'Maximum video bitrate' : 'Video bitrate'}
            help={
              isConstantQuality ? (
                <>
                  Not used: the encoder records at constant quality (
                  {settings.rateControl === 'CRF'
                    ? `CRF ${settings.crfValue}`
                    : `CQ ${settings.cqLevel}`}
                  ), so file size varies.{' '}
                  <button
                    type="button"
                    className="link link-primary"
                    onClick={() =>
                      updateSettings({
                        rateControl: 'CBR',
                        replayBufferMaxSize: getBufferMaxSizeMb(settings, { rateControl: 'CBR' }),
                        videoQualityPreset: 'custom',
                      })
                    }
                  >
                    Use a set bitrate
                  </button>
                </>
              ) : (
                `Higher values look better and make larger files. This is up to about ${formatMb(Math.round((bitrateKbps * 3600) / 8000))} per hour.`
              )
            }
          >
            <DropdownSelect
              ariaLabel="Video bitrate"
              items={withSaved(bitrates, bitrateKbps).map((value) => ({
                value: String(value),
                label: value >= 1000 ? `${value / 1000} Mbps` : `${value} kbps`,
              }))}
              value={String(bitrateKbps)}
              disabled={isConstantQuality}
              onChange={(val) => {
                const kbps = Number(val);
                updateSettings({
                  bitrate: kbps,
                  minBitrate: Math.max(100, Math.round(kbps * 0.7)),
                  maxBitrate: kbps,
                  replayBufferMaxSize: getBufferMaxSizeMb(settings, {
                    bitrate: kbps,
                    maxBitrate: kbps,
                  }),
                  videoQualityPreset: 'custom',
                });
              }}
            />
          </SettingRow>

          <SettingRow label="Frame rate (fps)">
            <RadioGroup
              label="Frame rate in frames per second"
              className="setting-segments"
              options={withSaved([10, 20, 30, 60, 90, 120], settings.frameRate).map((fps) => ({
                value: fps,
                label: fps,
              }))}
              value={settings.frameRate}
              onChange={(frameRate) => updateSettings({ frameRate, videoQualityPreset: 'custom' })}
            />
          </SettingRow>
        </div>
      </section>

      <section>
        <h3>Replay buffer</h3>
        <div className="setting-rows">
          <SettingRow
            label="Buffer length"
            help={`Saves up to the last ${formatLength(bufferLength.current)}. Uses about ${formatMb(bufferMb)} of memory.`}
          >
            <div className="flex items-center gap-3">
              <input
                {...bufferLength.number}
                aria-label="Replay buffer length in seconds"
                className="input w-full"
              />
              <span className="setting-unit">seconds</span>
            </div>
          </SettingRow>
          <SettingToggle
            name="alwaysRecord"
            label="Always record in the background"
            help="Starts the replay buffer when ScreenLoop opens. Turning this off does not stop a recording that is on."
            checked={settings.alwaysRecord}
            onChange={(alwaysRecord) => updateSettings({ alwaysRecord })}
          />
        </div>
      </section>

      <section>
        <h3>Screen</h3>
        <div className="setting-rows">
          <SettingRow
            label="Monitor"
            warning={
              displayMissing
                ? `${savedDisplay.deviceName} is not connected. The first available monitor is recorded instead.`
                : undefined
            }
          >
            <DropdownSelect
              ariaLabel="Monitor"
              items={[
                { value: 'Automatic', label: 'Automatic' },
                ...appState.displays.map((display) => ({
                  value: display.deviceId,
                  label: `${display.deviceName}${display.isPrimary ? ' (Primary)' : ''}`,
                })),
                ...(displayMissing
                  ? [
                      {
                        value: savedDisplay.deviceId,
                        label: `${savedDisplay.deviceName} (not connected)`,
                      },
                    ]
                  : []),
              ]}
              value={savedDisplay?.deviceId ?? 'Automatic'}
              onChange={(val) =>
                updateSettings({
                  selectedDisplay:
                    appState.displays.find((display) => display.deviceId === val) ?? null,
                })
              }
            />
          </SettingRow>

          <SettingRow label="Capture method" help="Try another one if recordings are black.">
            <DropdownSelect
              ariaLabel="Capture method"
              items={[
                { value: 'Auto', label: 'Automatic (recommended)' },
                { value: 'DXGI', label: 'Desktop Duplication (DXGI)' },
                { value: 'WGC', label: 'Windows Graphics Capture (WGC)' },
              ]}
              value={settings.displayCaptureMethod}
              onChange={(val) =>
                updateSettings({ displayCaptureMethod: val as DisplayCaptureMethod })
              }
            />
          </SettingRow>
        </div>
      </section>
    </>
  );
}
