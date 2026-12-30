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
  useDeferredValue,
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
import { useLocalHour } from '../Utils/useLocalHour';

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
  // Where a Shift click measures its range from.
  const lastSelectedRef = useRef<string | null>(null);
  const now = useLocalHour();

  const contentItems = useMemo(
    () => state.content.filter((video) => contentTypes.includes(video.type)),
    [state.content, contentTypes],
  );
  const [savedGames, setSavedGames] = useState<string[]>(() => {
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

  // A saved game whose last file is gone has no checkbox to turn it off, so it must not filter.
  const selectedGames = useMemo(
    () => savedGames.filter((game) => uniqueGames.includes(game)),
    [savedGames, uniqueGames],
  );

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

  // A library of a thousand takes over half a second to build, so the first screens come first and
  // the rest follows without blocking a click. Going back to a scroll position needs all of it.
  const shownItems = useDeferredValue(
    filteredItems,
    scrollPositions[sectionId] ? filteredItems : filteredItems.slice(0, 100),
  );

  const handleGameFilterChange = (games: string[]) => {
    setSavedGames(games);
    localStorage.setItem(`${sectionId}-filters`, JSON.stringify(games));
  };

  const handleSortChange = (option: SortOption) => {
    setSortOption(option);
    localStorage.setItem(`${sectionId}-sort`, JSON.stringify(option));
  };

  // Only what is on screen counts as selected, so a filter can never leave files marked for
  // deletion that nobody can see.
  const selectedItems = useMemo(
    () =>
      filteredItems.filter(
        (item) =>
          selectedPaths.has(item.filePath) &&
          // Its file is being read, and the card itself cannot be picked either.
          compressionProgress[item.filePath]?.status !== 'compressing',
      ),
    [filteredItems, selectedPaths, compressionProgress],
  );
  const selectedKb = selectedItems.reduce((sum, item) => sum + (item.fileSizeKb ?? 0), 0);

  // In a ref so that the handler keeps its identity: the cards are memoised on it.
  const filteredItemsRef = useRef(filteredItems);
  useEffect(() => {
    filteredItemsRef.current = filteredItems;
  }, [filteredItems]);

  const handleSelect = useCallback((video: Content, isRange: boolean) => {
    const paths = filteredItemsRef.current.map((item) => item.filePath);
    const to = paths.indexOf(video.filePath);
    const from = isRange ? paths.indexOf(lastSelectedRef.current ?? '') : -1;
    lastSelectedRef.current = video.filePath;
    setSelectedPaths((prev) => {
      if (from >= 0) {
        return new Set([...prev, ...paths.slice(Math.min(from, to), Math.max(from, to) + 1)]);
      }
      const next = new Set(prev);
      if (!next.delete(video.filePath)) next.add(video.filePath);
      return next;
    });
  }, []);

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
      // A card's checkbox is an input too, but it has no use for these keys.
      if (e.target instanceof HTMLInputElement && e.target.type !== 'checkbox') return;
      if (e.target instanceof HTMLTextAreaElement) return;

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

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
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
        <div className="library-grid" data-selecting={selectedItems.length > 0 || undefined}>
          {progressCard}

          {shownItems.map((video) => (
            <ContentCard
              key={`${video.type}:${video.fileName}`}
              content={video}
              cacheFolder={state.cacheFolder}
              compression={compressionProgress[video.filePath]}
              showNewBadge={showNewBadgeOnVideos}
              now={now}
              onOpen={setSelectedVideo}
              onSelect={handleSelect}
              isSelected={selectedPaths.has(video.filePath)}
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
              <span className="ml-2 text-screen-muted">
                {selectedKb >= 1024 * 1024
                  ? `${(selectedKb / 1024 / 1024).toFixed(1)} GB`
                  : `${(selectedKb / 1024).toFixed(1)} MB`}
              </span>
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
