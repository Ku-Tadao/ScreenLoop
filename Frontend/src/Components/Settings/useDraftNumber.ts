import { useState, type SyntheticEvent } from 'react';

interface Limits {
  min: number;
  max: number;
  step?: number;
}

// null means "not a usable number": the caller keeps the saved value.
export function parseDraft(text: string, { min, max, step = 1 }: Limits): number | null {
  const parsed = text.trim() === '' ? NaN : Number(text);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(max, Math.max(min, Number.isInteger(step) ? Math.round(parsed) : parsed));
}

/**
 * Keeps typing and dragging local and commits once when the edit ends. Every settings update
 * sends the whole settings object, and a Settings message from the backend can arrive mid-edit.
 */
export function useDraftNumber(value: number, onCommit: (next: number) => void, limits: Limits) {
  const [draft, setDraft] = useState<string | null>(null);

  const commit = (event: SyntheticEvent<HTMLInputElement>) => {
    if (draft === null) return;
    const next = parseDraft(event.currentTarget.value, limits);
    setDraft(null);
    if (next !== null && next !== value) onCommit(next);
  };

  const shared = {
    min: limits.min,
    max: limits.max,
    step: limits.step ?? 1,
    value: draft ?? value,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.target.value),
    onBlur: commit,
  };

  return {
    /** The value being edited, for live readouts. */
    current: (draft === null ? null : parseDraft(draft, limits)) ?? value,
    range: {
      ...shared,
      type: 'range',
      onMouseUp: commit,
      onTouchEnd: commit,
      onKeyUp: commit,
    },
    number: {
      ...shared,
      type: 'number',
      onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'Enter') commit(event);
        else if (event.key === 'Escape') setDraft(null);
      },
      // Scrolling the page over a focused number input would change its value.
      onWheel: (event: React.WheelEvent<HTMLInputElement>) => event.currentTarget.blur(),
    },
  };
}
