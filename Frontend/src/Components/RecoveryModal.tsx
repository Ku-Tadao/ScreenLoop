import { useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { RecoveryFileData } from '../Models/WebSocketMessages';
import { openFileLocation } from '../Utils/FileUtils';
import { sendMessageToBackend } from '../Utils/MessageUtils';
import { useAppState } from '../Context/AppStateContext';
import Button from './Button';

interface RecoveryModalProps {
  files: RecoveryFileData[];
  onClose: () => void;
}

export default function RecoveryModal({ files, onClose }: RecoveryModalProps) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [remainingFiles, setRemainingFiles] = useState(files);
  const [gameOverrides, setGameOverrides] = useState<Record<string, string>>({});
  const [deleteStep, setDeleteStep] = useState<'none' | 'confirm' | 'left'>('none');
  const { content } = useAppState();

  const currentFile = remainingFiles[currentIndex];
  const totalCount = remainingFiles.length;
  const game = gameOverrides[currentFile.recoveryId] ?? currentFile.detectedGame ?? '';
  const knownGames = [...new Set(content.map((item) => item.game?.trim()))]
    .filter((name) => name && name !== 'Unknown')
    .sort();

  // Files that were detected as the same game get the same correction.
  const setGame = (value: string) => {
    const corrected = remainingFiles.filter(
      (file) =>
        file === currentFile ||
        (currentFile.detectedGame && file.detectedGame === currentFile.detectedGame),
    );
    setGameOverrides((prev) => ({
      ...prev,
      ...Object.fromEntries(corrected.map((file) => [file.recoveryId, value])),
    }));
  };

  const showFile = (index: number) => {
    setCurrentIndex(index);
    setDeleteStep('none');
  };

  const handleAction = (action: 'recover' | 'delete' | 'skip') => {
    sendMessageToBackend('RecoveryConfirm', {
      recoveryId: currentFile.recoveryId,
      action,
      gameOverride: game.trim() || undefined,
    });

    const newRemainingFiles = remainingFiles.filter((file) => file !== currentFile);
    if (newRemainingFiles.length === 0) {
      onClose();
      return;
    }
    setRemainingFiles(newRemainingFiles);
    setCurrentIndex(Math.min(currentIndex, newRemainingFiles.length - 1));
    setDeleteStep('left');
  };

  return (
    <>
      <div className="modal-header border-b pb-5">
        <h2 id="modal-title" className="pr-10 text-base-content">
          Recover recording
        </h2>
        <p className="mt-1 text-sm text-screen-muted">
          ScreenLoop did not finish saving this file, probably because it closed while recording.
        </p>
        <Button
          variant="ghost"
          size="sm"
          icon
          className="absolute right-4 top-4 z-10"
          onClick={onClose}
          aria-label="Close dialog"
        >
          <X aria-hidden="true" size={20} />
        </Button>
      </div>

      <div className="mt-5">
        <div className="mb-4 flex min-h-8 items-center justify-between gap-4">
          <p className="min-w-0 break-words text-sm font-semibold">{currentFile.fileName}</p>
          {totalCount > 1 && (
            <div className="flex shrink-0 items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                icon
                onClick={() => showFile(currentIndex - 1)}
                disabled={currentIndex === 0}
                aria-label="Previous file"
              >
                <ChevronLeft size={18} />
              </Button>
              <span className="text-xs tabular-nums text-screen-muted">
                {currentIndex + 1} of {totalCount}
              </span>
              <Button
                variant="ghost"
                size="sm"
                icon
                onClick={() => showFile(currentIndex + 1)}
                disabled={currentIndex === totalCount - 1}
                aria-label="Next file"
              >
                <ChevronRight size={18} />
              </Button>
            </div>
          )}
        </div>

        <dl className="grid grid-cols-[auto_1fr] items-center gap-x-6 gap-y-3 text-sm [&_dt]:text-screen-muted">
          <dt>Type</dt>
          <dd>{currentFile.typeLabel}</dd>
          <dt>Size</dt>
          <dd className="tabular-nums">{currentFile.fileSize}</dd>
          <dt>
            <label htmlFor="recovery-game">Game</label>
          </dt>
          <dd>
            <input
              id="recovery-game"
              list="recovery-games"
              className="input input-sm w-full max-w-xs"
              placeholder={currentFile.detectedGame || 'Unknown'}
              value={game}
              onChange={(e) => setGame(e.target.value)}
            />
            <datalist id="recovery-games">
              {knownGames.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </dd>
          <dt>Location</dt>
          <dd>
            <button
              type="button"
              onClick={() => openFileLocation(currentFile.filePath)}
              className="text-primary hover:underline"
            >
              Open in File Explorer
            </button>
          </dd>
        </dl>
      </div>

      {/* The keys stop React from reusing the old buttons, which would skip autoFocus. Without it
          the focus is lost each time the focused button goes away. */}
      {deleteStep === 'confirm' ? (
        <div key="confirm" className="modal-action mt-6 items-center gap-3">
          <p className="mr-auto text-sm" role="alert">
            Delete this file from disk? This cannot be undone.
          </p>
          <Button autoFocus onClick={() => setDeleteStep('left')}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => handleAction('delete')}>
            Delete permanently
          </Button>
        </div>
      ) : (
        <div key="actions" className="modal-action mt-6 gap-3">
          <Button
            variant="danger"
            className="mr-auto"
            autoFocus={deleteStep === 'left'}
            onClick={() => setDeleteStep('confirm')}
          >
            Delete
          </Button>
          <Button onClick={() => handleAction('skip')}>Skip</Button>
          <Button variant="success" onClick={() => handleAction('recover')}>
            Recover
          </Button>
        </div>
      )}
    </>
  );
}
