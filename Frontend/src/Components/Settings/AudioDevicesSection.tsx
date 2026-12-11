import { useState, useEffect, type SyntheticEvent } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { TriangleAlert, X, CircleAlert } from 'lucide-react';
import Button from '../Button';
import DropdownSelect from '../DropdownSelect';
import { Settings as SettingsType, AudioDevice, DeviceSetting } from '../../Models/types';
import { useAppState } from '../../Context/AppStateContext';

interface AudioDevicesSectionProps {
  settings: SettingsType;
  updateSettings: (updates: Partial<SettingsType>) => void;
}

export default function AudioDevicesSection({
  settings,
  updateSettings,
}: AudioDevicesSectionProps) {
  const appState = useAppState();
  const [draggingVolume, setDraggingVolume] = useState<{
    deviceId: string | null;
    deviceType: 'input' | 'output' | null;
    volume: number | null;
  }>({ deviceId: null, deviceType: null, volume: null });

  useEffect(() => {
    // GameOnly and GameAndDiscord are retired modes from older settings files.
    if (settings.audioOutputMode !== 'All' && settings.audioOutputMode !== 'PerApp') {
      updateSettings({ audioOutputMode: 'All' });
    }
  }, [settings.audioOutputMode, updateSettings]);

  // Helper function to check if the selected device is available
  const isDeviceAvailable = (deviceId: string, devices: AudioDevice[]) => {
    if (deviceId === 'default') return true;
    return devices.some((device) => device.id === deviceId);
  };

  // Multi-track audio: Track 1 is the Full Mix, every other track can hold one source.
  const maxIsolatedTracks = (appState.maxAudioTracks ?? 6) - 1;
  const selectedInputIds = settings.inputDevices.map((d) => d.id);
  const implicitOutputCount = 0;
  const perAppAudio = settings.audioOutputMode === 'PerApp';
  // Output devices are not recorded in per-app mode, so they take no track.
  const selectedOutputIds = perAppAudio ? [] : settings.outputDevices.map((d) => d.id);
  // With separate tracks on, the last free track is shared by all remaining apps.
  const appOwnTracks = Math.max(0, maxIsolatedTracks - selectedInputIds.length - 1);
  const combinedSelectedIds = [...selectedInputIds, ...selectedOutputIds];
  const totalSourceCount = combinedSelectedIds.length + implicitOutputCount;
  const hasOverTrackLimit =
    settings.enableSeparateAudioTracks && totalSourceCount > maxIsolatedTracks;
  const selectionSig = combinedSelectedIds.join(',');

  // Dismissible warning for track limit exceeded
  const [trackLimitWarnDismissed, setTrackLimitWarnDismissed] = useState<boolean>(false);

  useEffect(() => {
    const storedSig = localStorage.getItem('screenloop.trackLimitWarnDismissedSig');
    if (hasOverTrackLimit) {
      setTrackLimitWarnDismissed(storedSig === selectionSig);
    } else {
      setTrackLimitWarnDismissed(false);
    }
  }, [selectionSig, hasOverTrackLimit]);

  // Generic function to toggle device selection
  const toggleDevice = (deviceId: string, deviceType: 'input' | 'output') => {
    const isInput = deviceType === 'input';
    const selectedDevices = isInput ? settings.inputDevices : settings.outputDevices;
    const availableDevices = isInput ? appState.inputDevices : appState.outputDevices;

    const isSelected = selectedDevices.some((d) => d.id === deviceId);
    let updatedDevices: DeviceSetting[];

    if (isSelected) {
      updatedDevices = selectedDevices.filter((d) => d.id !== deviceId);
    } else if (deviceId === 'default') {
      updatedDevices = [...selectedDevices, { id: 'default', name: 'Default Device', volume: 1.0 }];
    } else {
      const deviceToAdd = availableDevices.find((d) => d.id === deviceId);
      // The device disappeared between render and click (unplugged); leave the
      // selection untouched rather than writing an undefined device list.
      if (!deviceToAdd) return;
      updatedDevices = [...selectedDevices, { id: deviceId, name: deviceToAdd.name, volume: 1.0 }];
    }

    if (isInput) {
      updateSettings({ inputDevices: updatedDevices });
    } else {
      updateSettings({ outputDevices: updatedDevices });
    }
  };

  // Generic function to handle device volume change
  const handleVolumeChange = (deviceId: string, volume: number, deviceType: 'input' | 'output') => {
    const isInput = deviceType === 'input';
    const selectedDevices = isInput ? settings.inputDevices : settings.outputDevices;

    const updatedDevices = selectedDevices.map((device) =>
      device.id === deviceId ? { ...device, volume: volume } : device,
    );

    if (isInput) {
      updateSettings({ inputDevices: updatedDevices });
    } else {
      updateSettings({ outputDevices: updatedDevices });
    }
  };

  // Writes the pending slider value back to settings and ends the drag.
  const commitDeviceVolume = (
    event: SyntheticEvent<HTMLInputElement>,
    deviceId: string,
    deviceType: 'input' | 'output',
    isDragging: boolean,
  ) => {
    if (!isDragging) return;
    handleVolumeChange(deviceId, parseFloat(event.currentTarget.value), deviceType);
    setDraggingVolume({ deviceId: null, deviceType: null, volume: null });
  };

  // Render device list component
  const renderDeviceList = (deviceType: 'input' | 'output') => {
    const isInput = deviceType === 'input';
    const selectedDevices = isInput ? settings.inputDevices : settings.outputDevices;
    const availableDevices = isInput ? appState.inputDevices : appState.outputDevices;

    const defaultDevice: AudioDevice = {
      id: 'default',
      name: isInput ? 'Follow Windows default input' : 'Follow Windows default output',
      isDefault: false,
    };
    const allDevices = [defaultDevice, ...availableDevices];

    return (
      <>
        {/* List available devices as checkboxes */}
        {allDevices.map((device) => (
          <div key={device.id} className="form-control mb-1 last:mb-0">
            <label className="cursor-pointer flex items-center gap-2 p-1 hover:bg-base-200 rounded">
              <input
                type="checkbox"
                className="checkbox checkbox-sm checkbox-primary"
                checked={selectedDevices.some((d) => d.id === device.id)}
                onChange={() => toggleDevice(device.id, deviceType)}
              />
              <span className="label-text flex-1 mr-2 flex items-center">
                {device.name}
                {(() => {
                  const selectedIndex = combinedSelectedIds.indexOf(device.id);
                  const showLimitIcon =
                    settings.enableSeparateAudioTracks &&
                    selectedDevices.some((d) => d.id === device.id) &&
                    selectedIndex >= 0 &&
                    selectedIndex + implicitOutputCount >= maxIsolatedTracks;
                  return showLimitIcon ? (
                    <div
                      className="tooltip tooltip-bottom tooltip-warning ml-1 inline-flex"
                      data-tip="This source will be included in the Full Mix only"
                    >
                      <TriangleAlert className="h-4 w-4 text-warning" />
                    </div>
                  ) : null;
                })()}
              </span>
              {/* Volume slider for selected devices */}
              {selectedDevices.some((d) => d.id === device.id) &&
                (() => {
                  const isDragging =
                    draggingVolume.deviceId === device.id &&
                    draggingVolume.deviceType === deviceType;
                  return (
                    <div className="flex items-center gap-1 w-32">
                      <input
                        type="range"
                        min="0"
                        max="2"
                        step="0.02"
                        value={
                          isDragging
                            ? (draggingVolume.volume ?? 0)
                            : (selectedDevices.find((d) => d.id === device.id)?.volume ?? 1.0)
                        }
                        className="range range-xs range-primary [--range-fill:0]"
                        // onChange starts the drag itself so keyboard adjustment works:
                        // arrow keys never fire mousedown, so gating on it meant the value
                        // snapped straight back and was never saved.
                        onChange={(e) =>
                          setDraggingVolume({
                            deviceId: device.id,
                            deviceType,
                            volume: parseFloat(e.target.value),
                          })
                        }
                        onMouseDown={(e) =>
                          setDraggingVolume({
                            deviceId: device.id,
                            deviceType,
                            volume: parseFloat(e.currentTarget.value),
                          })
                        }
                        onMouseUp={(e) => commitDeviceVolume(e, device.id, deviceType, isDragging)}
                        onKeyUp={(e) => commitDeviceVolume(e, device.id, deviceType, isDragging)}
                        onBlur={(e) => commitDeviceVolume(e, device.id, deviceType, isDragging)}
                      />
                      <span className="text-xs w-8 text-right">
                        {Math.round(
                          (isDragging
                            ? (draggingVolume.volume ?? 0)
                            : (selectedDevices.find((d) => d.id === device.id)?.volume ?? 1.0)) *
                            100,
                        )}
                        %
                      </span>
                    </div>
                  );
                })()}
            </label>
          </div>
        ))}

        {/* Show unavailable devices that are still selected */}
        {selectedDevices
          .filter(
            (deviceSetting) =>
              deviceSetting.id !== 'default' &&
              !isDeviceAvailable(deviceSetting.id, availableDevices) &&
              deviceSetting.id,
          )
          .map((deviceSetting) => (
            <div key={deviceSetting.id} className="form-control mb-1 last:mb-0">
              <label className="cursor-pointer flex items-center gap-2 p-1 hover:bg-base-200 rounded">
                <input
                  type="checkbox"
                  className="checkbox checkbox-sm checkbox-primary"
                  checked={true}
                  onChange={() => toggleDevice(deviceSetting.id, deviceType)}
                />
                <span className="label-text text-error flex items-center flex-1 mr-2 relative pl-6 leading-none">
                  <div
                    className="tooltip tooltip-right tooltip-error absolute left-0 inline-flex"
                    data-tip="This source is unavailable"
                  >
                    <CircleAlert size={18} />
                  </div>
                  {deviceSetting.name.replace(' (Default)', '')}
                </span>
                {/* Volume slider for selected devices */}
                {(() => {
                  const isDragging =
                    draggingVolume.deviceId === deviceSetting.id &&
                    draggingVolume.deviceType === deviceType;
                  return (
                    <div className="flex items-center gap-1 w-32">
                      <input
                        type="range"
                        min="0"
                        max="2"
                        step="0.02"
                        value={isDragging ? (draggingVolume.volume ?? 0) : deviceSetting.volume}
                        className="range range-xs range-primary [--range-fill:0]"
                        onChange={(e) => {
                          if (isDragging) {
                            setDraggingVolume({
                              ...draggingVolume,
                              volume: parseFloat(e.target.value),
                            });
                          }
                        }}
                        onMouseDown={(e) =>
                          setDraggingVolume({
                            deviceId: deviceSetting.id,
                            deviceType,
                            volume: parseFloat(e.currentTarget.value),
                          })
                        }
                        onMouseUp={(e) => {
                          if (isDragging) {
                            handleVolumeChange(
                              deviceSetting.id,
                              parseFloat(e.currentTarget.value),
                              deviceType,
                            );
                            setDraggingVolume({ deviceId: null, deviceType: null, volume: null });
                          }
                        }}
                      />
                      <span className="text-xs w-8 text-right">
                        {Math.round(
                          (isDragging ? (draggingVolume.volume ?? 0) : deviceSetting.volume) * 100,
                        )}
                        %
                      </span>
                    </div>
                  );
                })()}
              </label>
            </div>
          ))}
      </>
    );
  };
  return (
    <div className="p-4 bg-base-300 rounded-lg shadow-md border border-custom">
      <h2 className="text-xl font-semibold mb-4">Recorded audio</h2>

      <div className="mb-4 flex flex-col gap-2">
        <label className="cursor-pointer flex items-center">
          <input
            type="checkbox"
            name="enableSeparateAudioTracks"
            checked={settings.enableSeparateAudioTracks}
            onChange={(e) => updateSettings({ enableSeparateAudioTracks: e.target.checked })}
            className="checkbox checkbox-sm checkbox-accent"
          />
          <span className="ml-2">Record each audio source on a separate track</span>
        </label>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Microphones and audio inputs (Multiple Selection) */}
        <div className="form-control">
          <label className="label">
            <span className="label-text text-base-content">Microphones and audio inputs</span>
          </label>
          <div className="bg-base-200 rounded-lg p-2 max-h-48 overflow-y-visible overflow-x-hidden border border-base-400 min-h-12.5">
            {renderDeviceList('input')}
          </div>

          <div className="mt-3 flex flex-col gap-2">
            <label className="cursor-pointer flex items-center">
              <input
                type="checkbox"
                name="inputNoiseSuppression"
                checked={settings.inputNoiseSuppression}
                onChange={(e) => updateSettings({ inputNoiseSuppression: e.target.checked })}
                className="checkbox checkbox-sm checkbox-accent"
              />
              <span className="ml-2">Reduce microphone noise</span>
            </label>
            <label className="cursor-pointer flex items-center">
              <input
                type="checkbox"
                name="forceMonoInputSources"
                checked={settings.forceMonoInputSources}
                onChange={(e) => updateSettings({ forceMonoInputSources: e.target.checked })}
                className="checkbox checkbox-sm checkbox-accent"
              />
              <span className="ml-2">Record microphones in mono</span>
            </label>
          </div>
        </div>

        {/* App sound: everything on a device, or each app on its own */}
        <div className="form-control">
          <label className="label">
            <span className="label-text text-base-content">Sound from apps</span>
          </label>
          <div className="mb-2">
            <DropdownSelect
              ariaLabel="Sound from apps"
              size="sm"
              align="start"
              items={[
                { value: 'All', label: 'Everything playing on a device' },
                { value: 'PerApp', label: 'Each app separately' },
              ]}
              value={perAppAudio ? 'PerApp' : 'All'}
              onChange={(value) =>
                updateSettings({ audioOutputMode: value === 'PerApp' ? 'PerApp' : 'All' })
              }
            />
          </div>
          {perAppAudio ? (
            <div className="text-xs text-base-content/60 leading-snug flex flex-col gap-1">
              <span>
                Records every app that plays sound, found automatically. Windows system sounds and
                apps without a window are not recorded.
              </span>
              {settings.enableSeparateAudioTracks && (
                <span>
                  {appOwnTracks > 0
                    ? `The first ${appOwnTracks} ${appOwnTracks === 1 ? 'app' : 'apps'} to play sound ${appOwnTracks === 1 ? 'gets its' : 'each get their'} own track. Apps after that share one "Other apps" track.`
                    : selectedInputIds.length >= maxIsolatedTracks
                      ? `Your microphones use all ${maxIsolatedTracks} separate tracks, so apps are recorded in the Full Mix only.`
                      : 'One track is left, so all apps share an "Other apps" track.'}
                </span>
              )}
            </div>
          ) : (
            <>
              <div className="bg-base-200 rounded-lg p-2 max-h-48 overflow-y-visible overflow-x-hidden border border-base-400 min-h-12.5">
                {renderDeviceList('output')}
              </div>
              <div className="mt-2 text-xs text-base-content/60 leading-snug">
                Records all sound playing through each selected output device.
              </div>
            </>
          )}
        </div>
      </div>

      <AnimatePresence>
        {hasOverTrackLimit && !trackLimitWarnDismissed && (
          <motion.div
            initial={{ opacity: 0, height: 0, overflow: 'hidden' }}
            animate={{
              opacity: 1,
              height: 'fit-content',
              transition: {
                duration: 0.3,
                height: { type: 'spring', stiffness: 300, damping: 30 },
              },
            }}
            exit={{ opacity: 0, height: 0, transition: { duration: 0.2 } }}
            className="mt-3 bg-amber-900 bg-opacity-30 border border-amber-500 rounded px-3 text-amber-400 text-sm flex items-center"
          >
            <div className="py-2 flex items-center w-full">
              <TriangleAlert className="h-5 w-5 mr-2 shrink-0" />
              <motion.span className="flex-1">
                You have selected more than 5 audio sources. Only the first 5 will be saved as
                separate audio tracks. Any additional sources will be recorded in the Full Mix only.
              </motion.span>
              <Button
                variant="ghost"
                size="xs"
                aria-label="Dismiss track limit warning"
                className="text-amber-300 hover:text-amber-100"
                onClick={() => {
                  setTrackLimitWarnDismissed(true);
                  localStorage.setItem('screenloop.trackLimitWarnDismissedSig', selectionSig);
                }}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
