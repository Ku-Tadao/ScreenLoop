import { useAppState } from '../Context/AppStateContext';
import ContentCard from './ContentCard';
import { useSelectedVideo } from '../Context/SelectedVideoContext';
import { Content, ContentType } from '../Models/types';
import {
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  useEffect,
  useCallback,
  type ReactNode,
} from 'react';
import type { LucideIcon } from 'lucide-react';
import { FileUp, Trash2 } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { sendMessageToBackend } from '../Utils/MessageUtils';
import ContentFilters, { SortOption } from './ContentFilters';
import { useModal } from '../Context/ModalContext';
import Button from './Button';
import ConfirmationModal from './ConfirmationModal';
import { useWebSocketContext } from '../Context/WebSocketContext';
import { useSettings } from '../Context/SettingsContext';
import { useCompression } from '../Context/CompressionContext';

// Where each library page was scrolled to, so leaving the editor returns to the same card.
const scrollPositions: Record<string, number> = {};

interface ContentPageProps {
  /** Must keep its identity between renders. */
  contentTypes: ContentType[];
  sectionId: 'clips' | 'sessions';
  title: string;
  emptyHint: string;
  Icon: LucideIcon;
  progressCard?: ReactNode;
  favoriteFilter?: 'all' | 'favorites';
  onFavoriteFilterChange?: (filter: 'all' | 'favorites') => void;
}

export default function ContentPage({
  contentTypes,
  sectionId,
  title,
  emptyHint,
  Icon,
  progressCard,
  favoriteFilter = 'all',
  onFavoriteFilterChange,
}: ContentPageProps) {
  const state = useAppState();
  const { setSelectedVideo } = useSelectedVideo();
  const { openModal, closeModal } = useModal();
  const { isConnected } = useWebSocketContext();
  const { showNewBadgeOnVideos } = useSettings();
  const { compressionProgress } = useCompression();
  const containerRef = useRef<HTMLDivElement>(null);

  // Paths, not names: a clip and a session made in the same second share a file name.
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [isCtrlPressed, setIsCtrlPressed] = useState(false);

  const contentItems = useMemo(
    () => state.content.filter((video) => contentTypes.includes(video.type)),
    [state.content, contentTypes],
  );
  const [selectedGames, setSelectedGames] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(`${sectionId}-filters`);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [sortOption, setSortOption] = useState<SortOption>(() => {
    try {
      const saved = localStorage.getItem(`${sectionId}-sort`);
      return saved ? JSON.parse(saved) : 'newest';
    } catch {
      return 'newest';
    }
  });

  const uniqueGames = useMemo(() => {
    const games = contentItems.map((item) => item.game);
    const uniqueGameList = [...new Set(games)].sort();
    // Add "Imported" to the list if any items are imported
    if (contentItems.some((item) => item.isImported)) {
      return ['Imported', ...uniqueGameList];
    }
    return uniqueGameList;
  }, [contentItems]);

  const filteredItems = useMemo(() => {
    let filtered = [...contentItems];

    if (favoriteFilter === 'favorites') {
      filtered = filtered.filter((item) => item.isFavorite);
    }

    if (selectedGames.length > 0) {
      filtered = filtered.filter((item) => {
        if (selectedGames.includes('Imported') && item.isImported) {
          return true;
        }
        return selectedGames.filter((g) => g !== 'Imported').includes(item.game);
      });
    }

    filtered.sort((a, b) => {
      switch (sortOption) {
        case 'newest':
          return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
        case 'oldest':
          return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
        case 'size':
          return (b.fileSizeKb ?? 0) - (a.fileSizeKb ?? 0);
        case 'duration': {
          const toSecs = (dur: string) =>
            dur.split(':').reduce((acc, t) => 60 * acc + (parseInt(t, 10) || 0), 0);
          return toSecs(b.duration) - toSecs(a.duration);
        }
        case 'game': {
          const byGame = a.game.localeCompare(b.game);
          return byGame !== 0
            ? byGame
            : new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
        }
        default:
          return 0;
      }
    });

    return filtered;
  }, [contentItems, selectedGames, sortOption, favoriteFilter]);

  const handleGameFilterChange = (games: string[]) => {
    setSelectedGames(games);
    localStorage.setItem(`${sectionId}-filters`, JSON.stringify(games));
  };

  const handleSortChange = (option: SortOption) => {
    setSortOption(option);
    localStorage.setItem(`${sectionId}-sort`, JSON.stringify(option));
  };

  // Only what is on screen counts as selected, so a filter can never leave files marked for
  // deletion that nobody can see.
  const selectedItems = useMemo(
    () => filteredItems.filter((item) => selectedPaths.has(item.filePath)),
    [filteredItems, selectedPaths],
  );
  const isSelectionMode = isCtrlPressed || selectedItems.length > 0;

  const handleCardClick = useCallback(
    (video: Content, ctrlKey: boolean) => {
      // The click knows about Ctrl even when it was pressed before the window had focus.
      if (!isSelectionMode && !ctrlKey) {
        setSelectedVideo(video);
        return;
      }
      setSelectedPaths((prev) => {
        const next = new Set(prev);
        if (!next.delete(video.filePath)) next.add(video.filePath);
        return next;
      });
    },
    [isSelectionMode, setSelectedVideo],
  );

  const handleDeleteSelected = useCallback(() => {
    if (selectedItems.length === 0 || !isConnected) return;

    const items = selectedItems.map(({ fileName, type }) => ({
      FileName: fileName,
      ContentType: type,
    }));

    const count = items.length;
    openModal(
      <ConfirmationModal
        title={`Delete ${count} ${count === 1 ? 'file' : 'files'}?`}
        description="This permanently deletes the selected media files from disk. This action cannot be undone."
        confirmText="Delete permanently"
        onConfirm={() => {
          sendMessageToBackend('DeleteMultipleContent', { Items: items });
          setSelectedPaths(new Set());
          closeModal();
        }}
        onCancel={closeModal}
      />,
    );
  }, [selectedItems, openModal, closeModal, isConnected]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      if (e.key === 'Control') {
        setIsCtrlPressed(true);
      }

      if (e.ctrlKey && e.key === 'a') {
        e.preventDefault();
        setSelectedPaths(
          selectedItems.length === filteredItems.length
            ? new Set()
            : new Set(filteredItems.map((item) => item.filePath)),
        );
      }

      if (e.key === 'Escape') {
        setSelectedPaths(new Set());
      }

      if (e.key === 'Delete' && selectedItems.length > 0) {
        e.preventDefault();
        handleDeleteSelected();
      }
    };

    // Always process the release, even behind a modal: otherwise opening one while
    // Ctrl is held leaves the flag stuck on and every later click toggles selection.
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Control') {
        setIsCtrlPressed(false);
      }
    };

    // The window never sees the keyup if focus leaves while Ctrl is held (alt-tab, or
    // the OS taking focus for the folder picker), so clear the flag on blur too.
    const handleBlur = () => setIsCtrlPressed(false);

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [selectedItems, filteredItems, handleDeleteSelected]);

  useLayoutEffect(() => {
    if (containerRef.current) containerRef.current.scrollTop = scrollPositions[sectionId] ?? 0;
  }, [sectionId]);

  return (
    <div
      ref={containerRef}
      className="workspace-page overflow-y-auto h-full overflow-x-hidden"
      onScroll={(e) => {
        scrollPositions[sectionId] = e.currentTarget.scrollTop;
      }}
    >
      <div className="workspace-heading">
        <div>
          <h1>{title}</h1>
          <p className="mt-1 text-sm tabular-nums text-screen-muted">
            {filteredItems.length === contentItems.length
              ? `${contentItems.length} saved`
              : `${filteredItems.length} of ${contentItems.length} shown`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onFavoriteFilterChange && (
            <div className="segmented" role="group" aria-label="Show">
              {(['all', 'favorites'] as const).map((filter) => (
                <button
                  key={filter}
                  type="button"
                  onClick={() => onFavoriteFilterChange(filter)}
                  aria-pressed={favoriteFilter === filter}
                >
                  {filter === 'all' ? 'All' : 'Favorites'}
                </button>
              ))}
            </div>
          )}
          {sectionId === 'sessions' && (
            <Button
              size="sm"
              className="h-8 gap-1.5"
              disabled={!isConnected}
              title={!isConnected ? 'Waiting for ScreenLoop to reconnect' : undefined}
              onClick={() => sendMessageToBackend('ImportFile', { sectionId })}
            >
              <FileUp size={16} />
              Import
            </Button>
          )}
          <ContentFilters
            uniqueGames={uniqueGames}
            onGameFilterChange={handleGameFilterChange}
            onSortChange={handleSortChange}
            selectedGames={selectedGames}
            sortOption={sortOption}
          />
        </div>
      </div>

      {contentItems.length > 0 || progressCard ? (
        <div className="library-grid">
          {progressCard}

          {filteredItems.map((video) => (
            <ContentCard
              key={`${video.type}:${video.fileName}`}
              content={video}
              cacheFolder={state.cacheFolder}
              compression={compressionProgress[video.filePath]}
              showNewBadge={showNewBadgeOnVideos}
              onClick={handleCardClick}
              isSelected={selectedPaths.has(video.filePath)}
              isSelectionMode={isSelectionMode}
            />
          ))}

          {filteredItems.length === 0 && !progressCard && (
            <div className="empty-library col-span-full">
              <Icon aria-hidden="true" />
              <p className="font-semibold">No {title.toLowerCase()} match these filters</p>
              <Button
                size="sm"
                className="mt-4 h-8"
                onClick={() => {
                  handleGameFilterChange([]);
                  onFavoriteFilterChange?.('all');
                }}
              >
                Clear filters
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="empty-library">
          <Icon aria-hidden="true" />
          <p className="font-semibold">No {title.toLowerCase()} yet</p>
          <p className="mt-1 text-sm text-screen-muted">{emptyHint}</p>
        </div>
      )}

      <AnimatePresence>
        {selectedItems.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={{ duration: 0.16 }}
            className="selection-bar"
          >
            <span className="mr-1 text-sm tabular-nums" role="status">
              {selectedItems.length} selected
            </span>
            <Button
              variant="danger"
              size="sm"
              className="h-8"
              disabled={!isConnected}
              title={!isConnected ? 'Waiting for ScreenLoop to reconnect' : undefined}
              onClick={handleDeleteSelected}
            >
              <Trash2 size={16} />
              Delete
            </Button>
            <Button size="sm" className="h-8" onClick={() => setSelectedPaths(new Set())}>
              Cancel
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
