import { memo, useRef, useState } from 'react';
import { BookmarkType, Content } from '../Models/types';
import { sendMessageToBackend } from '../Utils/MessageUtils';
import { formatCreatedAt, formatDuration, openFileLocation } from '../Utils/FileUtils';
import { thumbnailUrl } from '../Utils/MediaUrls';
import { moveInMenu } from '../Utils/moveInMenu';
import {
  FolderOpen,
  PenLine,
  Trash2,
  Ellipsis,
  Minimize2,
  Copy,
  Bookmark,
  Star,
  MonitorPlay,
} from 'lucide-react';
import type { CompressionProgress } from '../Context/CompressionContext';
import Button from './Button';
import { useModal } from '../Context/ModalContext';
import ConfirmationModal from './ConfirmationModal';
import { useWebSocketContext } from '../Context/WebSocketContext';

const NEW_BADGE_AGE_MS = 60 * 60 * 1000;

const COMPRESSION_LABEL: Record<string, string> = {
  compressing: 'Compressing',
  done: 'Compressed',
  skipped: 'Skipped',
};

interface ContentCardProps {
  content: Content;
  cacheFolder: string;
  compression?: CompressionProgress;
  showNewBadge: boolean;
  /** From useLocalHour, so the date label and the New badge stay right. */
  now: number;
  onOpen: (video: Content) => void;
  /** Leave out where cards cannot be selected. */
  onSelect?: (video: Content, isRange: boolean) => void;
  isSelected?: boolean;
}

// Cached across cards: every card reads this during render, so parsing localStorage
// per card per render was pure overhead on a full library grid.
let viewedContentCache: Record<string, boolean> | null = null;

const readViewedContent = (): Record<string, boolean> => {
  if (viewedContentCache) return viewedContentCache;
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem('viewed-content') || '{}');
    viewedContentCache =
      parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : {};
  } catch {
    viewedContentCache = {};
  }
  return viewedContentCache;
};

const markAsViewed = (fileName: string) => {
  const viewed = readViewedContent();
  viewed[fileName] = true;
  try {
    localStorage.setItem('viewed-content', JSON.stringify(viewed));
  } catch {
    // Viewing content should still work when browser storage is unavailable.
  }
};

const isUnseen = ({ fileName, createdAt }: Content) =>
  !readViewedContent()[fileName] && Date.now() - new Date(createdAt).getTime() <= NEW_BADGE_AGE_MS;

export function ContentCardSkeleton({ label }: { label: string }) {
  return (
    <div className="media-card w-full min-w-0" role="status">
      <div className="skeleton aspect-video rounded-none rounded-t-[13px]" />
      <div className="flex flex-col gap-2 p-4">
        <p className="text-sm font-medium">{label}</p>
        <div className="skeleton h-3 w-1/2" />
      </div>
    </div>
  );
}

// Everything that differs per card arrives as a prop, so a library of hundreds only
// re-renders the cards that changed.
export default memo(function ContentCard({
  content,
  cacheFolder,
  compression,
  showNewBadge,
  now,
  onOpen,
  onSelect,
  isSelected = false,
}: ContentCardProps) {
  const { type, fileName, title, game, isFavorite } = content;
  const { openModal, closeModal } = useModal();
  const { isConnected } = useWebSocketContext();
  const menuRef = useRef<HTMLUListElement>(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [renameValue, setRenameValue] = useState<string | null>(null);

  const displayName = title || game || 'Untitled';
  const isCompressing = compression?.status === 'compressing';
  const bookmarkCount =
    content.bookmarks?.filter((bookmark) => bookmark.type === BookmarkType.Manual).length ?? 0;

  const handleDelete = () => {
    openModal(
      <ConfirmationModal
        title="Delete file?"
        description={`This permanently deletes "${displayName}" from disk. This action cannot be undone.`}
        confirmText="Delete permanently"
        onConfirm={() => {
          sendMessageToBackend('DeleteContent', { FileName: fileName, ContentType: type });
          closeModal();
        }}
        onCancel={closeModal}
      />,
    );
  };

  const commitRename = () => {
    if (renameValue === null) return;
    setRenameValue(null);
    const newTitle = renameValue.trim();
    if (newTitle === (title ?? '')) return;
    sendMessageToBackend('RenameContent', {
      FileName: fileName,
      ContentType: type,
      Title: newTitle,
    });
  };

  return (
    <div
      className={`media-card w-full min-w-0 ${isSelected && !isCompressing ? 'is-selected' : ''} ${isCompressing ? 'cursor-default opacity-75' : 'cursor-pointer'}`}
      onClick={({ ctrlKey, shiftKey, currentTarget }) => {
        if (isCompressing) return;
        // Read from the grid and not from a prop: a prop would render every card again when the
        // first one is selected.
        if (onSelect && (ctrlKey || shiftKey || currentTarget.closest('[data-selecting]'))) {
          onSelect(content, shiftKey);
          return;
        }
        markAsViewed(fileName);
        onOpen(content);
      }}
    >
      <figure className="relative flex aspect-video items-center justify-center bg-base-100">
        <MonitorPlay aria-hidden="true" className="absolute h-8 w-8 text-screen-muted/40" />
        <img
          src={thumbnailUrl(cacheFolder, content)}
          alt=""
          className="relative h-full w-full select-none object-contain"
          onError={(event) => {
            event.currentTarget.style.visibility = 'hidden';
          }}
          onLoad={(event) => {
            event.currentTarget.style.visibility = 'visible';
          }}
          loading="lazy"
          decoding="async"
          draggable={false}
        />
        <span className="media-badge absolute bottom-2 right-2">
          {formatDuration(content.duration)}
        </span>
        {bookmarkCount > 0 && (
          <span
            className="media-badge absolute bottom-2 left-2 flex items-center gap-1 text-warning"
            title={`${bookmarkCount} ${bookmarkCount === 1 ? 'bookmark' : 'bookmarks'}`}
          >
            <Bookmark size={12} fill="currentColor" />
            {bookmarkCount}
          </span>
        )}
        {type !== 'Session' && (
          <button
            type="button"
            className={`absolute right-2 top-2 rounded-md bg-black/75 p-1.5 transition-colors ${
              isFavorite ? 'text-primary' : 'text-white/70 hover:text-primary'
            }`}
            onClick={(e) => {
              e.stopPropagation();
              sendMessageToBackend('ToggleFavorite', {
                FileName: fileName,
                ContentType: type,
                IsFavorite: !isFavorite,
              });
            }}
            disabled={!isConnected}
            aria-label="Favorite"
            aria-pressed={isFavorite}
            title={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
          >
            <Star size={16} fill={isFavorite ? 'currentColor' : 'none'} />
          </button>
        )}
        {onSelect && !isCompressing && (
          <label className="media-select" onClick={(e) => e.stopPropagation()}>
            <input
              type="checkbox"
              className="checkbox checkbox-primary checkbox-sm [&:not(:checked)]:bg-black/60"
              checked={isSelected}
              aria-label={`Select ${displayName}`}
              onChange={({ nativeEvent }) =>
                onSelect(content, nativeEvent instanceof MouseEvent && nativeEvent.shiftKey)
              }
            />
          </label>
        )}
        {showNewBadge && type !== 'Clip' && isUnseen(content) && (
          <span className="media-new absolute left-2 top-2 rounded bg-primary px-1.5 py-0.5 text-[11px] font-semibold text-primary-content">
            New
          </span>
        )}
        {compression && (
          <div
            className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/70 px-4 text-center"
            role="status"
          >
            <p className="text-sm font-medium text-white">
              {COMPRESSION_LABEL[compression.status] ?? 'Compression failed'}
              {isCompressing && (
                <span className="tabular-nums"> {Math.round(compression.progress)}%</span>
              )}
            </p>
            {isCompressing && (
              <div className="storage-bar w-2/3">
                <div style={{ width: `${compression.progress}%` }} />
              </div>
            )}
            {compression.message && <p className="text-xs text-white/70">{compression.message}</p>}
          </div>
        )}
      </figure>

      <div className="media-info flex flex-col gap-0.5 py-2.5 pl-4 pr-2">
        <div className="flex h-8 items-center gap-2">
          {renameValue !== null ? (
            <input
              type="text"
              value={renameValue}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setRenameValue(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                else if (e.key === 'Escape') setRenameValue(null);
              }}
              onClick={(e) => e.stopPropagation()}
              className="input input-sm -ml-2 h-7 w-full min-w-0 px-2 text-sm"
              aria-label="New name"
              placeholder={game || 'Untitled'}
            />
          ) : (
            <h2 className="min-w-0 flex-1 text-sm font-semibold text-base-content">
              {/* The click bubbles to the card: this only makes it reachable by keyboard. */}
              <button
                type="button"
                className="media-card-open block w-full truncate text-left"
                disabled={isCompressing}
                title={displayName}
              >
                {displayName}
              </button>
            </h2>
          )}
          <div className="shrink-0" onClick={(e) => e.stopPropagation()} onKeyDown={moveInMenu}>
            <button
              type="button"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-screen-muted transition-colors hover:bg-white/10 hover:text-base-content disabled:opacity-50"
              disabled={isCompressing}
              popoverTarget={`menu-${type}-${fileName}`}
              aria-label={`Actions for ${displayName}`}
            >
              <Ellipsis size={18} />
            </button>
            <ul
              ref={menuRef}
              id={`menu-${type}-${fileName}`}
              popover="auto"
              className="popover-menu menu w-48 p-1.5"
              onBeforeToggle={(e) => {
                if (e.newState === 'open') setIsMenuOpen(true);
              }}
              // Not before the menu has closed: React would remove the clicked item between the
              // capture handler below and the item's own click handler, which then never runs.
              onToggle={(e) => setIsMenuOpen(e.newState === 'open')}
              // On capture: focus is back on the menu button before an item opens a dialog,
              // so closing that dialog can return focus to it.
              onClickCapture={() => menuRef.current?.hidePopover()}
            >
              {isMenuOpen && (
                <>
                  {type !== 'Session' && (
                    <li>
                      <Button
                        variant="menu"
                        size="sm"
                        disabled={!isConnected}
                        onClick={() =>
                          sendMessageToBackend('CopyFileToClipboard', {
                            FilePath: content.filePath,
                          })
                        }
                      >
                        <Copy size={16} />
                        Copy file
                      </Button>
                    </li>
                  )}
                  <li>
                    <Button
                      variant="menu"
                      size="sm"
                      disabled={!isConnected}
                      onClick={() => setRenameValue(title || '')}
                    >
                      <PenLine size={16} />
                      Rename
                    </Button>
                  </li>
                  <li>
                    <Button
                      variant="menu"
                      size="sm"
                      disabled={!isConnected}
                      onClick={() => openFileLocation(content.filePath)}
                    >
                      <FolderOpen size={16} />
                      Open file location
                    </Button>
                  </li>
                  {type === 'Clip' && !fileName.endsWith('_compressed') && (
                    <li>
                      <Button
                        variant="menu"
                        size="sm"
                        disabled={!isConnected}
                        onClick={() =>
                          sendMessageToBackend('CompressVideo', { FilePath: content.filePath })
                        }
                      >
                        <Minimize2 size={16} />
                        Compress
                      </Button>
                    </li>
                  )}
                  <li>
                    <Button
                      variant="menuDanger"
                      size="sm"
                      disabled={!isConnected}
                      onClick={handleDelete}
                    >
                      <Trash2 size={16} />
                      Delete
                    </Button>
                  </li>
                </>
              )}
            </ul>
          </div>
        </div>
        <p className="flex min-w-0 gap-1.5 pr-2 text-xs tabular-nums text-screen-muted">
          <span className="shrink-0">{formatCreatedAt(content.createdAt, new Date(now))}</span>
          <span aria-hidden="true">·</span>
          <span className="shrink-0">{content.fileSize}</span>
          {title && title !== game && game && (
            <>
              <span aria-hidden="true">·</span>
              <span className="truncate">{game}</span>
            </>
          )}
        </p>
      </div>
    </div>
  );
});
