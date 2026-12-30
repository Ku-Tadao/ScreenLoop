import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, FolderOpen, Mic2, MonitorPlay, Save } from 'lucide-react';
import { useAppState, useSystemAudioLevel } from '../Context/AppStateContext';
import { useSettings } from '../Context/SettingsContext';
import { useSelectedMenu } from '../Context/SelectedMenuContext';
import { useSelectedVideo } from '../Context/SelectedVideoContext';
import ContentCard from '../Components/ContentCard';
import { sendMessageToBackend } from '../Utils/MessageUtils';
import { useWebSocketContext } from '../Context/WebSocketContext';
import { KeybindAction } from '../Models/types';
import { shortcutFor } from '../Utils/KeyNames';
import { useLocalHour } from '../Utils/useLocalHour';

// Its own component because the level arrives several times a second while recording.
function SystemAudioMeter({ isLive }: { isLive: boolean }) {
  const level = useSystemAudioLevel();

  return (
    <meter
      className="audio-meter"
      min={0}
      max={1}
      value={isLive ? level : 0}
      aria-label="System audio level"
    />
  );
}

const formatLength = (total: number) => {
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return [minutes > 0 && `${minutes} min`, (seconds > 0 || minutes === 0) && `${seconds} s`]
    .filter(Boolean)
    .join(' ');
};

/** The set length, or while the buffer is still filling, how much a save would hold right now. */
function BufferTime({ keptSince, length }: { keptSince: number | null; length: number }) {
  const [now, setNow] = useState(Date.now);
  const kept = keptSince === null ? 0 : Math.max(0, Math.floor((now - keptSince) / 1000));
  const isFilling = keptSince !== null && kept < length;

  useEffect(() => {
    if (!isFilling) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isFilling]);

  return (
    <div>
      <p className="text-sm text-screen-muted">
        {keptSince === null
          ? 'Replay length'
          : isFilling
            ? `Kept so far, up to ${formatLength(length)}`
            : 'Kept and ready to save'}
      </p>
      <p className="buffer-time">
        {isFilling
          ? `${Math.floor(kept / 60)}:${String(kept % 60).padStart(2, '0')}`
          : formatLength(length)
              .split(' ')
              .map((part, i) => (i % 2 ? <span key={i}>{part}</span> : part))}
      </p>
    </div>
  );
}

export default function ReplayBuffer() {
  const appState = useAppState();
  const settings = useSettings();
  const { setSelectedMenu } = useSelectedMenu();
  const { setSelectedVideo } = useSelectedVideo();
  const { isConnected } = useWebSocketContext();

  const { recording, preRecording } = appState;
  const isReady = isConnected && appState.hasLoadedObs;
  // While a recording is only being prepared there is no buffer yet, and the backend ignores a save.
  const isRecording = Boolean(!preRecording && recording && recording.endTime == null);
  const buffers = useMemo(
    () =>
      appState.content
        .filter((item) => item.type === 'Buffer')
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [appState.content],
  );

  const statusLabel = !isConnected
    ? 'Reconnecting to ScreenLoop'
    : !appState.hasLoadedObs
      ? 'Starting capture engine'
      : isRecording
        ? 'Recording'
        : (preRecording?.status ?? 'Ready to record');
  const now = useLocalHour();
  const saveKeys = shortcutFor(settings, KeybindAction.SaveReplayBuffer);
  const length = formatLength(settings.replayBufferDuration);

  const keptSince =
    isRecording && recording
      ? new Date(recording.bufferStartTime ?? recording.startTime).getTime()
      : null;

  // Writing a long replay takes seconds, and a second save meanwhile is ignored.
  const newestPath = buffers[0]?.filePath ?? '';
  const [savingAfter, setSavingAfter] = useState<string | null>(null);
  const isSaving = savingAfter === newestPath;
  const save = () => {
    sendMessageToBackend('SaveReplayBuffer');
    setSavingAfter(newestPath);
    // ponytail: a failed save sends nothing back, so the button simply returns after a while.
    setTimeout(() => setSavingAfter(null), 10_000);
  };

  return (
    <div className="workspace-page h-full overflow-y-auto">
      <header className="workspace-heading">
        <h1>Replay Buffer</h1>
        <div className="capture-status" role="status">
          <span
            className={`h-2.5 w-2.5 shrink-0 rounded-[3px] ${!isReady || preRecording ? 'bg-warning' : isRecording ? 'bg-screen-red' : 'bg-primary'}`}
          />
          <span className="text-base-content">{statusLabel}</span>
          {isReady && isRecording && recording?.game && (
            <span className="truncate" title={recording.game}>
              {recording.game}
            </span>
          )}
        </div>
      </header>

      <div>
        <section className="buffer-panel" aria-label="Replay buffer status">
          <div className="buffer-main">
            <BufferTime
              key={keptSince}
              keptSince={keptSince}
              length={settings.replayBufferDuration}
            />
            <div className="flex flex-col gap-2">
              <button
                type="button"
                className="btn btn-primary min-w-36 gap-2 px-5"
                disabled={!isReady || !isRecording || isSaving}
                onClick={save}
              >
                <Save className="h-4 w-4" />
                {isSaving ? 'Saving…' : 'Save Replay'}
              </button>
              <p className="text-center text-xs text-screen-muted">
                {!isRecording && !preRecording ? (
                  'Start recording first'
                ) : saveKeys ? (
                  <>
                    or press <kbd className="font-sans font-semibold">{saveKeys}</kbd>
                  </>
                ) : (
                  'Saves to Clips'
                )}
              </p>
            </div>
          </div>
          <div className="buffer-details">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="text-screen-muted">Quality</span>
              <span className="font-medium tabular-nums">
                {settings.resolution}, {settings.frameRate} FPS
              </span>
            </div>
            <div>
              <p className="mb-2 text-sm text-screen-muted">System audio</p>
              <SystemAudioMeter isLive={isConnected && isRecording} />
            </div>
            <button
              type="button"
              className="self-start text-sm font-medium text-primary hover:underline"
              onClick={() => setSelectedMenu('Settings')}
            >
              Recording settings
            </button>
          </div>
        </section>

        <div className="capture-shortcuts">
          <button
            type="button"
            disabled={!isConnected}
            onClick={() => sendMessageToBackend('ImportFile', { sectionId: 'replayBuffer' })}
          >
            <FolderOpen className="h-5 w-5" />
            <span>
              Import recording
              <span className="shortcut-description">Add video files from this PC</span>
            </span>
            <ArrowUpRight className="ml-auto h-4 w-4" />
          </button>
          <button type="button" onClick={() => setSelectedMenu('Settings')}>
            <Mic2 className="h-5 w-5" />
            <span>
              Audio devices
              <span className="shortcut-description">Choose microphones and outputs</span>
            </span>
            <ArrowUpRight className="ml-auto h-4 w-4" />
          </button>
        </div>

        <section className="mt-8" aria-labelledby="recent-replays">
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
            <h2 id="recent-replays" className="text-lg font-semibold">
              Recent replays
              <span className="ml-2 text-sm font-normal tabular-nums text-screen-muted">
                {buffers.length}
              </span>
            </h2>
            <button
              type="button"
              className="text-sm font-medium text-primary hover:underline"
              onClick={() => setSelectedMenu('Clips')}
            >
              View all clips
            </button>
          </div>
          {buffers.length > 0 ? (
            <div className="capture-grid">
              {buffers.slice(0, 3).map((item) => (
                <ContentCard
                  key={item.filePath}
                  content={item}
                  cacheFolder={appState.cacheFolder}
                  showNewBadge={settings.showNewBadgeOnVideos}
                  now={now}
                  onOpen={setSelectedVideo}
                />
              ))}
            </div>
          ) : (
            <div className="empty-library">
              <MonitorPlay aria-hidden="true" />
              <h3 className="font-semibold">No replays yet</h3>
              <p className="mt-1 text-sm text-screen-muted">
                {isRecording ? '' : 'Start recording. '}
                {saveKeys ? `Press ${saveKeys}` : 'Choose Save Replay'} when something happens to
                keep the last {length}.
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
