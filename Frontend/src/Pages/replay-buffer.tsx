import { useMemo } from 'react';
import { ArrowUpRight, FolderOpen, Mic2, MonitorPlay, Save } from 'lucide-react';
import { useAppState, useSystemAudioLevel } from '../Context/AppStateContext';
import { useSettings } from '../Context/SettingsContext';
import { useSelectedMenu } from '../Context/SelectedMenuContext';
import { useSelectedVideo } from '../Context/SelectedVideoContext';
import ContentCard from '../Components/ContentCard';
import { sendMessageToBackend } from '../Utils/MessageUtils';
import { useWebSocketContext } from '../Context/WebSocketContext';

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
  const minutes = Math.floor(settings.replayBufferDuration / 60);
  const seconds = settings.replayBufferDuration % 60;

  return (
    <div className="workspace-page h-full overflow-y-auto">
      <header className="workspace-heading">
        <h1>Replay Buffer</h1>
        <div className="capture-status" role="status">
          <span
            className={`h-2 w-2 shrink-0 rounded-[2px] ${!isReady || preRecording ? 'bg-warning' : isRecording ? 'bg-screen-red' : 'bg-primary'}`}
          />
          {statusLabel}
        </div>
      </header>

      <main>
        <section className="buffer-panel" aria-label="Replay buffer status">
          <div className="buffer-main">
            <div>
              <p className="text-sm text-screen-muted">Replay length</p>
              <p className="buffer-time">
                {minutes > 0 && (
                  <>
                    {minutes}
                    <span>min</span>
                  </>
                )}
                {(seconds > 0 || minutes === 0) && (
                  <>
                    {seconds}
                    <span>s</span>
                  </>
                )}
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                className="btn btn-primary gap-2 px-5"
                disabled={!isReady || !isRecording}
                onClick={() => sendMessageToBackend('SaveReplayBuffer')}
              >
                <Save className="h-4 w-4" />
                Save Replay
              </button>
              <p className="text-center text-xs text-screen-muted">
                {isRecording || preRecording ? 'Saves to Clips' : 'Start recording first'}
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
                  onClick={setSelectedVideo}
                  isSelected={false}
                  isSelectionMode={false}
                />
              ))}
            </div>
          ) : (
            <div className="empty-library">
              <MonitorPlay aria-hidden="true" />
              <h3 className="font-semibold">No replays yet</h3>
              <p className="mt-1 text-sm text-screen-muted">
                Start recording, then save a replay to keep what just happened.
              </p>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
