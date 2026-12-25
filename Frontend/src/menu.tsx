import { useSettings } from './Context/SettingsContext';
import appIcon from './assets/icon.svg';
import { useAppState } from './Context/AppStateContext';
import RecordingCard from './Components/RecordingCard';
import { sendMessageToBackend } from './Utils/MessageUtils';
import { useImports } from './Context/ImportContext';
import { useClipping } from './Context/ClippingContext';
import { useUpdate } from './Context/UpdateContext';
import { useObsDownload } from './Context/ObsDownloadContext';
import ImportCard from './Components/ImportCard';
import ClippingCard from './Components/ClippingCard';
import UpdateCard from './Components/UpdateCard';
import UnavailableDeviceCard from './Components/UnavailableDeviceCard';
import AnimatedCard from './Components/AnimatedCard';
import { Clapperboard, Settings, History, Play, LucideIcon } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { useState, useMemo } from 'react';
import Button from './Components/Button';
import { MenuItemId, DEFAULT_MENU_ITEMS, menuItemHasContent } from './Models/types';
import { useWebSocketContext } from './Context/WebSocketContext';

interface MenuProps {
  selectedMenu: string;
  onSelectMenu: (menu: string) => void;
}

const MENU_ICONS: Record<MenuItemId, LucideIcon> = {
  'Full Sessions': Play,
  'Replay Buffer': History,
  Clips: Clapperboard,
  Settings: Settings,
};

export default function Menu({ selectedMenu, onSelectMenu }: MenuProps) {
  const settings = useSettings();
  const appState = useAppState();
  const { hasLoadedObs, recording, preRecording } = appState;
  const { updateInfo } = useUpdate();
  const { obsDownloadProgress } = useObsDownload();
  const { imports } = useImports();
  const { clippingProgress } = useClipping();
  const { isConnected } = useWebSocketContext();
  const [buttonCooldown, setButtonCooldown] = useState(false);

  const visibleMenuItems = useMemo(() => {
    const items =
      settings.menuItems && settings.menuItems.length > 0 ? settings.menuItems : DEFAULT_MENU_ITEMS;
    // Force-show items that contain content so the user always has a way to reach their files.
    return items.filter(
      (item) =>
        item.id === 'Settings' || item.visible || menuItemHasContent(item.id, appState.content),
    );
  }, [settings.menuItems, appState.content]);

  const unavailableDevices = [
    ...settings.inputDevices.filter(
      ({ id }) => id !== 'default' && !appState.inputDevices.some((d) => d.id === id),
    ),
    ...settings.outputDevices.filter(
      ({ id }) => id !== 'default' && !appState.outputDevices.some((d) => d.id === id),
    ),
  ];

  const isRecording = Boolean(recording || preRecording);

  const isFinishing = recording?.endTime != null;

  const rawStoragePercent =
    settings.storageLimit > 0
      ? Math.min(100, (appState.currentFolderSizeGb / settings.storageLimit) * 100)
      : 0;
  const storagePercent =
    rawStoragePercent > 0 && rawStoragePercent < 1 ? '<1' : String(Math.round(rawStoragePercent));
  const storageBarPercent =
    rawStoragePercent > 0 ? Math.max(1, Math.min(100, rawStoragePercent)) : 0;

  return (
    <aside className="app-sidebar h-full flex flex-col">
      <div className="flex shrink-0 items-center gap-3 px-5 py-6">
        <img className="brand-mark" src={appIcon} alt="" />
        <div className="min-w-0">
          <h1 className="text-[15px] font-semibold leading-tight tracking-tight text-base-content">
            ScreenLoop
          </h1>
          <span
            className="connection-status"
            style={
              {
                '--status-color': isConnected ? 'var(--color-primary)' : 'var(--color-warning)',
              } as React.CSSProperties
            }
            role="status"
            aria-live="polite"
          >
            {isConnected ? 'Online' : 'Reconnecting'}
          </span>
        </div>
      </div>
      {/* Menu Items */}
      <nav
        aria-label="Main navigation"
        className="relative flex shrink-0 flex-col gap-1 px-3 pb-6 pt-2 text-left"
      >
        <AnimatePresence initial={false} mode="popLayout">
          {visibleMenuItems.map(({ id }) => {
            const Icon = MENU_ICONS[id];
            const isActive = selectedMenu === id;

            const buttonNode = (
              <Button
                variant="nav"
                aria-current={isActive ? 'page' : undefined}
                className={`sidebar-link ${isActive ? 'is-active' : ''}`}
                onClick={() => onSelectMenu(id)}
              >
                <Icon className="w-5 h-5" />
                <span>{id}</span>
              </Button>
            );

            return (
              <motion.div
                key={id}
                layout
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.2, ease: 'easeInOut' }}
                className={`overflow-hidden ${id === 'Settings' ? 'mt-auto' : ''}`}
              >
                {buttonNode}
              </motion.div>
            );
          })}
        </AnimatePresence>
      </nav>

      {/* Status Cards */}
      <div className="min-h-0 grow overflow-x-hidden overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
        {/* The scrollbar sits in the right padding, so the cards keep their width when it appears. */}
        <div className="space-y-2 py-1 pl-3 pr-0.5">
          <div className="sidebar-card">
            <div className="mb-2 flex items-center justify-between text-xs font-medium">
              <span className="text-screen-muted">Storage</span>
              <span className="tabular-nums">{storagePercent}%</span>
            </div>
            <div className="storage-bar">
              <div style={{ width: `${storageBarPercent}%` }} />
            </div>
            <p className="mt-2 text-xs text-screen-muted tabular-nums">
              {appState.currentFolderSizeGb.toFixed(1)} of {settings.storageLimit} GB used
            </p>
          </div>
          <AnimatePresence>
            {isRecording && !isFinishing && (
              <AnimatedCard key="recording-card">
                <RecordingCard recording={recording} preRecording={preRecording} />
              </AnimatedCard>
            )}
          </AnimatePresence>

          <AnimatePresence>
            {Object.values(clippingProgress).map((clipping) => (
              <AnimatedCard key={clipping.id}>
                <ClippingCard clipping={clipping} />
              </AnimatedCard>
            ))}
          </AnimatePresence>
          <AnimatePresence>
            {updateInfo && (
              <AnimatedCard key="update-card">
                <UpdateCard />
              </AnimatedCard>
            )}
          </AnimatePresence>

          <AnimatePresence>
            {Object.values(imports).map((importItem) => (
              <AnimatedCard key={importItem.id}>
                <ImportCard importItem={importItem} />
              </AnimatedCard>
            ))}
          </AnimatePresence>

          {/* Show warning if there are unavailable audio devices */}
          <AnimatePresence>
            {unavailableDevices.length > 0 && (
              <AnimatedCard key="unavailable-device-card">
                <UnavailableDeviceCard
                  names={unavailableDevices.map(({ name }) => name)}
                  onOpenSettings={() => onSelectMenu('Settings')}
                />
              </AnimatedCard>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* OBS Loading Section */}
      {!hasLoadedObs && (
        <div className="shrink-0 px-6 pt-3 text-xs text-screen-muted" role="status">
          {obsDownloadProgress !== null && obsDownloadProgress < 100 ? (
            <>
              <div className="mb-2 flex justify-between">
                <span>Downloading OBS</span>
                <span className="tabular-nums">{obsDownloadProgress}%</span>
              </div>
              <div className="storage-bar">
                <div style={{ width: `${obsDownloadProgress}%` }}></div>
              </div>
            </>
          ) : (
            <span className="flex items-center gap-2">
              <span className="loading loading-spinner h-3.5 w-3.5 text-primary"></span>
              Starting OBS
            </span>
          )}
        </div>
      )}

      <button
        type="button"
        className={`capture-toggle shrink-0 ${isRecording ? 'is-recording' : ''}`}
        disabled={buttonCooldown || !isConnected || !hasLoadedObs || isFinishing}
        title={!isConnected ? 'Waiting for the ScreenLoop backend to reconnect' : undefined}
        onClick={() => {
          setButtonCooldown(true);
          setTimeout(() => setButtonCooldown(false), 1000);
          sendMessageToBackend(isRecording ? 'StopRecording' : 'StartRecording');
        }}
      >
        {isRecording ? 'Stop recording' : 'Start recording'}
      </button>
    </aside>
  );
}
