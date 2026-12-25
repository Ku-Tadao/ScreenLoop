import {
  createContext,
  useCallback,
  useContext,
  useState,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';
import { sendMessageToBackend } from '../Utils/MessageUtils';
import { useSegments } from './SegmentsContext';
import { useSettings } from './SettingsContext';
import { Segment } from '../Models/types';

export interface ClippingProgress {
  id: number;
  progress: number;
  segments: Segment[];
  error?: string;
}

interface ClippingContextType {
  clippingProgress: Record<number, ClippingProgress>;
  cancelClip: (id: number) => void;
}

const ClippingContext = createContext<ClippingContextType | undefined>(undefined);

export function ClippingProvider({ children }: { children: ReactNode }) {
  const [clippingProgress, setClippingProgress] = useState<Record<number, ClippingProgress>>({});
  const suppressedIds = useRef<Set<number>>(new Set());
  const { removeSegment } = useSegments();
  const settings = useSettings();

  useEffect(() => {
    const handleWebSocketMessage = (event: CustomEvent<{ method: string; content: any }>) => {
      const { method, content } = event.detail;

      if (method === 'ClipProgress') {
        const progress = content as ClippingProgress;

        // Suppress messages for cancelled clips
        if (suppressedIds.current.has(progress.id)) {
          return;
        }

        setClippingProgress((prev) => ({
          ...prev,
          [progress.id]: progress,
        }));

        if (progress.progress === 100) {
          // If setting is enabled, remove all segments that were in the clip
          if (
            settings.clipClearSegmentsAfterCreatingClip &&
            progress.segments &&
            progress.segments.length > 0
          ) {
            // Remove each segment that was included in the clip
            progress.segments.forEach((segment) => {
              removeSegment(segment.id);
            });
          }

          setClippingProgress((prev) => {
            const { [progress.id]: _, ...rest } = prev;
            return rest;
          });
        } else if (progress.progress === -1) {
          // Error occurred - keep in progress list briefly to show error, then remove
          console.error('Clip creation failed:', progress.error);
          setTimeout(() => {
            setClippingProgress((prev) => {
              const { [progress.id]: _, ...rest } = prev;
              return rest;
            });
          }, 5000); // Remove after 5 seconds so user can see the error
        }
      }
    };

    window.addEventListener('websocket-message', handleWebSocketMessage as EventListener);
    return () => {
      window.removeEventListener('websocket-message', handleWebSocketMessage as EventListener);
    };
  }, [settings.clipClearSegmentsAfterCreatingClip, removeSegment]);

  const cancelClip = useCallback((id: number) => {
    suppressedIds.current.add(id);
    sendMessageToBackend('CancelClip', { id });
    setClippingProgress((prev) => {
      const { [id]: _, ...rest } = prev;
      return rest;
    });
  }, []);

  // This provider re-renders on every segment edit; the memo keeps its consumers out of that.
  const contextValue = useMemo(
    () => ({ clippingProgress, cancelClip }),
    [clippingProgress, cancelClip],
  );

  return <ClippingContext.Provider value={contextValue}>{children}</ClippingContext.Provider>;
}

export function useClipping() {
  const context = useContext(ClippingContext);
  if (!context) {
    throw new Error('useClipping must be used within a ClippingProvider');
  }
  return context;
}
