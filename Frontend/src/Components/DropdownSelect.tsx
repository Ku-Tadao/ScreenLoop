import React, { useId, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { motion } from 'framer-motion';

export interface DropdownItem {
  value: string;
  label: React.ReactNode;
}

interface DropdownSelectProps {
  items: DropdownItem[];
  value: string | undefined;
  onChange: (value: string) => void;
  placeholder?: React.ReactNode;
  buttonClassName?: string;
  menuClassName?: string;
  itemClassName?: string;
  disabled?: boolean;
  align?: 'start' | 'end';
  size?: 'sm' | 'md' | 'lg';
  ariaLabel?: string;
}

const MENU_MAX_HEIGHT = 260;

export default function DropdownSelect({
  items,
  value,
  onChange,
  placeholder = 'Select',
  buttonClassName,
  menuClassName,
  // ✅ use important prefix BEFORE the utility (`!text-primary`)
  itemClassName = 'justify-start text-left text-sm font-medium hover:bg-white/5 focus:bg-white/10 rounded-md transition-colors duration-150',
  disabled = false,
  align = 'end',
  size = 'md',
  ariaLabel,
}: DropdownSelectProps) {
  // A saved value can be missing from the list (edited settings file, unplugged device).
  // Show it rather than the placeholder, which would look like nothing is set.
  const options =
    value && !items.some((item) => item.value === value)
      ? [{ value, label: value }, ...items]
      : items;
  const selectedIndex = options.findIndex((item) => item.value === value);
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const typedRef = useRef({ text: '', at: 0 });
  const menuId = useId();
  const [openDirection, setOpenDirection] = useState<'down' | 'up'>('down');
  const [menuMaxHeight, setMenuMaxHeight] = useState(MENU_MAX_HEIGHT);

  const optionCount = options.length;
  const computeMenuFit = React.useCallback(() => {
    const btn = buttonRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const margin = 16;
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    // Rows are about 36px high. Only the choice of side depends on this estimate.
    const wanted = Math.min(MENU_MAX_HEIGHT, optionCount * 36 + 18);
    const up = spaceBelow < wanted && spaceAbove > spaceBelow;
    setOpenDirection(up ? 'up' : 'down');
    setMenuMaxHeight(
      Math.min(MENU_MAX_HEIGHT, Math.max(120, Math.floor(up ? spaceAbove : spaceBelow))),
    );
  }, [optionCount]);

  React.useEffect(() => {
    if (!isOpen) return;
    window.addEventListener('resize', computeMenuFit);
    window.addEventListener('scroll', computeMenuFit, true);
    return () => {
      window.removeEventListener('resize', computeMenuFit);
      window.removeEventListener('scroll', computeMenuFit, true);
    };
  }, [isOpen, computeMenuFit]);

  React.useEffect(() => {
    // Only listen while open. The settings page renders a dozen of these, and a closed
    // dropdown has nothing to dismiss.
    if (!isOpen) return;

    function onDocMouseDown(e: MouseEvent) {
      if (!containerRef.current?.contains(e.target as Node)) setIsOpen(false);
    }
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [isOpen]);

  const open = () => {
    computeMenuFit();
    setIsOpen(true);
  };

  const close = () => {
    buttonRef.current?.focus();
    setIsOpen(false);
  };

  const onMenuKeyDown = (event: React.KeyboardEvent) => {
    const focused = optionRefs.current.findIndex((option) => option === document.activeElement);
    let next = -1;
    if (event.key === 'Tab') {
      // The browser moves on from the trigger, so Shift+Tab does not stop there with an open menu.
      close();
      return;
    } else if (event.key === 'Escape') {
      close();
    } else if (event.key === 'ArrowDown') {
      next = (focused + 1) % optionCount;
    } else if (event.key === 'ArrowUp') {
      next = (Math.max(focused, 0) - 1 + optionCount) % optionCount;
    } else if (event.key === 'Home') {
      next = 0;
    } else if (event.key === 'End') {
      next = optionCount - 1;
    } else if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.altKey) {
      const typed = typedRef.current;
      typed.text = (event.timeStamp - typed.at < 600 ? typed.text : '') + event.key.toLowerCase();
      typed.at = event.timeStamp;
      // A new letter searches after the focused option, so repeating it steps through matches.
      const start = Math.max(focused, 0) + (typed.text.length === 1 ? 1 : 0);
      for (let i = 0; i < optionCount && next < 0; i++) {
        const index = (start + i) % optionCount;
        if (optionRefs.current[index]?.textContent?.toLowerCase().startsWith(typed.text))
          next = index;
      }
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (next >= 0) optionRefs.current[next]?.focus();
  };

  const sizeBtn = size === 'sm' ? 'btn-sm' : size === 'lg' ? 'btn-lg' : '';
  const computedMenuClassName =
    menuClassName ??
    `dropdown-content menu menu-md bg-base-300 border border-base-400 rounded-box z-[999] w-full p-2 ${openDirection === 'up' ? 'mb-1' : 'mt-1'} shadow flex-nowrap outline-none`;

  return (
    <div
      ref={containerRef}
      className={`dropdown w-full ${align === 'end' ? 'dropdown-end' : ''} ${openDirection === 'up' ? 'dropdown-top' : ''} ${isOpen ? 'dropdown-open' : ''}`}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setIsOpen(false);
      }}
    >
      {/* Trigger */}
      <button
        ref={buttonRef}
        type="button"
        // As a combobox its text is announced as the value next to ariaLabel.
        role="combobox"
        aria-controls={isOpen ? menuId : undefined}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        disabled={disabled}
        className={buttonClassName ?? `btn border-base-400 w-full justify-between ${sizeBtn}`}
        onClick={() => (isOpen ? setIsOpen(false) : open())}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            open();
          } else if (event.key === 'Escape' && isOpen) {
            event.stopPropagation();
            setIsOpen(false);
          }
        }}
      >
        <span className="flex-1 text-left truncate text-base-content font-medium">
          {options[selectedIndex]?.label ?? placeholder}
        </span>
        <motion.span
          aria-hidden
          className="ml-2 inline-flex items-center"
          animate={{ rotate: isOpen ? 180 : 0 }}
          transition={{ duration: 0.15 }}
        >
          <ChevronDown size={18} />
        </motion.span>
      </button>

      {/* Menu (DaisyUI v5 structure) */}
      {isOpen && (
        <ul
          id={menuId}
          role="listbox"
          aria-label={ariaLabel}
          // Focusable so that dragging the scrollbar keeps focus inside and the menu open.
          tabIndex={-1}
          className={computedMenuClassName}
          style={{ maxHeight: `${menuMaxHeight}px`, overflowY: 'auto' }}
          onKeyDown={onMenuKeyDown}
        >
          {options.map((item, index) => {
            const isActive = index === selectedIndex;
            return (
              <li key={item.value} role="none" className="w-full">
                <button
                  ref={(element) => {
                    optionRefs.current[index] = element;
                  }}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  // Options mount when the menu opens, so this moves focus into the open menu.
                  autoFocus={index === Math.max(0, selectedIndex)}
                  aria-selected={isActive}
                  className={`${itemClassName} ${isActive ? 'active !text-primary' : 'text-base-content'} w-full`}
                  onClick={() => {
                    close();
                    if (!isActive) onChange(item.value);
                  }}
                >
                  {item.label}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
