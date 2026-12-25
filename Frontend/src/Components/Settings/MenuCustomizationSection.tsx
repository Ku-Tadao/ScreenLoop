import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useDrag, useDrop } from 'react-dnd';
import {
  AlertTriangle,
  Clapperboard,
  Eye,
  EyeOff,
  GripVertical,
  History,
  Home,
  LucideIcon,
  Play,
  Settings as SettingsIcon,
} from 'lucide-react';
import {
  DEFAULT_MENU_ITEMS,
  MenuItemId,
  MenuItemPreference,
  menuItemHasContent,
  Settings as SettingsType,
} from '../../Models/types';
import { useAppState } from '../../Context/AppStateContext';

interface MenuCustomizationSectionProps {
  settings: SettingsType;
  updateSettings: (updates: Partial<SettingsType>) => void;
}

const DRAG_TYPE = 'MENU_ITEM_ROW';

const MENU_ICONS: Record<MenuItemId, LucideIcon> = {
  'Full Sessions': Play,
  'Replay Buffer': History,
  Clips: Clapperboard,
  Settings: SettingsIcon,
};

interface RowProps {
  item: MenuItemPreference;
  index: number;
  isDefault: boolean;
  forceShownReason: 'content' | null;
  moveRow: (from: number, to: number) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onMoveBy: (id: MenuItemId, step: -1 | 1) => void;
  onToggleVisible: (id: MenuItemId) => void;
  onSetDefault: (id: MenuItemId) => void;
}

const MenuRow: React.FC<RowProps> = ({
  item,
  index,
  isDefault,
  forceShownReason,
  moveRow,
  onDragStart,
  onDragEnd,
  onMoveBy,
  onToggleVisible,
  onSetDefault,
}) => {
  const Icon = MENU_ICONS[item.id];
  const isSettings = item.id === 'Settings';
  const [visibilityCooldown, setVisibilityCooldown] = useState(false);

  const handleToggleVisible = () => {
    if (visibilityCooldown) return;
    setVisibilityCooldown(true);
    onToggleVisible(item.id);
    setTimeout(() => setVisibilityCooldown(false), 200);
  };

  const indexRef = useRef(index);
  const moveRowRef = useRef(moveRow);
  const onDragStartRef = useRef(onDragStart);
  const onDragEndRef = useRef(onDragEnd);
  useLayoutEffect(() => {
    indexRef.current = index;
    moveRowRef.current = moveRow;
    onDragStartRef.current = onDragStart;
    onDragEndRef.current = onDragEnd;
  });

  const [{ isDragging }, dragRef, dragPreviewRef] = useDrag(
    () => ({
      type: DRAG_TYPE,
      item: () => {
        onDragStartRef.current();
        return { index: indexRef.current };
      },
      end: () => {
        onDragEndRef.current();
      },
      collect: (monitor) => ({ isDragging: monitor.isDragging() }),
    }),
    [],
  );

  const [, dropRef] = useDrop(
    () => ({
      accept: DRAG_TYPE,
      hover: (dragged: { index: number }) => {
        if (dragged.index !== indexRef.current) {
          moveRowRef.current(dragged.index, indexRef.current);
          dragged.index = indexRef.current;
        }
      },
    }),
    [],
  );

  const rowRef = (node: HTMLDivElement | null) => {
    dragPreviewRef(node);
    dropRef(node);
  };

  const handleRef = (node: HTMLButtonElement | null) => {
    dragRef(node);
  };

  return (
    <div
      ref={rowRef}
      className={`flex items-center justify-between bg-base-200 rounded-lg py-2 px-3 border border-base-400 transition-opacity ${
        isDragging ? 'opacity-30' : 'opacity-100'
      } ${item.visible || isSettings ? '' : 'opacity-60'}`}
    >
      <div className="flex items-center gap-3 min-w-0">
        <button
          ref={handleRef}
          type="button"
          aria-label={`Reorder ${item.id}, position ${index + 1}. Drag, or use the up and down arrow keys.`}
          title="Drag, or use the arrow keys"
          onKeyDown={(event) => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
            event.preventDefault();
            const handle = event.currentTarget;
            onMoveBy(item.id, event.key === 'ArrowUp' ? -1 : 1);
            // Moving the row in the document drops its focus.
            requestAnimationFrame(() => {
              if (document.activeElement === document.body) handle.focus();
            });
          }}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded text-gray-400 hover:text-gray-200 cursor-grab active:cursor-grabbing"
        >
          <GripVertical className="w-4 h-4" />
        </button>
        <Icon className="w-5 h-5 text-gray-300 shrink-0" />
        <span className="truncate text-sm font-medium">{item.id}</span>
      </div>

      <div className="flex items-center gap-2">
        {forceShownReason === 'content' && (
          <span className="flex items-center gap-1 text-warning text-xs mr-1">
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>Still shown: it has content</span>
          </span>
        )}
        <button
          type="button"
          aria-label={`Open ${item.id} on launch`}
          aria-pressed={isDefault}
          title={isDefault ? 'Opens on launch' : 'Open this page on launch'}
          onClick={() => onSetDefault(item.id)}
          // Not disabled while it is the default: that would drop keyboard focus on selection.
          disabled={!item.visible && !isSettings}
          className={`p-2 rounded transition-colors ${
            isDefault
              ? 'text-primary cursor-default'
              : 'text-gray-300 hover:text-primary hover:bg-base-300 cursor-pointer disabled:cursor-default disabled:opacity-40 disabled:hover:text-gray-300 disabled:hover:bg-transparent'
          }`}
        >
          <Home
            className="w-4 h-4"
            fill={isDefault ? 'currentColor' : 'none'}
            strokeWidth={isDefault ? 2 : 1.75}
          />
        </button>
        <button
          type="button"
          aria-label={`Show ${item.id} in the sidebar`}
          aria-pressed={item.visible || isSettings}
          title={
            isSettings
              ? 'Settings is always shown'
              : item.visible
                ? 'Hide from the sidebar'
                : 'Show in the sidebar'
          }
          onClick={handleToggleVisible}
          disabled={isSettings}
          className={`p-2 rounded transition-colors ${
            isSettings
              ? 'cursor-default text-gray-500'
              : 'cursor-pointer text-gray-300 hover:text-primary hover:bg-base-300'
          }`}
        >
          {item.visible || isSettings ? (
            <Eye className="w-4 h-4" />
          ) : (
            <EyeOff className="w-4 h-4" />
          )}
        </button>
      </div>
    </div>
  );
};

const sameOrder = (a: MenuItemPreference[], b: MenuItemPreference[]) =>
  a.length === b.length && a.every((item, i) => item.id === b[i]?.id);

export default function MenuCustomizationSection({
  settings,
  updateSettings,
}: MenuCustomizationSectionProps) {
  const appState = useAppState();
  // Matches the backend fallback: 'Full Sessions' is not a customizable menu item, so
  // showing it as the default here would never round-trip.
  const defaultItem = settings.defaultMenuItem ?? 'Replay Buffer';

  const sourceItems: MenuItemPreference[] =
    settings.menuItems && settings.menuItems.length > 0 ? settings.menuItems : DEFAULT_MENU_ITEMS;

  const [localItems, setLocalItems] = useState<MenuItemPreference[]>(sourceItems);
  const localItemsRef = useRef(localItems);
  const isDraggingRef = useRef(false);

  useEffect(() => {
    localItemsRef.current = localItems;
  }, [localItems]);

  // Pull in external setting changes (visibility toggle, etc.) unless a drag is in progress.
  useEffect(() => {
    if (isDraggingRef.current) return;
    const next =
      settings.menuItems && settings.menuItems.length > 0 ? settings.menuItems : DEFAULT_MENU_ITEMS;
    setLocalItems(next);
  }, [settings.menuItems]);

  const moveRow = useCallback((from: number, to: number) => {
    const next = [...localItemsRef.current];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    // A quick drop ends the drag before React renders, and the drag end saves from this ref.
    localItemsRef.current = next;
    setLocalItems(next);
  }, []);

  const handleDragStart = useCallback(() => {
    isDraggingRef.current = true;
  }, []);

  const handleDragEnd = useCallback(() => {
    isDraggingRef.current = false;
    const latest = localItemsRef.current;
    const current =
      settings.menuItems && settings.menuItems.length > 0 ? settings.menuItems : DEFAULT_MENU_ITEMS;
    if (!sameOrder(latest, current)) {
      updateSettings({ menuItems: latest });
    }
  }, [settings.menuItems, updateSettings]);

  const moveBy = (id: MenuItemId, step: -1 | 1) => {
    const from = sourceItems.findIndex((item) => item.id === id);
    const to = from + step;
    if (from < 0 || to < 0 || to >= sourceItems.length) return;
    const next = [...sourceItems];
    next.splice(to, 0, ...next.splice(from, 1));
    updateSettings({ menuItems: next });
  };

  const toggleVisible = (id: MenuItemId) => {
    if (id === 'Settings') return;
    const next = sourceItems.map((item) =>
      item.id === id ? { ...item, visible: !item.visible } : item,
    );

    let nextDefault = defaultItem;
    const toggled = next.find((item) => item.id === id);
    if (toggled && !toggled.visible && defaultItem === id) {
      const newDefault = next.find((item) => item.visible);
      if (newDefault) nextDefault = newDefault.id;
    }

    updateSettings({
      menuItems: next,
      ...(nextDefault !== defaultItem ? { defaultMenuItem: nextDefault } : {}),
    });
  };

  const setDefault = (id: MenuItemId) => {
    if (id === defaultItem) return;
    const target = sourceItems.find((item) => item.id === id);
    if (!target || (!target.visible && id !== 'Settings')) return;
    updateSettings({ defaultMenuItem: id });
  };

  return (
    <section>
      <h3>Sidebar menu</h3>
      <p className="setting-help mb-4">
        Drag to reorder, or use the arrow keys on a handle. Hide pages you don&apos;t use and pick
        the one that opens on launch.
      </p>
      <div className="space-y-2">
        {localItems.map((item, index) => {
          const forceShownReason: 'content' | null =
            !item.visible && item.id !== 'Settings' && menuItemHasContent(item.id, appState.content)
              ? 'content'
              : null;
          return (
            <MenuRow
              key={item.id}
              item={item}
              index={index}
              isDefault={defaultItem === item.id}
              forceShownReason={forceShownReason}
              moveRow={moveRow}
              onDragStart={handleDragStart}
              onDragEnd={handleDragEnd}
              onMoveBy={moveBy}
              onToggleVisible={toggleVisible}
              onSetDefault={setDefault}
            />
          );
        })}
      </div>
    </section>
  );
}
