import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { Segment, SegmentCardProps } from '../Models/types';
import { useDrag, useDrop } from 'react-dnd';
import { Headphones, X } from 'lucide-react';

const DRAG_TYPE = 'SEGMENT_CARD';

/** One row per audio track: on/off and volume. */
export function TrackMixer({
  tracks,
  isMuted,
  volumes,
  disabled,
  onToggle,
  onVolumeChange,
}: {
  tracks: { index: number; name: string }[];
  isMuted: (index: number) => boolean;
  volumes: Record<number, number>;
  disabled?: boolean;
  onToggle: (index: number) => void;
  onVolumeChange: (index: number, volume: number) => void;
}) {
  return tracks.map(({ index, name }) => {
    const muted = isMuted(index);
    const vol = volumes[index] ?? 1;
    const label = name.replace(' (Default)', '');
    const fill = (muted ? 0 : vol) * 100;
    return (
      <fieldset
        key={index}
        disabled={disabled}
        className="flex items-center justify-between min-w-0 gap-2 disabled:opacity-50"
      >
        <label className="flex flex-1 items-center gap-2 min-w-0 py-1 cursor-pointer" title={label}>
          <input
            type="checkbox"
            checked={!muted}
            onChange={() => onToggle(index)}
            className="checkbox checkbox-primary checkbox-xs shrink-0"
          />
          <span className="text-xs text-white/80 truncate select-none">{label}</span>
        </label>
        <input
          type="range"
          min="0"
          max="1"
          step="0.02"
          aria-label={`${label} volume`}
          value={vol}
          onChange={(e) => onVolumeChange(index, parseFloat(e.target.value))}
          className={`w-16 h-1 shrink-0 rounded-lg appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-accent ${muted ? '[&::-webkit-slider-thumb]:w-0 [&::-webkit-slider-thumb]:h-0' : '[&::-webkit-slider-thumb]:w-2 [&::-webkit-slider-thumb]:h-2'}`}
          style={{
            backgroundImage: `linear-gradient(to right, var(--color-accent) ${fill}%, #4b5563 ${fill}%)`,
          }}
        />
        <span className="shrink-0 text-[10px] text-white/50 w-7 text-right tabular-nums">
          {Math.round(vol * 100)}%
        </span>
      </fieldset>
    );
  });
}

/** Headphones button of one segment with its mixer, on the timeline and on the card. */
export function SegmentAudioButton({
  segment,
  audioTrackNames,
  label,
  className,
  onOpenChange,
  onMutedChange,
  onVolumesChange,
}: {
  segment: Segment;
  audioTrackNames: string[];
  label: string;
  className: string;
  onOpenChange?: (open: boolean) => void;
  onMutedChange: (id: number, mutedTracks: number[]) => void;
  onVolumesChange?: (id: number, volumes: Record<number, number>) => void;
}) {
  const menuId = useId();
  const [isOpen, setIsOpen] = useState(false);
  // A segment without a mix of its own plays the default one: every track, but not the Full Mix
  const muted = segment.mutedAudioTracks ?? [0];
  const volumes = segment.audioTrackVolumes ?? {};

  const toggleTrack = (index: number) => {
    let next: number[];
    if (!muted.includes(index)) next = [...muted, index];
    // The Full Mix already holds every track, so it never plays together with them
    else if (index === 0) next = audioTrackNames.map((_, i) => i).filter((i) => i !== 0);
    else next = [...muted.filter((i) => i !== index && i !== 0), 0];
    onMutedChange(segment.id, next);
  };

  return (
    <>
      <button
        type="button"
        popoverTarget={menuId}
        title="Segment audio"
        aria-label={`Audio of segment ${label}`}
        className={`${className} ${isOpen ? 'opacity-100!' : ''}`}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <Headphones />
      </button>
      <div
        id={menuId}
        popover="auto"
        className="popover-menu ed-mixer"
        onBeforeToggle={(e) => {
          if (e.newState === 'open') setIsOpen(true);
        }}
        onToggle={(e) => {
          setIsOpen(e.newState === 'open');
          onOpenChange?.(e.newState === 'open');
        }}
        // It sits inside the segment, where a press would seek, drag or remove it
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.stopPropagation()}
      >
        {isOpen && (
          <TrackMixer
            tracks={audioTrackNames.map((name, index) => ({ index, name }))}
            isMuted={(index) => muted.includes(index)}
            volumes={volumes}
            onToggle={toggleTrack}
            onVolumeChange={(index, volume) =>
              onVolumesChange?.(segment.id, { ...volumes, [index]: volume })
            }
          />
        )}
      </div>
    </>
  );
}

const SegmentCard: React.FC<SegmentCardProps> = React.memo(
  ({
    segment,
    index,
    moveCard,
    formatTime,
    isHovered,
    setHoveredSegmentId,
    removeSegment,
    audioTrackNames,
    onMutedAudioTracksChange,
    onAudioTrackVolumesChange,
  }) => {
    const [isAudioMenuOpen, setIsAudioMenuOpen] = useState(false);

    const indexRef = useRef(index);
    const moveCardRef = useRef(moveCard);
    useLayoutEffect(() => {
      indexRef.current = index;
      moveCardRef.current = moveCard;
    });

    const [{ isDragging }, dragRef] = useDrag(
      () => ({
        type: DRAG_TYPE,
        item: { index },
        // The audio menu sits inside the card, so its sliders would drag the card along
        canDrag: !isAudioMenuOpen,
        collect: (monitor) => ({
          isDragging: monitor.isDragging(),
        }),
      }),
      [index, isAudioMenuOpen],
    );

    const [, dropRef] = useDrop(
      () => ({
        accept: DRAG_TYPE,
        hover: (item: { index: number }) => {
          if (item.index !== indexRef.current) {
            moveCardRef.current(item.index, indexRef.current);
            item.index = indexRef.current;
          }
        },
      }),
      [],
    );

    const dragDropRef = (node: HTMLDivElement | null) => {
      dragRef(node);
      dropRef(node);
    };

    const { startTime, endTime, thumbnailDataUrl, isLoading } = segment;
    const timeRange = `${formatTime(startTime)} - ${formatTime(endTime)}`;

    return (
      <div
        ref={dragDropRef}
        className={`mb-2 cursor-move w-full aspect-video relative rounded-xl bg-base-100 text-screen-muted transition-[outline-color,opacity] duration-150 outline ${isHovered ? 'outline-primary' : 'outline-base-400'}`}
        style={{ opacity: isDragging ? 0.3 : 1 }}
        onMouseEnter={() => setHoveredSegmentId(segment.id)}
        onMouseLeave={() => setHoveredSegmentId(null)}
        onContextMenu={(e) => {
          e.preventDefault();
          removeSegment(segment.id);
        }}
      >
        {thumbnailDataUrl ? (
          <img
            src={thumbnailDataUrl}
            alt=""
            draggable={false}
            className={`w-full h-full object-cover rounded-xl transition-opacity duration-150 ${isLoading ? 'opacity-50' : ''}`}
          />
        ) : (
          <div className="flex items-center justify-center w-full h-full text-xs">
            {isLoading ? <span className="loading loading-spinner loading-md" /> : 'No preview'}
          </div>
        )}
        <div className="absolute bottom-2 right-2 bg-black/75 text-white text-xs tabular-nums px-2 py-1 rounded">
          {timeRange}
        </div>
        <button
          onClick={() => removeSegment(segment.id)}
          title="Remove segment (Ctrl+Z brings it back)"
          aria-label={`Remove segment ${timeRange}`}
          className={`absolute top-1.5 left-1.5 flex items-center justify-center w-6 h-6 rounded transition-opacity cursor-pointer bg-black/75 text-white/80 hover:text-white hover:bg-black/90 focus-visible:opacity-100 ${isHovered ? 'opacity-100' : 'opacity-0'}`}
        >
          <X className="w-3.5 h-3.5" />
        </button>

        {audioTrackNames && audioTrackNames.length > 1 && onMutedAudioTracksChange && (
          <SegmentAudioButton
            segment={segment}
            audioTrackNames={audioTrackNames}
            label={timeRange}
            className={`absolute top-1.5 right-1.5 flex items-center justify-center w-6 h-6 rounded transition-all cursor-pointer bg-black/75 text-white/80 hover:text-white hover:bg-black/90 focus-visible:opacity-100 [&_svg]:size-3.5 ${isHovered ? 'opacity-100' : 'opacity-0'}`}
            onOpenChange={setIsAudioMenuOpen}
            onMutedChange={onMutedAudioTracksChange}
            onVolumesChange={onAudioTrackVolumesChange}
          />
        )}
      </div>
    );
  },
);

export default SegmentCard;
