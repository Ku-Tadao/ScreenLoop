import { useRef } from 'react';
import {
  ListFilter,
  ArrowUpDown,
  Clock,
  HardDrive,
  Timer,
  Gamepad2,
  type LucideIcon,
} from 'lucide-react';
import Button from './Button';

export type SortOption = 'newest' | 'oldest' | 'size' | 'duration' | 'game';

const SORT_OPTIONS: { value: SortOption; label: string; Icon: LucideIcon }[] = [
  { value: 'newest', label: 'Newest', Icon: Clock },
  { value: 'oldest', label: 'Oldest', Icon: Clock },
  { value: 'size', label: 'Size', Icon: HardDrive },
  { value: 'duration', label: 'Duration', Icon: Timer },
  { value: 'game', label: 'Game A-Z', Icon: Gamepad2 },
];

export interface ContentFiltersProps {
  uniqueGames: string[];
  onGameFilterChange: (selectedGames: string[]) => void;
  onSortChange: (sortOption: SortOption) => void;
  selectedGames: string[];
  sortOption: SortOption;
}

export default function ContentFilters({
  uniqueGames,
  onGameFilterChange,
  onSortChange,
  selectedGames,
  sortOption,
}: ContentFiltersProps) {
  const sortMenuRef = useRef<HTMLUListElement>(null);
  const sortLabel = SORT_OPTIONS.find(({ value }) => value === sortOption)?.label ?? 'Sort';

  const toggleGame = (game: string) =>
    onGameFilterChange(
      selectedGames.includes(game)
        ? selectedGames.filter((selected) => selected !== game)
        : [...selectedGames, game],
    );

  return (
    <>
      <Button
        size="sm"
        type="button"
        className="h-8 gap-1.5"
        disabled={uniqueGames.length === 0}
        popoverTarget="library-filter"
        aria-label="Filter by game"
      >
        <ListFilter size={16} />
        Filter
        {selectedGames.length > 0 && (
          <span className="rounded bg-primary px-1.5 text-[11px] font-semibold tabular-nums text-primary-content">
            {selectedGames.length}
          </span>
        )}
      </Button>
      <div id="library-filter" popover="auto" className="popover-menu w-64 p-1.5">
        <div className="max-h-72 overflow-y-auto">
          {uniqueGames.map((game) => (
            <label
              key={game}
              className={`flex cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-sm hover:bg-white/10 ${game === 'Imported' ? 'mb-1.5 border-b border-base-400' : ''}`}
            >
              <input
                type="checkbox"
                className="checkbox checkbox-sm checkbox-primary shrink-0"
                checked={selectedGames.includes(game)}
                onChange={() => toggleGame(game)}
              />
              <span className="truncate" title={game}>
                {game}
              </span>
            </label>
          ))}
        </div>
        <button
          type="button"
          disabled={selectedGames.length === 0}
          className="mt-1.5 w-full rounded-lg px-3 py-2 text-left text-sm text-primary hover:bg-white/10 disabled:text-screen-muted disabled:hover:bg-transparent"
          onClick={() => onGameFilterChange([])}
        >
          Clear filter
        </button>
      </div>

      <Button
        size="sm"
        type="button"
        className="h-8 gap-1.5"
        disabled={uniqueGames.length === 0}
        popoverTarget="library-sort"
        aria-label={`Sort by. Current: ${sortLabel}`}
      >
        <ArrowUpDown size={16} />
        {sortLabel}
      </Button>
      <ul
        ref={sortMenuRef}
        id="library-sort"
        popover="auto"
        className="popover-menu menu w-44 p-1.5"
      >
        {SORT_OPTIONS.map(({ value, label, Icon }) => (
          <li key={value}>
            <Button
              variant="menu"
              size="sm"
              type="button"
              className={value === sortOption ? '!text-primary' : ''}
              aria-pressed={value === sortOption}
              onClick={() => {
                onSortChange(value);
                sortMenuRef.current?.hidePopover();
              }}
            >
              <Icon size={16} />
              {label}
            </Button>
          </li>
        ))}
      </ul>
    </>
  );
}
