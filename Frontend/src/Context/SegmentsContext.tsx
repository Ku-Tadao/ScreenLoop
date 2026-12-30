import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { Segment } from '../Models/types';

interface SegmentsContextType {
  segments: Segment[];
  addSegment: (seg: Segment) => void;
  /** Merges the given fields, so a late thumbnail cannot undo a drag or an audio change. */
  updateSegment: (patch: Partial<Segment> & Pick<Segment, 'id'>) => void;
  updateSegmentsArray: Dispatch<SetStateAction<Segment[]>>;
  removeSegment: (id: number) => void;
  clearAllSegments: () => void;
}

/**
 * The audio settings to export a segment with. The export mixes the separate tracks and never uses
 * the Full Mix, so a segment set to the Full Mix would come out silent. The mix is the sum of those
 * tracks: ask for all of them, or for the untouched default audio when the volume is 100%.
 */
export const exportAudio = ({
  mutedAudioTracks: muted,
  audioTrackVolumes: volumes,
}: Pick<Segment, 'mutedAudioTracks' | 'audioTrackVolumes'>): Pick<
  Segment,
  'mutedAudioTracks' | 'audioTrackVolumes'
> => {
  if (!muted || muted.includes(0)) return { mutedAudioTracks: muted, audioTrackVolumes: volumes };
  const level = volumes?.[0] ?? 1;
  return level === 1
    ? {}
    : { audioTrackVolumes: Object.fromEntries(muted.map((index) => [index, level])) };
};

const SegmentsContext = createContext<SegmentsContextType | undefined>(undefined);

export const SegmentsProvider = ({ children }: { children: ReactNode }) => {
  const [segments, setSegments] = useState<Segment[]>([]);

  const addSegment = useCallback((seg: Segment) => {
    setSegments((prev) => [...prev, seg]);
  }, []);

  const updateSegment = useCallback<SegmentsContextType['updateSegment']>((patch) => {
    setSegments((prev) => prev.map((seg) => (seg.id === patch.id ? { ...seg, ...patch } : seg)));
  }, []);

  const removeSegment = useCallback((id: number) => {
    setSegments((prev) => prev.filter((seg) => seg.id !== id));
  }, []);

  const clearAllSegments = useCallback(() => setSegments([]), []);

  const value = useMemo(
    () => ({
      segments,
      addSegment,
      updateSegment,
      updateSegmentsArray: setSegments,
      removeSegment,
      clearAllSegments,
    }),
    [segments, addSegment, updateSegment, removeSegment, clearAllSegments],
  );

  return <SegmentsContext.Provider value={value}>{children}</SegmentsContext.Provider>;
};

export const useSegments = (): SegmentsContextType => {
  const context = useContext(SegmentsContext);
  if (!context) {
    throw new Error('useSegments must be used within a SegmentsProvider');
  }
  return context;
};
