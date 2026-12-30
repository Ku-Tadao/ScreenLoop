import { useUpdate } from '../Context/UpdateContext';
import { sendMessageToBackend } from '../Utils/MessageUtils';
import Button from './Button';

export default function UpdateCard() {
  const { updateInfo, openReleaseNotesModal, clearUpdateInfo } = useUpdate();

  if (!updateInfo) return null;

  const { status, version, progress, message } = updateInfo;

  return (
    <div className="sidebar-card">
      <h3 className="text-sm font-medium">
        {status === 'downloading'
          ? 'Downloading update'
          : status === 'error'
            ? 'Update failed'
            : 'Update ready'}
      </h3>
      <p className="mt-0.5 truncate text-xs text-screen-muted">Version {version}</p>
      {status === 'error' && <p className="mt-2 text-xs text-screen-muted">{message}</p>}
      {status === 'downloading' ? (
        <div className="mt-2 flex items-center gap-2">
          <div className="storage-bar flex-1">
            <div style={{ width: `${progress}%` }} />
          </div>
          <span className="text-xs tabular-nums text-screen-muted">{progress}%</span>
        </div>
      ) : (
        progress === 100 && (
          <Button
            size="sm"
            className="mt-3 h-8 w-full"
            onClick={() => {
              sendMessageToBackend('ApplyUpdate');
              clearUpdateInfo();
            }}
          >
            Restart and install
          </Button>
        )
      )}
      <div className="mt-2 flex justify-between text-xs text-primary">
        <button
          type="button"
          className="hover:underline"
          onClick={() => openReleaseNotesModal(__APP_VERSION__)}
        >
          Release notes
        </button>
        {status === 'error' && (
          <button type="button" className="hover:underline" onClick={clearUpdateInfo}>
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
}
