import React, {
  useRef,
  useState,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useCallback,
} from 'react';
import { Content, BookmarkType, Segment, Bookmark } from '../Models/types';
import { sendMessageToBackend } from '../Utils/MessageUtils';
import { frameUrl, videoUrl, waveformUrl } from '../Utils/MediaUrls';
import { useSettings, useSettingsUpdater } from '../Context/SettingsContext';
import { useAppState } from '../Context/AppStateContext';
import { openFileLocation } from '../Utils/FileUtils';
import { useSelectedVideo } from '../Context/SelectedVideoContext';
import { useSegments } from '../Context/SegmentsContext';
import { useClipping } from '../Context/ClippingContext';
import { useWebSocketContext } from '../Context/WebSocketContext';
import type { LucideIcon } from 'lucide-react';
import { Icon } from 'lucide-react';
import { crosshair2Dot, soccerBall } from '@lucide/lab';
import {
  Trash2,
  SquarePlus,
  Bookmark as BookmarkIcon,
  BookmarkPlus,
  Clapperboard,
  HeartHandshake,
  Swords,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
  Volume1,
  Maximize,
  Minimize,
  ArrowLeft,
  Skull,
  Plus,
  Minus,
  ZoomIn,
  ZoomOut,
  Headphones,
  Copy,
  Check,
} from 'lucide-react';
import SegmentCard from '../Components/SegmentCard';
import { useAudioTracks } from '../Hooks/useAudioTracks';
import Button from '../Components/Button';
import DropdownSelect from '../Components/DropdownSelect';

const clipSizeOptions = [
  { value: '', label: 'No size limit' },
  { value: '20', label: '20 MB' },
  { value: '50', label: '50 MB' },
  { value: '100', label: '100 MB' },
  { value: 'custom', label: 'Custom size' },
];

const Crosshair2Dot = React.forwardRef<SVGSVGElement, React.ComponentProps<typeof Icon>>(
  (props, ref) => <Icon {...props} ref={ref} iconNode={crosshair2Dot} />,
) as LucideIcon;

const SoccerBall = React.forwardRef<SVGSVGElement, React.ComponentProps<typeof Icon>>(
  (props, ref) => <Icon {...props} ref={ref} iconNode={soccerBall} />,
) as LucideIcon;

// Converts time string in format "HH:MM:SS.mmm" to seconds
const timeStringToSeconds = (timeStr: string): number => {
  const [time, milliseconds] = timeStr.split('.');
  const [hours, minutes, seconds] = time.split(':').map(Number);
  return hours * 3600 + minutes * 60 + seconds + (milliseconds ? Number(`0.${milliseconds}`) : 0);
};

// Render waveform bars onto a canvas for a given pixel range [regionLeft, regionLeft + canvas.width).
// peaksMax is the loudest absolute peak in the whole clip; bars are scaled against it so
// the loudest moment fills the canvas height regardless of the recording's overall level.
function renderWaveformRegion(
  canvas: HTMLCanvasElement,
  peaks: number[],
  peaksMax: number,
  totalWidth: number,
  regionLeft: number,
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#49515b';

  const columns = Math.floor(peaks.length / 2);
  if (columns === 0) return;
  const barWidth = totalWidth / columns;
  const denom = peaksMax > 0 ? peaksMax : 128;
  const maxBarHeight = height * 0.8;

  for (let px = 0; px < width; px++) {
    const worldX = regionLeft + px;
    const colStart = Math.max(0, Math.floor(worldX / barWidth));
    const colEnd = Math.min(columns, Math.ceil((worldX + 1) / barWidth));

    let maxAmp = 0;
    for (let i = colStart; i < colEnd; i++) {
      const amp = Math.max(Math.abs(peaks[i * 2]), Math.abs(peaks[i * 2 + 1]));
      if (amp > maxAmp) maxAmp = amp;
    }

    const amplitude = Math.min(1, maxAmp / denom);
    const barHeight = Math.max(1, amplitude * maxBarHeight);
    ctx.fillRect(px, height - barHeight, 1, barHeight);
  }
}

// Format time in seconds to "HH:MM:SS" when needed, otherwise "MM:SS"
const formatTime = (time: number) => {
  const totalSeconds = Math.max(0, Math.floor(time));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours.toString()}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
  }
  return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
};

// Ruler steps in seconds, each with the number of parts its minor ticks split it into.
const RULER_STEPS = [
  [0.1, 5],
  [0.2, 4],
  [0.5, 5],
  [1, 5],
  [2, 4],
  [5, 5],
  [10, 5],
  [15, 3],
  [30, 3],
  [60, 4],
  [120, 4],
  [300, 5],
  [600, 5],
  [900, 3],
  [1800, 3],
  [3600, 4],
  [7200, 4],
] as const;
const MIN_LABEL_SPACING = 64;
const MIN_BOOKMARK_SPACING = 26;

// Only the visible page and its neighbours are drawn: at 500x zoom a full ruler is thousands of ticks.
const TimelineRuler = React.memo(function TimelineRuler({
  duration,
  pixelsPerSecond,
  page,
  pageWidth,
}: {
  duration: number;
  pixelsPerSecond: number;
  page: number;
  pageWidth: number;
}) {
  if (duration <= 0 || pixelsPerSecond <= 0) return null;
  const [step, parts] =
    RULER_STEPS.find(([seconds]) => seconds * pixelsPerSecond >= MIN_LABEL_SPACING) ??
    RULER_STEPS[RULER_STEPS.length - 1];
  const width = step * pixelsPerSecond;
  const total = duration * pixelsPerSecond;
  const first = Math.max(0, Math.floor(((page - 1) * pageWidth) / width));
  const last = Math.min(Math.ceil(total / width), Math.ceil(((page + 2) * pageWidth) / width));

  return Array.from({ length: Math.max(0, last - first) }, (_, i) => {
    const index = first + i;
    const left = index * width;
    const time = Math.round(index * step * 10) / 10;
    return (
      <div
        key={index}
        className="ed-ruler-step"
        style={{ left, width, backgroundSize: `${width / parts}px 5px` }}
      >
        {index > 0 && left < total - MIN_LABEL_SPACING / 2 && (
          <span>
            {formatTime(time)}
            {step < 1 && `.${Math.round((time % 1) * 10)}`}
          </span>
        )}
      </div>
    );
  });
});

// Mouse clicks leave the focus on the page, so Space keeps meaning play/pause instead of pressing
// the last clicked button again. Tab focus is not affected.
const keepKeysOnPlayer = (event: React.MouseEvent) => {
  const button = (event.target as Element).closest('button');
  if (!button || button.matches('[aria-haspopup="listbox"], [role="option"]')) return;
  event.preventDefault();
  (document.activeElement as HTMLElement | null)?.blur();
};

// Outside the component: the purity lint rule takes a Date.now() in its click handler for a render call.
const newSegmentId = () => Date.now();

const PLAYBACK_SPEEDS = [0.25, 0.5, 1, 1.5, 2] as const;
const formatPlaybackRateLabel = (rate: number) => `${rate}x`;

const DEFAULT_ICON_MAPPING: Record<BookmarkType, LucideIcon> = {
  Manual: BookmarkIcon,
  Kill: Crosshair2Dot,
  Goal: SoccerBall,
  Assist: HeartHandshake,
  Death: Skull,
};

const GAME_ICON_OVERRIDES: Record<number, Partial<Record<BookmarkType, LucideIcon>>> = {
  115: { Kill: Swords }, // League of Legends
};

function getIconMapping(igdbId?: number): Record<BookmarkType, LucideIcon> {
  if (igdbId && GAME_ICON_OVERRIDES[igdbId]) {
    return { ...DEFAULT_ICON_MAPPING, ...GAME_ICON_OVERRIDES[igdbId] };
  }
  return DEFAULT_ICON_MAPPING;
}

function TopInfoBar({ video }: { video: Content }) {
  const { setSelectedVideo } = useSelectedVideo();
  const created = new Date(video.createdAt);
  const isValidDate = !isNaN(created.getTime());
  const locale = Intl.DateTimeFormat().resolvedOptions().locale?.toLowerCase() || '';
  const isUS = locale.includes('-us');
  const createdDateStr = !isValidDate
    ? video.createdAt
    : isUS
      ? created.toLocaleDateString('en-US', { year: 'numeric', month: '2-digit', day: '2-digit' })
      : `${created.getFullYear()}-${String(created.getMonth() + 1).padStart(2, '0')}-${String(created.getDate()).padStart(2, '0')}`;

  const createdTimeStr = !isValidDate
    ? ''
    : created.toLocaleTimeString(isUS ? 'en-US' : undefined, {
        hour: '2-digit',
        minute: '2-digit',
        hour12: isUS,
      });

  return (
    <div className="editor-heading flex items-center gap-3 pb-4 mb-3 text-xs text-screen-muted border-b border-screen-line shrink-0">
      <Button
        variant="ghost"
        size="xs"
        className="h-9 min-h-0 px-2"
        onClick={() => setSelectedVideo(null)}
        aria-label="Back"
      >
        <ArrowLeft className="w-4 h-4" />
      </Button>
      <div className="min-w-0 flex-1">
        <h1 className="mb-1 truncate text-base font-semibold text-base-content">
          {video.title || video.game || video.fileName}
        </h1>
        <div className="flex items-center gap-2 overflow-hidden">
          <span className="whitespace-nowrap">
            Created: {createdDateStr}
            {createdTimeStr ? ` ${createdTimeStr}` : ''}
          </span>
          <span>•</span>
          <span className="whitespace-nowrap">Size: {video.fileSize}</span>
          <span>•</span>
          <span className="flex items-center gap-1 min-w-0">
            <span className="whitespace-nowrap">Location:</span>
            <button
              className="text-gray-300 cursor-pointer hover:underline hover:text-gray-200 truncate"
              onClick={() => openFileLocation(video.filePath)}
              title={video.filePath}
            >
              {video.filePath}
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}

// Fetches a video frame from the backend. A data URL is freed together with its segment; an object
// URL would have to be revoked wherever a segment can be replaced, removed or cleared.
const fetchThumbnailAtTime = async (videoPath: string, timeInSeconds: number): Promise<string> => {
  // Whole milliseconds: the backend does not accept exponents such as 1e-7.
  const response = await fetch(frameUrl(videoPath, Math.round(timeInSeconds * 1000) / 1000));

  if (!response.ok) {
    throw new Error(`Failed to fetch thumbnail: ${response.statusText}`);
  }

  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
};

// App re-renders on every backend state push (several a second while recording). The editor only
// needs the cache folder from that state, so the memo keeps the rest of the pushes out.
// It memoizes the element because React.memo would freeze the editor's handlers: React 19.2 does not
// update useEffectEvent callbacks inside a memo component.
export default function VideoComponent({ video }: { video: Content }) {
  const { cacheFolder } = useAppState();
  return useMemo(
    () => <VideoEditor video={video} cacheFolder={cacheFolder} />,
    [video, cacheFolder],
  );
}

function VideoEditor({ video, cacheFolder }: { video: Content; cacheFolder: string }) {
  // Context hooks
  const settings = useSettings();
  const updateSettings = useSettingsUpdater();
  const {
    segments,
    addSegment,
    updateSegment,
    removeSegment,
    updateSegmentsArray,
    clearAllSegments,
  } = useSegments();
  const { clippingProgress } = useClipping();
  const { isConnected } = useWebSocketContext();

  // Refs
  const videoRef = useRef<HTMLVideoElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const playerContainerRef = useRef<HTMLDivElement>(null);
  const latestDraggedSegmentRef = useRef<Pick<Segment, 'id' | 'startTime'> | null>(null);
  const markerRef = useRef<HTMLDivElement>(null);
  const seekBarRef = useRef<HTMLInputElement>(null);
  const timeLabelRef = useRef<HTMLSpanElement>(null);
  const pendingScrollRef = useRef<number | null>(null);
  const zoomAnimationRef = useRef<number>(0);
  const speedButtonRef = useRef<HTMLButtonElement | null>(null);
  const speedDropdownRef = useRef<HTMLDivElement | null>(null);
  const waveformCanvasRef = useRef<HTMLCanvasElement>(null);
  const peaksRef = useRef<number[] | null>(null);
  const peaksMaxRef = useRef<number>(128);
  const waveformStateRef = useRef({ pixelsPerSecond: 0, duration: 0 });
  const waveformBufferRef = useRef({ regionLeft: 0, regionRight: 0 });

  // Audio tracks
  const audioTracks = useAudioTracks(videoRef, video);
  const [bookmarks, setBookmarks] = useState(video.bookmarks);
  const [showAudioTracks, setShowAudioTracks] = useState(false);
  const [timelineAudioMenu, setTimelineAudioMenu] = useState<{
    segId: number;
    x: number;
    y: number;
    flipUp: boolean;
    visible: boolean;
  } | null>(null);

  // Video state
  const currentTimeRef = useRef(0);
  const [duration, setDuration] = useState(0);
  const [zoom, setZoom] = useState(1);

  // Scale and pan state for zooming into the video element itself
  const [videoScale, setVideoScale] = useState(1);
  const [videoTranslate, setVideoTranslate] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);
  const videoPanStartRef = useRef<{ x: number; y: number } | null>(null);
  const panMovedRef = useRef(false);
  const videoScaleRef = useRef<number>(videoScale);

  useEffect(() => {
    videoScaleRef.current = videoScale;
  }, [videoScale]);

  // Close speed menu when clicking outside or pressing Escape
  useEffect(() => {
    if (!showSpeedMenu) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (!speedDropdownRef.current?.contains(event.target as Node)) {
        setShowSpeedMenu(false);
        speedButtonRef.current?.blur();
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowSpeedMenu(false);
        speedButtonRef.current?.blur();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [showSpeedMenu]);

  // Close timeline audio menu when clicking outside
  useEffect(() => {
    if (!timelineAudioMenu?.visible) return;
    const handleClickOutside = () =>
      setTimelineAudioMenu((prev) => (prev ? { ...prev, visible: false } : null));
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [timelineAudioMenu?.visible]);

  // Clamp translation so the video remains at least partially visible
  const clampTranslate = (t: { x: number; y: number }) => {
    const el = playerContainerRef.current;
    const vid = videoRef.current;
    if (!el || !vid) return t;
    const vw = el.clientWidth;
    const vh = el.clientHeight;
    const sw = vid.clientWidth * videoScaleRef.current;
    const sh = vid.clientHeight * videoScaleRef.current;

    // Horizontal clamp: if video wider than container, allow panning between left and right edges.
    // Otherwise center horizontally.
    let minX: number;
    let maxX: number;
    if (sw > vw) {
      minX = vw - sw; // video right edge aligns with container right
      maxX = 0; // video left edge aligns with container left
    } else {
      // center
      minX = maxX = (vw - sw) / 2;
    }

    // Vertical clamp: enforce the requested rules.
    // - when panning down, if top of video moves below top of parent, clip to top (y <= 0)
    // - when panning up, if bottom of video moves above bottom of parent, clip to bottom (y >= vh - sh)
    let minY: number;
    let maxY: number;
    if (sh > vh) {
      minY = vh - sh; // bottom of video aligned with bottom of parent
      maxY = 0; // top of video aligned with top of parent
    } else {
      // center vertically
      minY = maxY = (vh - sh) / 2;
    }

    return {
      x: Math.max(minX, Math.min(maxX, t.x)),
      y: Math.max(minY, Math.min(maxY, t.y)),
    };
  };

  const clampVideoScale = (s: number) => Math.min(Math.max(s, 1), 4);

  // Change video scale around a point given in player pixels, by default the center
  const applyVideoScale = (desiredScale: number, focusPoint?: { x: number; y: number }) => {
    const videoEl = videoRef.current;
    if (!videoEl) return;

    const previousScale = videoScaleRef.current || 1;
    const nextScale = clampVideoScale(desiredScale);
    if (previousScale === nextScale) return;

    const cx = focusPoint?.x ?? videoEl.clientWidth / 2;
    const cy = focusPoint?.y ?? videoEl.clientHeight / 2;
    const ratio = nextScale / previousScale;

    videoScaleRef.current = nextScale;
    setVideoScale(nextScale);
    setVideoTranslate((prev) => {
      if (nextScale === 1) {
        return { x: 0, y: 0 };
      }

      const x = prev.x - (cx - prev.x) * (ratio - 1);
      const y = prev.y - (cy - prev.y) * (ratio - 1);
      return clampTranslate({ x, y });
    });
  };

  // Wheel zoom handler for the video element (use Ctrl/Meta to activate)
  const onVideoWheel = useEffectEvent((e: WheelEvent) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const player = playerContainerRef.current;
    if (!player) return;
    const rect = player.getBoundingClientRect();
    const factor = e.deltaY < 0 ? 1.12 : 0.9;

    applyVideoScale((videoScaleRef.current || 1) * factor, {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    });
  });

  // React's wheel listener is passive, so there preventDefault cannot stop the page from zooming too.
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.addEventListener('wheel', onVideoWheel, { passive: false });
    return () => vid.removeEventListener('wheel', onVideoWheel);
  }, []);

  // Container state
  const [containerWidth, setContainerWidth] = useState(0);
  const [scrollPage, setScrollPage] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [showNoSegmentsIndicator, setShowNoSegmentsIndicator] = useState(false);
  const [isClipCreatePending, setIsClipCreatePending] = useState(false);
  const [clipSizeOption, setClipSizeOption] = useState('');
  const [customClipSize, setCustomClipSize] = useState('');
  const maxClipSizeMb = Number(clipSizeOption === 'custom' ? customClipSize : clipSizeOption);
  const invalidClipSize =
    clipSizeOption === 'custom' &&
    (!Number.isInteger(maxClipSizeMb) || maxClipSizeMb < 1 || maxClipSizeMb > 2147483647);
  const [volume, setVolume] = useState(() => {
    // Initialize volume from localStorage or default to 1
    const savedVolume = localStorage.getItem('ScreenLoop-volume');
    return savedVolume ? parseFloat(savedVolume) : 1;
  });
  const [isMuted, setIsMuted] = useState(() => {
    // Initialize muted state from localStorage or default to false
    return localStorage.getItem('ScreenLoop-muted') === 'true';
  });
  const [playbackRate, setPlaybackRate] = useState(() => {
    const saved = localStorage.getItem('ScreenLoop-playbackRate');
    return saved ? parseFloat(saved) : 1;
  });
  const [controlsVisible, setControlsVisible] = useState(false);
  const controlsVisibleRef = useRef(false);
  const cursorHiddenRef = useRef(false);
  const controlsHideTimeoutRef = useRef<number | null>(null);
  const controlsShowTimeoutRef = useRef<number | null>(null);
  const isPointerOverControlsRef = useRef(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    controlsVisibleRef.current = controlsVisible;
    if (!controlsVisible) {
      setShowSpeedMenu(false);
      setShowAudioTracks(false);
      speedButtonRef.current?.blur();
    }
  }, [controlsVisible]);

  // Interaction state
  const [isDragging, setIsDragging] = useState(false);
  const [isInteracting, setIsInteracting] = useState(false);
  const [hoveredSegmentId, setHoveredSegmentId] = useState<number | null>(null);
  const [dragState, setDragState] = useState<{ id: number | null; offset: number }>({
    id: null,
    offset: 0,
  });
  const dragCandidateRef = useRef<{ id: number; startClientX: number; offset: number } | null>(
    null,
  );
  const [resizingSegmentId, setResizingSegmentId] = useState<number | null>(null);
  const [resizeDirection, setResizeDirection] = useState<'start' | 'end' | null>(null);
  const resizeCandidateRef = useRef<{
    id: number;
    direction: 'start' | 'end';
    startClientX: number;
  } | null>(null);

  const videoWrapperClassName = [
    'block relative w-full',
    isFullscreen ? 'h-full' : 'rounded-lg overflow-hidden h-full',
  ]
    .filter(Boolean)
    .join(' ');

  // Computed values
  const basePixelsPerSecond = duration > 0 ? containerWidth / duration : 0;
  const pixelsPerSecond = basePixelsPerSecond * zoom;

  // The playhead moves on every frame, so it is written straight to the DOM. As state it
  // re-rendered the whole editor on each of those frames.
  const showTime = useCallback((time: number) => {
    currentTimeRef.current = time;
    const { pixelsPerSecond: pps, duration: dur } = waveformStateRef.current;
    if (markerRef.current) markerRef.current.style.transform = `translateX(${time * pps}px)`;
    const seekBar = seekBarRef.current;
    const label = timeLabelRef.current;
    if (!seekBar || !label) return;
    const shown = Math.min(time, dur);
    seekBar.value = String(shown);
    seekBar.style.setProperty('--seek', `${(shown / Math.max(0.01, dur)) * 100}%`);
    const text = `${formatTime(time)} / ${formatTime(dur)}`;
    if (label.textContent !== text) {
      label.textContent = text;
      seekBar.setAttribute('aria-valuetext', text);
    }
  }, []);
  useLayoutEffect(() => {
    waveformStateRef.current = { pixelsPerSecond, duration };
    showTime(currentTimeRef.current);
  });

  // Make sure bookmarks are only shown when we have valid duration and zoom
  // Prevents weird positioning on initial load
  const bookmarksReady = duration > 0 && pixelsPerSecond > 0;
  const sortedSegments = useMemo(
    () => [...segments].sort((a, b) => a.startTime - b.startTime),
    [segments],
  );
  const segmentsRef = useRef(segments);
  useEffect(() => {
    segmentsRef.current = segments;
  }, [segments]);

  // Track in-flight thumbnail requests to avoid stale overwrites
  const thumbnailReqTokenRef = useRef<Map<number, number>>(new Map());

  const refreshSegmentThumbnail = async ({
    id,
    startTime,
  }: Pick<Segment, 'id' | 'startTime'>): Promise<void> => {
    const token = (thumbnailReqTokenRef.current.get(id) ?? 0) + 1;
    thumbnailReqTokenRef.current.set(id, token);
    updateSegment({ id, isLoading: true });

    const thumbnailDataUrl = await fetchThumbnailAtTime(video.filePath, startTime).catch(
      () => null,
    );
    // Only apply if this is the latest request for this segment
    if (thumbnailReqTokenRef.current.get(id) !== token) return;
    updateSegment({ id, isLoading: false, ...(thumbnailDataUrl && { thumbnailDataUrl }) });
  };

  // Pause before detaching the element; Web Audio is cleaned up by useAudioTracks.
  useLayoutEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    const pauseWhenHidden = () => {
      if (document.hidden) vid.pause();
    };
    document.addEventListener('visibilitychange', pauseWhenHidden);
    vid.addEventListener('play', pauseWhenHidden);
    pauseWhenHidden();
    // Started here instead of with the autoPlay attribute: React builds the element during
    // render, and a render it throws away would leave a detached copy playing with no controls.
    if (!document.hidden) void vid.play().catch(() => {});
    return () => {
      document.removeEventListener('visibilitychange', pauseWhenHidden);
      vid.removeEventListener('play', pauseWhenHidden);
      vid.pause();
    };
  }, []);

  // Initialize video metadata
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;

    // Apply saved volume and muted state on load
    // When multi-track is active, the hook controls muting
    if (!audioTracks.isMultiTrack) {
      vid.volume = volume;
      vid.muted = isMuted;
    }
    // Apply saved playback rate
    vid.playbackRate = playbackRate;

    const onLoadedMetadata = () => {
      setDuration(Number.isFinite(vid.duration) ? vid.duration : 0);
      setZoom(1);
    };

    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onVolumeChange = () => {
      if (vid) {
        // When multi-track audio is active, the video is muted by the hook
        if (audioTracks.isMultiTrack) return;

        setVolume(vid.volume);
        setIsMuted(vid.muted);

        // Save to localStorage when volume changes
        localStorage.setItem('ScreenLoop-volume', vid.volume.toString());
        localStorage.setItem('ScreenLoop-muted', vid.muted.toString());
      }
    };

    const onRateChange = () => {
      if (vid) {
        const r = vid.playbackRate || 1;
        setPlaybackRate(r);
        localStorage.setItem('ScreenLoop-playbackRate', r.toString());
      }
    };

    vid.addEventListener('loadedmetadata', onLoadedMetadata);
    vid.addEventListener('play', onPlay);
    vid.addEventListener('pause', onPause);
    vid.addEventListener('volumechange', onVolumeChange);
    vid.addEventListener('ratechange', onRateChange);
    setIsPlaying(!vid.paused && !vid.ended);

    // Local media can load before this effect runs, so synchronize immediately too.
    if (vid.readyState >= HTMLMediaElement.HAVE_METADATA) {
      setDuration(Number.isFinite(vid.duration) ? vid.duration : 0);
    }

    return () => {
      vid.removeEventListener('loadedmetadata', onLoadedMetadata);
      vid.removeEventListener('play', onPlay);
      vid.removeEventListener('pause', onPause);
      vid.removeEventListener('volumechange', onVolumeChange);
      vid.removeEventListener('ratechange', onRateChange);
    };
  }, [volume, isMuted, playbackRate, audioTracks.isMultiTrack]);

  // Per-segment audio override state, kept in refs for the rAF loop below.
  // `segmentsDirtyRef` is separate from the id ref because `null` is already
  // the valid "no active segment" id, so id comparison alone can't detect a
  // segment deletion when the deleted one was active.
  const activeSegmentIdRef = useRef<number | null>(null);
  const segmentsDirtyRef = useRef<boolean>(true);
  const [segmentMixActive, setSegmentMixActive] = useState(false);
  const audioTracksRef = useRef(audioTracks);
  useLayoutEffect(() => {
    audioTracksRef.current = audioTracks;
  });

  useEffect(() => {
    segmentsDirtyRef.current = true;
  }, [segments]);

  // Clean up overrides when multi-track is deactivated
  const {
    isMultiTrack: isMultiTrackForSync,
    setMasterMuted: setMasterMutedForSync,
    setMasterVolume: setMasterVolumeForSync,
    setMuteOverride: setMuteOverrideForSync,
    setVolumeOverride: setVolumeOverrideForSync,
  } = audioTracks;
  useEffect(() => {
    if (isMultiTrackForSync) {
      // Sync master mute/volume from saved state when entering multi-track
      setMasterMutedForSync(localStorage.getItem('ScreenLoop-muted') === 'true');
      const savedVol = localStorage.getItem('ScreenLoop-volume');
      setMasterVolumeForSync(savedVol ? parseFloat(savedVol) : 1);
    } else {
      setMuteOverrideForSync(null);
      setVolumeOverrideForSync(null);
    }
  }, [
    isMultiTrackForSync,
    setMasterMutedForSync,
    setMasterVolumeForSync,
    setMuteOverrideForSync,
    setVolumeOverrideForSync,
  ]);

  // Handle video playback time updates using requestAnimationFrame for smooth updates.
  // Also checks per-segment audio overrides each frame (cheap: one find + early return).
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    let rafId = 0;
    const tick = () => {
      showTime(vid.currentTime);

      // Per-segment audio mute/volume override
      const at = audioTracksRef.current;
      if (at.isMultiTrack) {
        const t = vid.currentTime;
        const segs = segmentsRef.current;
        // Segments are shared across videos; only this video's own may override its audio.
        const activeSeg = segs.find(
          (s) => s.fileName === video.fileName && t >= s.startTime && t <= s.endTime,
        );
        const activeId = activeSeg?.id ?? null;

        if (activeId !== activeSegmentIdRef.current || segmentsDirtyRef.current) {
          activeSegmentIdRef.current = activeId;
          segmentsDirtyRef.current = false;
          setSegmentMixActive(Boolean(activeSeg?.mutedAudioTracks ?? activeSeg?.audioTrackVolumes));
          if (activeSeg) {
            // No saved mutes means "use the default mix", not "unmute Full Mix and every track".
            at.setMuteOverride(activeSeg.mutedAudioTracks ?? null);
            at.setVolumeOverride(activeSeg.audioTrackVolumes ?? null);
          } else {
            at.setMuteOverride(null);
            at.setVolumeOverride(null);
          }
        }
      }

      if (!vid.paused && !vid.ended) {
        rafId = requestAnimationFrame(tick);
      }
    };
    const onPlay = () => {
      // The play event also arrives for a video that was already playing when this effect ran.
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(tick);
    };
    // Also covers seeks while paused, when the loop is not running
    const syncTime = () => showTime(vid.currentTime);
    const onPause = () => {
      cancelAnimationFrame(rafId);
      syncTime();
    };
    vid.addEventListener('play', onPlay);
    vid.addEventListener('pause', onPause);
    vid.addEventListener('seeking', syncTime);
    if (!vid.paused) onPlay();
    return () => {
      vid.removeEventListener('play', onPlay);
      vid.removeEventListener('pause', onPause);
      vid.removeEventListener('seeking', syncTime);
      cancelAnimationFrame(rafId);
    };
  }, [video.fileName, showTime]);

  // Follow the timeline's own width; the window is not the only thing that changes it
  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const onScroll = () =>
      setScrollPage(Math.floor(container.scrollLeft / Math.max(1, container.clientWidth)));
    const measure = () => {
      setContainerWidth(container.clientWidth);
      // The page is counted in container widths
      onScroll();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      observer.disconnect();
      container.removeEventListener('scroll', onScroll);
    };
  }, []);

  // Create refs to track zoom state
  const wheelZoomRef = useRef(zoom);

  // Update the wheel zoom ref when zoom changes from other sources (buttons)
  useEffect(() => {
    wheelZoomRef.current = zoom;
  }, [zoom]);

  const hideCursor = () => {
    cursorHiddenRef.current = true;
    if (playerContainerRef.current) {
      playerContainerRef.current.style.cursor = 'none';
    }
  };

  const showCursor = () => {
    if (!cursorHiddenRef.current) return;
    cursorHiddenRef.current = false;
    if (playerContainerRef.current) {
      playerContainerRef.current.style.cursor = '';
    }
  };

  // TODO: refactor
  const scheduleControlsHide = () => {
    if (controlsHideTimeoutRef.current) {
      clearTimeout(controlsHideTimeoutRef.current);
      controlsHideTimeoutRef.current = null;
    }
    if (isPointerOverControlsRef.current) return;
    controlsHideTimeoutRef.current = window.setTimeout(() => {
      if (!isPointerOverControlsRef.current) {
        setControlsVisible(false);
        hideCursor();
      }
      controlsHideTimeoutRef.current = null;
    }, 2500);
  };

  const showControlsTemporarily = () => {
    showCursor();

    if (controlsVisibleRef.current) {
      scheduleControlsHide();
      return;
    }

    if (controlsShowTimeoutRef.current) return;
    controlsShowTimeoutRef.current = window.setTimeout(() => {
      controlsShowTimeoutRef.current = null;
      setControlsVisible(true);
      scheduleControlsHide();
    }, 200);
  };

  const handleControlsMouseEnter = () => {
    isPointerOverControlsRef.current = true;

    if (controlsShowTimeoutRef.current) {
      clearTimeout(controlsShowTimeoutRef.current);
      controlsShowTimeoutRef.current = null;
    }
    if (controlsHideTimeoutRef.current) {
      clearTimeout(controlsHideTimeoutRef.current);
      controlsHideTimeoutRef.current = null;
    }

    showCursor();
    setControlsVisible(true);
  };

  const handleControlsMouseLeave = () => {
    isPointerOverControlsRef.current = false;
    showControlsTemporarily();
  };

  // Handle timeline zooming with mouse wheel
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const handleWheel = (e: WheelEvent) => {
      // Shift+wheel and sideways swipes keep their native meaning: scroll the timeline
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      e.preventDefault();
      if (duration === 0) return;

      // Get container dimensions
      const rect = container.getBoundingClientRect();
      const cursorX = e.clientX - rect.left;
      const scrollLeft = container.scrollLeft;

      // Calculate base pixels per second for time conversion
      const basePixelsPerSecond = containerWidth / duration;
      const oldPixelsPerSecond = basePixelsPerSecond * wheelZoomRef.current;

      // Calculate time at cursor position
      const timeAtCursor = (cursorX + scrollLeft) / oldPixelsPerSecond;

      // Calculate new zoom level
      const zoomFactor = e.deltaY < 0 ? 1.2 : 0.8;
      const newZoom = Math.min(Math.max(wheelZoomRef.current * zoomFactor, 1), 500);

      // Update zoom ref immediately
      wheelZoomRef.current = newZoom;

      // Calculate new scroll position based on cursor time point
      const newPixelsPerSecond = basePixelsPerSecond * newZoom;
      const newCursorPosition = timeAtCursor * newPixelsPerSecond;
      const newScrollLeft = newCursorPosition - cursorX;

      // Cancel any running button zoom animation
      cancelAnimationFrame(zoomAnimationRef.current);

      // Store scroll target — useLayoutEffect applies after React commits DOM
      pendingScrollRef.current = newScrollLeft;
      setZoom(newZoom);
    };

    const wheelEventOptions: AddEventListenerOptions = { passive: false };
    container.addEventListener('wheel', handleWheel, wheelEventOptions);

    return () => {
      container.removeEventListener('wheel', handleWheel, wheelEventOptions);
    };
  }, [duration, containerWidth]); // Remove zoom from dependencies to prevent recreation

  const handleZoomChange = (increment: boolean) => {
    if (!scrollContainerRef.current) return;

    const container = scrollContainerRef.current;
    const scrollLeft = container.scrollLeft;
    const bpps = containerWidth / duration;

    // Anchor point: keep current time marker at same viewport position
    const markerTime = currentTimeRef.current;
    const markerViewportX = markerTime * bpps * zoom - scrollLeft;

    // Compute target zoom
    const newZoom = increment ? zoom * 1.5 : zoom * 0.5;
    const targetZoom = Math.min(Math.max(newZoom, 1), 500);

    // Cancel any running animation
    cancelAnimationFrame(zoomAnimationRef.current);

    const startZoom = zoom;
    const animDuration = 200;
    const startTime = performance.now();

    const animate = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(elapsed / animDuration, 1);
      const eased = 1 - Math.pow(1 - t, 3); // ease-out cubic

      const currentZoom = startZoom + (targetZoom - startZoom) * eased;

      // Compute scroll so marker stays at same viewport x
      pendingScrollRef.current = markerTime * bpps * currentZoom - markerViewportX;
      wheelZoomRef.current = currentZoom;
      setZoom(currentZoom);

      if (t < 1) {
        zoomAnimationRef.current = requestAnimationFrame(animate);
      }
    };

    zoomAnimationRef.current = requestAnimationFrame(animate);
  };

  // Apply pending scroll synchronously before browser paint
  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    if (pendingScrollRef.current !== null && container) {
      container.scrollLeft = pendingScrollRef.current;
      pendingScrollRef.current = null;
      // The scroll event is a frame late, which would show the ruler empty after a big jump
      setScrollPage(Math.floor(container.scrollLeft / Math.max(1, container.clientWidth)));
    }
  }, [zoom]);
  useEffect(() => () => cancelAnimationFrame(zoomAnimationRef.current), []);

  // Video control functions
  const handlePlayPause = () => {
    if (videoRef.current) {
      if (videoRef.current.paused) {
        void videoRef.current.play().catch((error: unknown) => {
          if ((error as { name?: string }).name !== 'AbortError') {
            console.warn('Unable to start video playback', error);
          }
        });
      } else {
        videoRef.current.pause();
      }
    }
  };

  const skipTime = (seconds: number) => {
    if (videoRef.current) seekTo(videoRef.current.currentTime + seconds);
  };

  const setPlayerVolume = (vol: number) => {
    const target = Math.max(0, Math.min(1, vol));
    const el = videoRef.current;
    if (!el) {
      setVolume(target);
      return;
    }
    const muted = target === 0;
    if (audioTracks.isMultiTrack) {
      // Route to master volume -- purely a preview control
      audioTracks.setMasterVolume(target);
      audioTracks.setMasterMuted(muted);
    } else {
      el.volume = target;
      el.muted = muted;
    }
    setIsMuted(muted);
    setVolume(target);
    localStorage.setItem('ScreenLoop-volume', target.toString());
    localStorage.setItem('ScreenLoop-muted', muted.toString());
  };

  // Pointer handlers for panning the video when zoomed
  const onVideoPointerDown = (e: React.PointerEvent) => {
    if (videoScaleRef.current <= 1) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    setIsPanning(true);
    // Reset pan-moved flag for this gesture
    panMovedRef.current = false;
    videoPanStartRef.current = { x: e.clientX - videoTranslate.x, y: e.clientY - videoTranslate.y };
  };

  const onVideoPointerMove = (e: React.PointerEvent) => {
    if (!isPanning || !videoPanStartRef.current) return;
    const start = videoPanStartRef.current;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    // If movement exceeds a small threshold, mark this gesture as a pan so we can suppress click
    if (Math.hypot(dx, dy) > 4) panMovedRef.current = true;
    setVideoTranslate((_prev) => clampTranslate({ x: dx, y: dy }));
  };

  const onVideoPointerUp = (e: React.PointerEvent) => {
    try {
      (e.target as Element).releasePointerCapture?.(e.pointerId);
    } catch (err) {
      // ignore pointer release errors
      // console.debug('pointer release error', err);
    }
    setIsPanning(false);
    videoPanStartRef.current = null;
  };

  // Click handler for the video element which suppresses clicks that are actually pans
  const onVideoClick = (e: React.MouseEvent) => {
    if (panMovedRef.current) {
      // This click is the end of a pan gesture — ignore it and reset the flag
      panMovedRef.current = false;
      e.stopPropagation();
      return;
    }
    togglePlayPause();
  };

  // Toggle video play/pause state
  const togglePlayPause = () => {
    handlePlayPause();
  };

  // Fullscreen controls: request browser fullscreen and ask backend for OS-level fullscreen
  const toggleFullscreen = () => setIsFullscreen((prev) => !prev);

  useEffect(() => {
    setVideoTranslate({ x: 0, y: 0 });
    videoScaleRef.current = 1;
    setVideoScale(1);
    if (!isFullscreen) return;

    // Prevent page scrollbars while our overlay is active
    const roots = [document.documentElement, document.body];
    roots.forEach((el) => (el.style.overflow = 'hidden'));
    sendMessageToBackend('ToggleFullscreen', { enabled: true });
    // The cleanup also covers an editor that closes while fullscreen, which used to leave the
    // window maximized.
    return () => {
      roots.forEach((el) => (el.style.overflow = ''));
      sendMessageToBackend('ToggleFullscreen', { enabled: false });
    };
  }, [isFullscreen]);

  const seekTo = (time: number) => {
    const clampedTime = Math.max(0, Math.min(time, duration));
    showTime(clampedTime);
    if (videoRef.current) {
      videoRef.current.currentTime = clampedTime;
    }
  };

  // Handle clicks on the timeline to seek video
  const handleTimelineClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isInteracting || !scrollContainerRef.current) return;
    const rect = scrollContainerRef.current.getBoundingClientRect();
    const clickPos = e.clientX - rect.left + scrollContainerRef.current.scrollLeft;
    seekTo(clickPos / pixelsPerSecond);
  };

  const handleSeekPointer = (e: React.PointerEvent<HTMLInputElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width > 0) seekTo(((e.clientX - rect.left) / rect.width) * duration);
  };

  // Handle timeline marker drag interactions
  const handleMarkerDragStart = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    setIsDragging(true);
    setIsInteracting(true);
  };

  const handleMarkerDrag = (e: MouseEvent) => {
    if (!isDragging || !scrollContainerRef.current) return;
    const rect = scrollContainerRef.current.getBoundingClientRect();
    const dragPos = e.clientX - rect.left + scrollContainerRef.current.scrollLeft;
    seekTo(dragPos / pixelsPerSecond);
  };

  const handleMarkerDragEnd = () => {
    setIsDragging(false);
    setTimeout(() => setIsInteracting(false), 0);
  };

  // Add a new segment at the current video position
  const handleAddSegment = async () => {
    if (!videoRef.current) return;
    const start = videoRef.current.currentTime;
    // Default to 10% of the visible timeline, capped at 2 minutes and clamped to video duration
    const visibleDuration = duration / zoom;
    const segmentDuration = Math.min(120, Math.max(6, visibleDuration * 0.1));
    const end = Math.min(start + segmentDuration, duration);
    const ownSegments = segments.filter((s) => s.fileName === video.fileName);

    const newSegment: Segment = {
      id: newSegmentId(),
      type: video.type,
      startTime: start,
      endTime: end,
      thumbnailDataUrl: undefined,
      isLoading: true,
      fileName: video.fileName,
      filePath: video.filePath,
      game: video.game,
      title: video.title,
      igdbId: video.igdbId,
      mutedAudioTracks:
        ownSegments.length > 0
          ? ownSegments[ownSegments.length - 1].mutedAudioTracks
          : audioTracks.isMultiTrack
            ? [...audioTracks.mutedTracks]
            : undefined,
    };
    addSegment(newSegment);
    // Kick off thumbnail generation; uses latest state and guards against stale overwrites
    refreshSegmentThumbnail(newSegment);
  };

  // Failed clips stay in the list for a few seconds to show their error; they must not block a retry
  const isCreatingClip =
    isClipCreatePending || Object.values(clippingProgress).some((clip) => clip.progress >= 0);

  // Create a clip from current segments
  const handleCreateClip = () => {
    if (!isConnected || invalidClipSize) return;
    if (isCreatingClip) return;

    if (segments.length === 0) {
      setShowNoSegmentsIndicator(true);
      setTimeout(() => setShowNoSegmentsIndicator(false), 2000);
      return;
    }

    const params = {
      MaxSizeMb: maxClipSizeMb || undefined,
      Segments: segments.map((s) => ({
        id: s.id,
        type: s.type,
        fileName: s.fileName,
        filePath: s.filePath,
        game: s.game,
        title: s.title,
        startTime: s.startTime,
        endTime: s.endTime,
        igdbId: s.igdbId,
        mutedAudioTracks: s.mutedAudioTracks,
        audioTrackVolumes: s.audioTrackVolumes,
      })),
    };
    setIsClipCreatePending(true);
    sendMessageToBackend('CreateClip', params);
  };

  useEffect(() => {
    // A request lost with the connection never gets a progress message
    if (!isConnected || Object.keys(clippingProgress).length > 0) {
      setIsClipCreatePending(false);
    }
  }, [clippingProgress, isConnected]);

  // Handle segment drag and drop operations (drag start removed to allow segment click-through)

  const handleSegmentDrag = (e: MouseEvent) => {
    if (!scrollContainerRef.current) return;
    if ((e.buttons & 1) !== 1 && dragState.id == null) return;
    const rect = scrollContainerRef.current.getBoundingClientRect();
    const dragPos = e.clientX - rect.left + scrollContainerRef.current.scrollLeft;
    const cursorTime = dragPos / pixelsPerSecond;

    // If no active drag, see if we should start due to threshold
    if (dragState.id == null) {
      const cand = dragCandidateRef.current;
      if (!cand) return;
      const delta = Math.abs(e.clientX - cand.startClientX);
      if (delta <= 3) return; // not enough movement yet
      setDragState({ id: cand.id, offset: cand.offset });
      setIsInteracting(true);
    }

    const activeId = dragState.id ?? dragCandidateRef.current?.id;
    const activeOffset =
      dragState.id != null ? dragState.offset : (dragCandidateRef.current?.offset ?? 0);
    if (activeId == null) return;
    const seg = segments.find((s) => s.id === activeId);
    if (seg) {
      const segLength = seg.endTime - seg.startTime;
      let newStart = cursorTime - activeOffset;
      newStart = Math.max(0, Math.min(newStart, duration - segLength));
      const moved = { id: seg.id, startTime: newStart, endTime: newStart + segLength };
      updateSegment(moved);
      latestDraggedSegmentRef.current = moved;
    }
  };

  const handleSegmentDragEnd = () => {
    const draggedId = dragState.id;
    setDragState({ id: null, offset: 0 });
    dragCandidateRef.current = null;
    setTimeout(() => setIsInteracting(false), 0);
    if (draggedId != null) refreshMovedThumbnail();
  };

  // Start a potential drag on mousedown without blocking click-through
  const handleSegmentMouseDown = (e: React.MouseEvent<HTMLDivElement>, id: number) => {
    // A press on an edge bubbles up to here; it resizes and must not move the segment as well
    if (!scrollContainerRef.current || resizeCandidateRef.current) return;
    const rect = scrollContainerRef.current.getBoundingClientRect();
    const dragPos = e.clientX - rect.left + scrollContainerRef.current.scrollLeft;
    const cursorTime = dragPos / pixelsPerSecond;
    const seg = segments.find((s) => s.id === id);
    if (seg) {
      dragCandidateRef.current = {
        id,
        startClientX: e.clientX,
        offset: cursorTime - seg.startTime,
      };
    }
  };

  // Render a 3x-viewport buffer and position it; scrolling just moves the canvas
  const renderWaveformBuffer = useCallback(() => {
    const canvas = waveformCanvasRef.current;
    const peaks = peaksRef.current;
    const scroller = scrollContainerRef.current;
    if (!canvas || !peaks || peaks.length === 0 || !scroller) return;
    const { pixelsPerSecond: pps, duration: dur } = waveformStateRef.current;
    const totalWidth = dur * pps;
    const viewportWidth = scroller.clientWidth;
    const scrollLeft = scroller.scrollLeft;

    // Buffer: 3x viewport centered on current scroll, clamped to timeline bounds
    const bufferWidth = Math.min(viewportWidth * 3, Math.ceil(totalWidth));
    const regionLeft = Math.max(0, Math.floor(scrollLeft - viewportWidth));
    const regionRight = regionLeft + bufferWidth;

    if (canvas.width !== bufferWidth) canvas.width = bufferWidth;
    if (canvas.height !== 49) canvas.height = 49;

    canvas.style.left = `${regionLeft}px`;
    renderWaveformRegion(canvas, peaks, peaksMaxRef.current, totalWidth, regionLeft);
    waveformBufferRef.current = { regionLeft, regionRight };
  }, []);

  // Reposition canvas on scroll; only re-render if scrolled past buffer edges
  const updateWaveformScroll = useCallback(() => {
    const canvas = waveformCanvasRef.current;
    const scroller = scrollContainerRef.current;
    if (!canvas || !peaksRef.current?.length || !scroller) return;
    const scrollLeft = scroller.scrollLeft;
    const viewportWidth = scroller.clientWidth;
    const { regionLeft, regionRight } = waveformBufferRef.current;

    // If viewport is fully within the buffer, no redraw needed
    if (scrollLeft >= regionLeft && scrollLeft + viewportWidth <= regionRight) return;

    // Scrolled past buffer — re-render a new buffer region
    renderWaveformBuffer();
  }, [renderWaveformBuffer]);

  const peaksUrl = waveformUrl(cacheFolder, video);

  // Fetch waveform peaks data
  useEffect(() => {
    if (!settings.showAudioWaveformInTimeline) {
      peaksRef.current = null;
      return;
    }

    let cancelled = false;
    fetch(peaksUrl)
      .then((response) => response.json())
      .then((peaksData) => {
        if (cancelled) return;
        const data: number[] = Array.isArray(peaksData?.data) ? peaksData.data : [];
        peaksRef.current = data;
        let maxAbs = 0;
        for (let i = 0; i < data.length; i++) {
          const v = data[i] < 0 ? -data[i] : data[i];
          if (v > maxAbs) maxAbs = v;
        }
        peaksMaxRef.current = maxAbs > 0 ? maxAbs : 128;
        const canvas = waveformCanvasRef.current;
        if (canvas) {
          requestAnimationFrame(renderWaveformBuffer);
        }
      })
      .catch((error: Error) => {
        console.error('Error loading audio peaks:', error);
      });

    return () => {
      cancelled = true;
      peaksRef.current = null;
    };
  }, [settings.showAudioWaveformInTimeline, renderWaveformBuffer, peaksUrl]);

  // Re-render waveform buffer when zoom changes
  useEffect(() => {
    if (!peaksRef.current?.length || pixelsPerSecond <= 0) return;
    waveformBufferRef.current = { regionLeft: 0, regionRight: 0 };
    const id = requestAnimationFrame(renderWaveformBuffer);
    return () => cancelAnimationFrame(id);
  }, [pixelsPerSecond, duration, renderWaveformBuffer]);

  // On scroll: check if buffer needs re-rendering (most scrolls are free)
  useEffect(() => {
    const scroller = scrollContainerRef.current;
    if (!scroller || !settings.showAudioWaveformInTimeline) return;
    let rafId = 0;
    const onScroll = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(updateWaveformScroll);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(rafId);
    };
  }, [settings.showAudioWaveformInTimeline, updateWaveformScroll]);

  // Prepare to resize on drag (click-through on simple click)
  const handleResizeMouseDown = (
    e: React.MouseEvent<HTMLDivElement>,
    id: number,
    direction: 'start' | 'end',
  ) => {
    // Do not stop propagation so timeline click can still happen
    resizeCandidateRef.current = { id, direction, startClientX: e.clientX };
  };

  const resizeSegment = (seg: Segment, direction: 'start' | 'end', time: number) => {
    if (direction === 'start') {
      const startTime = Math.max(0, Math.min(time, seg.endTime - 0.1));
      updateSegment({ id: seg.id, startTime });
      latestDraggedSegmentRef.current = { id: seg.id, startTime };
      seekTo(startTime);
    } else {
      // The thumbnail shows the first frame, so moving the end needs no new one
      const endTime = Math.min(duration, Math.max(time, seg.startTime + 0.1));
      updateSegment({ id: seg.id, endTime });
      seekTo(endTime);
    }
  };

  const refreshMovedThumbnail = () => {
    const moved = latestDraggedSegmentRef.current;
    latestDraggedSegmentRef.current = null;
    if (moved) void refreshSegmentThumbnail(moved);
  };

  const handleResizeKeyDown = (
    e: React.KeyboardEvent,
    seg: Segment,
    direction: 'start' | 'end',
  ) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const delta = (e.shiftKey ? 1 : 0.1) * (e.key === 'ArrowLeft' ? -1 : 1);
    resizeSegment(seg, direction, (direction === 'start' ? seg.startTime : seg.endTime) + delta);
  };

  const handleSegmentResize = (e: MouseEvent) => {
    if (!scrollContainerRef.current) return;
    if ((e.buttons & 1) !== 1 && resizingSegmentId == null) return;
    const rect = scrollContainerRef.current.getBoundingClientRect();
    const pos = e.clientX - rect.left + scrollContainerRef.current.scrollLeft;
    const t = pos / pixelsPerSecond;
    // If no active resize yet, check if we should start (threshold)
    if (resizingSegmentId == null || !resizeDirection) {
      const cand = resizeCandidateRef.current;
      if (!cand) return;
      const delta = Math.abs(e.clientX - cand.startClientX);
      if (delta <= 3) return; // not enough movement
      setResizingSegmentId(cand.id);
      setResizeDirection(cand.direction);
      setIsInteracting(true);
    }

    const activeId = resizingSegmentId ?? resizeCandidateRef.current?.id ?? null;
    const activeDir = resizeDirection ?? resizeCandidateRef.current?.direction ?? null;
    if (activeId == null || !activeDir) return;
    const seg = segments.find((s) => s.id === activeId);
    // While resizing, the video follows the active edge
    if (seg) resizeSegment(seg, activeDir, t);
  };

  const handleSegmentResizeEnd = () => {
    setResizingSegmentId(null);
    setResizeDirection(null);
    resizeCandidateRef.current = null;
    refreshMovedThumbnail();
  };

  const handleGlobalMouseUp = useEffectEvent(() => {
    handleMarkerDragEnd();
    if (dragState.id !== null) handleSegmentDragEnd();
    if (resizingSegmentId !== null) handleSegmentResizeEnd();
    dragCandidateRef.current = null;
    resizeCandidateRef.current = null;
  });

  // On the window, so a drag continues when the pointer slips off the thin timeline
  const handleGlobalMouseMove = useEffectEvent((e: MouseEvent) => {
    const isActive = isDragging || dragState.id !== null || resizingSegmentId !== null;
    if (isActive && (e.buttons & 1) !== 1) {
      // The button was released where the page could not see it
      handleGlobalMouseUp();
      return;
    }
    handleSegmentDrag(e);
    handleSegmentResize(e);
    handleMarkerDrag(e);
  });

  useEffect(() => {
    window.addEventListener('mouseup', handleGlobalMouseUp);
    window.addEventListener('mousemove', handleGlobalMouseMove);
    return () => {
      window.removeEventListener('mouseup', handleGlobalMouseUp);
      window.removeEventListener('mousemove', handleGlobalMouseMove);
    };
  }, []);

  // Right-click to remove segment disabled to keep segments click-through

  // Stable callbacks: SegmentCard is memoized, and new functions would re-render every card
  const moveCard = useCallback(
    (dragIndex: number, hoverIndex: number) =>
      updateSegmentsArray((prev) => {
        const next = [...prev];
        const [removed] = next.splice(dragIndex, 1);
        next.splice(hoverIndex, 0, removed);
        return next;
      }),
    [updateSegmentsArray],
  );
  const setSegmentMutedTracks = useCallback(
    (id: number, mutedAudioTracks: number[]) => updateSegment({ id, mutedAudioTracks }),
    [updateSegment],
  );
  const setSegmentVolumes = useCallback(
    (id: number, audioTrackVolumes: Record<number, number>) =>
      updateSegment({ id, audioTrackVolumes }),
    [updateSegment],
  );

  const [fileCopied, setFileCopied] = useState(false);

  const handleCopyFile = () => {
    if (!isConnected) return;
    sendMessageToBackend('CopyFileToClipboard', { FilePath: video.filePath });
    setFileCopied(true);
    setTimeout(() => setFileCopied(false), 1500);
  };

  const [selectedBookmarkTypes, setSelectedBookmarkTypes] = useState<Set<BookmarkType>>(
    new Set(Object.values(BookmarkType)),
  );

  const availableBookmarkTypes = useMemo(() => {
    const order = [
      BookmarkType.Kill,
      BookmarkType.Goal,
      BookmarkType.Assist,
      BookmarkType.Death,
      BookmarkType.Manual,
    ];
    return order.filter((type) => bookmarks.some((bookmark) => bookmark.type === type));
  }, [bookmarks]);

  const filteredBookmarks = useMemo(() => {
    return bookmarks.filter((bookmark) => selectedBookmarkTypes.has(bookmark.type));
  }, [bookmarks, selectedBookmarkTypes]);

  // Markers closer together than their own width would cover each other, so they share one
  const bookmarkGroups = useMemo(() => {
    if (!bookmarksReady) return [];
    const groups: { left: number; items: { bookmark: Bookmark; time: number }[] }[] = [];
    filteredBookmarks
      .map((bookmark) => ({ bookmark, time: timeStringToSeconds(bookmark.time) }))
      .sort((a, b) => a.time - b.time)
      .forEach((item) => {
        const left = item.time * pixelsPerSecond;
        const last = groups[groups.length - 1];
        if (last && left - last.left < MIN_BOOKMARK_SPACING) last.items.push(item);
        else groups.push({ left, items: [item] });
      });
    return groups;
  }, [filteredBookmarks, pixelsPerSecond, bookmarksReady]);

  const toggleBookmarkType = (type: BookmarkType) => {
    setSelectedBookmarkTypes((prev) => {
      const newSet = new Set(prev);
      if (newSet.has(type)) {
        newSet.delete(type);
      } else {
        newSet.add(type);
      }
      return newSet;
    });
  };

  const handleAddBookmark = () => {
    if (!videoRef.current || !isConnected) return;

    const currentTimeInSeconds = videoRef.current.currentTime;
    // Format time as HH:MM:SS.mmm for consistency with backend
    const hours = Math.floor(currentTimeInSeconds / 3600);
    const minutes = Math.floor((currentTimeInSeconds % 3600) / 60);
    const seconds = Math.floor(currentTimeInSeconds % 60);
    const milliseconds = Math.floor((currentTimeInSeconds % 1) * 1000);

    const formattedTime = `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}.${milliseconds.toString().padStart(3, '0')}`;

    // Default to Manual bookmark type if not specified
    const bookmarkType = BookmarkType.Manual;

    // Generate a random ID between 1 and MAX_INT
    const bookmarkId = Math.floor(Math.random() * 2147483647) + 1;

    // Create a new bookmark object
    const newBookmark: Bookmark = {
      id: bookmarkId,
      type: bookmarkType,
      time: formattedTime,
    };

    setBookmarks((current) => [...current, newBookmark]);

    // Send message to backend to add bookmark
    sendMessageToBackend('AddBookmark', {
      FilePath: video.filePath,
      Type: bookmarkType,
      Time: formattedTime,
      ContentType: video.type,
      Id: bookmarkId,
    });
  };

  const handleDeleteBookmark = (bookmarkId: number) => {
    if (!isConnected) return;
    if (bookmarks.some((bookmark) => bookmark.id === bookmarkId)) {
      setBookmarks((current) => current.filter((bookmark) => bookmark.id !== bookmarkId));
      sendMessageToBackend('DeleteBookmark', {
        FilePath: video.filePath,
        ContentType: video.type,
        Id: bookmarkId,
      });
    }
  };

  // Handle volume change
  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newVolume = parseFloat(e.target.value);
    setPlayerVolume(newVolume);
  };

  // Toggle mute state
  const toggleMute = () => {
    if (videoRef.current) {
      if (volume === 0) {
        // Unmuting at zero volume would stay silent
        setPlayerVolume(0.5);
        return;
      }
      if (audioTracks.isMultiTrack) {
        // Master mute for multi-track: silences all audio elements
        const newMuted = !audioTracks.masterMuted;
        audioTracks.setMasterMuted(newMuted);
        setIsMuted(newMuted);
        localStorage.setItem('ScreenLoop-muted', newMuted.toString());
        return;
      }

      const newMutedState = !videoRef.current.muted;
      videoRef.current.muted = newMutedState;
      setIsMuted(newMutedState);
      localStorage.setItem('ScreenLoop-muted', newMutedState.toString());
    }
  };

  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (document.querySelector('dialog[open]')) return;
    const target = event.target as HTMLElement;
    // The seek bar is left out: its own arrow step is a hundredth of a second
    const usesAllKeys = target.closest(
      'input:not([data-seek]), textarea, select, [contenteditable="true"], [aria-haspopup="listbox"], [role="listbox"], [role="slider"]',
    );
    if (usesAllKeys) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;

    if (key === ' ') {
      // Space presses a focused button
      if (event.repeat || target.closest('button, a[href], [role="button"]')) return;
      event.preventDefault();
      handlePlayPause();
    } else if (key === 'f') {
      if (event.repeat) return;
      event.preventDefault();
      toggleFullscreen();
    } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
      event.preventDefault();
      showControlsTemporarily();
      skipTime(key === 'ArrowLeft' ? -5 : 5);
    } else if (key === 'ArrowUp' || key === 'ArrowDown') {
      event.preventDefault();
      setPlayerVolume(volume + (key === 'ArrowUp' ? 0.05 : -0.05));
      showControlsTemporarily();
    } else if (key === 'm') {
      if (event.repeat) return;
      event.preventDefault();
      toggleMute();
      showControlsTemporarily();
    } else if (key === 'Escape' && isFullscreen) {
      event.preventDefault();
      setIsFullscreen(false);
    }
  });

  useEffect(() => {
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, []);

  const hasSegmentTools = video.type === 'Session' || video.type === 'Buffer';
  const hasBookmarkLane = hasSegmentTools || bookmarks.length > 0;

  const setPlaybackRateForPlayer = (rate: number) => {
    const r = Math.max(0.25, Math.min(2, rate));
    if (videoRef.current) videoRef.current.playbackRate = r;
    setPlaybackRate(r);
    localStorage.setItem('ScreenLoop-playbackRate', r.toString());
  };

  return (
    <div
      className="editor-workspace flex w-full h-full overflow-hidden bg-base-200"
      ref={containerRef}
    >
      <div className="flex flex-col flex-1 w-full h-full p-4 pb-2 overflow-hidden lg:w-3/4">
        <TopInfoBar video={video} />
        <div
          className={`${isFullscreen ? 'fixed inset-0 z-50 w-screen h-screen overflow-hidden bg-black' : 'relative flex-1 min-h-0 overflow-hidden rounded-lg'}`}
          ref={playerContainerRef}
          onMouseMove={() => {
            showControlsTemporarily();
          }}
          onMouseLeave={() => {
            isPointerOverControlsRef.current = false;
            showCursor();
            if (controlsShowTimeoutRef.current) {
              clearTimeout(controlsShowTimeoutRef.current);
              controlsShowTimeoutRef.current = null;
            }
            if (controlsHideTimeoutRef.current) {
              clearTimeout(controlsHideTimeoutRef.current);
              controlsHideTimeoutRef.current = null;
            }
            controlsHideTimeoutRef.current = window.setTimeout(() => {
              setControlsVisible(false);
              controlsHideTimeoutRef.current = null;
            }, 600);
          }}
        >
          <div className={videoWrapperClassName}>
            <video
              className="w-full h-full object-contain"
              src={videoUrl(video)}
              ref={videoRef}
              onClick={onVideoClick}
              onDoubleClick={toggleFullscreen}
              onPointerDown={onVideoPointerDown}
              onPointerMove={onVideoPointerMove}
              onPointerUp={onVideoPointerUp}
              style={{
                backgroundColor: 'black',
                objectFit: 'contain' as const,
                transform: `translate(${videoTranslate.x}px, ${videoTranslate.y}px) scale(${videoScale})`,
                transformOrigin: '0 0',
                touchAction: videoScale > 1 ? 'none' : undefined,
                cursor: videoScale > 1 && isPanning ? 'grabbing' : undefined,
              }}
            />
          </div>

          <div
            className={`absolute left-0 right-0 bottom-0 bg-black/70 pb-2 flex flex-col gap-2 transition-[translate,opacity] duration-300 select-none ${isFullscreen ? '' : 'rounded-b-lg'} ${controlsVisible ? 'translate-y-0' : 'translate-y-full opacity-0 pointer-events-none'}`}
            // Slid off-screen rather than unmounted, so keep its controls out of the tab order.
            inert={!controlsVisible}
            onMouseDown={keepKeysOnPlayer}
            onMouseEnter={handleControlsMouseEnter}
            onMouseLeave={handleControlsMouseLeave}
          >
            <input
              ref={seekBarRef}
              data-seek
              type="range"
              aria-label="Seek"
              min={0}
              max={Math.max(0.01, duration)}
              step={0.01}
              defaultValue={0}
              onChange={(e) => seekTo(parseFloat(e.target.value))}
              onPointerDown={handleSeekPointer}
              onPointerMove={(e) => {
                if (e.buttons === 1) handleSeekPointer(e);
              }}
              className="w-full h-5 -my-2 bg-center bg-no-repeat bg-[length:100%_4px] hover:bg-[length:100%_7px] transition-[background-size] duration-300 appearance-none cursor-pointer [&::-webkit-slider-runnable-track]:w-full [&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-runnable-track]:bg-transparent [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:-mt-1 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-accent [&::-moz-range-track]:w-full [&::-moz-range-track]:h-1 [&::-moz-range-track]:bg-transparent [&::-moz-range-thumb]:w-3 [&::-moz-range-thumb]:h-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-accent [&::-moz-range-thumb]:border-0"
              style={{
                backgroundImage:
                  'linear-gradient(to right, var(--color-accent) var(--seek, 0%), #4b5563 var(--seek, 0%))',
              }}
            />

            <div className="flex items-center justify-between px-3">
              <div className="flex items-center gap-3">
                <button
                  onClick={togglePlayPause}
                  className="text-white transition-colors cursor-pointer hover:text-accent"
                  aria-label={isPlaying ? 'Pause' : 'Play'}
                >
                  {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5" />}
                </button>

                <div className="flex items-center group">
                  <button
                    onClick={toggleMute}
                    className="text-white transition-colors cursor-pointer hover:text-accent"
                    aria-label={isMuted ? 'Unmute' : 'Mute'}
                  >
                    {isMuted || volume === 0 ? (
                      <VolumeX className="w-5 h-5" />
                    ) : volume < 0.7 ? (
                      <Volume1 className="w-5 h-5" />
                    ) : (
                      <Volume2 className="w-5 h-5" />
                    )}
                  </button>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.02"
                    aria-label="Volume"
                    value={volume}
                    onChange={handleVolumeChange}
                    onPointerUp={(e) => (e.currentTarget as HTMLInputElement).blur()}
                    onMouseUp={(e) => (e.currentTarget as HTMLInputElement).blur()}
                    onTouchEnd={(e) => (e.currentTarget as HTMLInputElement).blur()}
                    className="w-0 ml-0 opacity-0 group-hover:w-20 group-hover:ml-2 group-hover:opacity-100 group-focus-within:w-20 group-focus-within:ml-2 group-focus-within:opacity-100 h-1 rounded-lg appearance-none cursor-pointer transition-all duration-200 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-2 [&::-webkit-slider-thumb]:h-2 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-moz-range-thumb]:w-2 [&::-moz-range-thumb]:h-2 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:border-0"
                    style={{
                      backgroundImage: `linear-gradient(to right, var(--color-accent) ${(isMuted ? 0 : volume) * 100}%, #4b5563 ${(isMuted ? 0 : volume) * 100}%)`,
                    }}
                  />
                </div>

                <span ref={timeLabelRef} className="text-xs tabular-nums text-white/90" />
              </div>

              <div className="flex items-center gap-2">
                {audioTracks.isMultiTrack && (
                  <div className="relative">
                    <button
                      onClick={() => setShowAudioTracks(!showAudioTracks)}
                      title="Audio tracks"
                      aria-label="Audio tracks"
                      aria-expanded={showAudioTracks}
                      className={`flex items-center justify-center p-1 text-white cursor-pointer transition-colors border rounded-md border-base-400 hover:text-accent hover:bg-accent/20 ${showAudioTracks ? 'text-accent bg-accent/20' : ''}`}
                    >
                      <Headphones className="w-4 h-4" />
                    </button>
                    <div
                      className={`absolute bottom-full right-0 mb-2 p-2 bg-black/90 rounded-lg border border-base-400 min-w-48 z-50 transition-all duration-300 origin-bottom-right ${showAudioTracks ? 'opacity-100 translate-y-0 pointer-events-auto' : 'opacity-0 translate-y-2 pointer-events-none'}`}
                      inert={!showAudioTracks}
                    >
                      {audioTracks.tracks.map((track) => {
                        const isMuted = audioTracks.mutedTracks.has(track.index);
                        const vol = audioTracks.volumes[track.index] ?? 1;
                        return (
                          <div
                            key={track.index}
                            className="flex items-center justify-between gap-2 py-0.5"
                          >
                            <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={!isMuted}
                                onChange={() => audioTracks.toggleTrackMute(track.index)}
                                className="checkbox checkbox-primary checkbox-xs shrink-0"
                              />
                              <span className="text-xs text-white/80 truncate select-none">
                                {track.name.replace(' (Default)', '')}
                              </span>
                            </label>
                            <div className="flex items-center gap-2 shrink-0">
                              <input
                                type="range"
                                min="0"
                                max="1"
                                step="0.02"
                                aria-label={`${track.name} volume`}
                                value={vol}
                                onChange={(e) =>
                                  audioTracks.setTrackVolume(
                                    track.index,
                                    parseFloat(e.target.value),
                                  )
                                }
                                className={`w-16 h-1 rounded-lg appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-moz-range-thumb]:border-0 ${
                                  isMuted
                                    ? '[&::-webkit-slider-thumb]:w-0 [&::-webkit-slider-thumb]:h-0 [&::-moz-range-thumb]:w-0 [&::-moz-range-thumb]:h-0'
                                    : '[&::-webkit-slider-thumb]:w-2 [&::-webkit-slider-thumb]:h-2 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[var(--color-accent)] [&::-moz-range-thumb]:w-2 [&::-moz-range-thumb]:h-2 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-[var(--color-accent)]'
                                }`}
                                style={{
                                  backgroundImage: `linear-gradient(to right, var(--color-accent) ${(isMuted ? 0 : vol) * 100}%, #4b5563 ${(isMuted ? 0 : vol) * 100}%)`,
                                }}
                              />
                              <span className="text-[10px] text-white/50 w-7 text-right tabular-nums">
                                {Math.round(vol * 100)}%
                              </span>
                            </div>
                          </div>
                        );
                      })}
                      {segmentMixActive && (
                        <p className="max-w-52 pt-1.5 mt-1 text-[11px] leading-snug text-white/60 border-t border-base-400">
                          The segment under the playhead plays its own mix.
                        </p>
                      )}
                    </div>
                  </div>
                )}

                <button
                  onClick={() => {
                    const current = videoScaleRef.current || 1;
                    applyVideoScale(current - 0.5);
                  }}
                  disabled={videoScale <= 1}
                  className="flex items-center justify-center p-1 text-white cursor-pointer transition-colors border rounded-md border-base-400 hover:text-accent hover:bg-accent/20 disabled:opacity-50 disabled:cursor-not-allowed"
                  aria-label="Zoom out"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <button
                  onClick={() => {
                    const current = videoScaleRef.current || 1;
                    applyVideoScale(current + 0.5);
                  }}
                  disabled={videoScale >= 4}
                  className="flex items-center justify-center p-1 text-white cursor-pointer transition-colors border rounded-md border-base-400 hover:text-accent hover:bg-accent/20 disabled:opacity-50 disabled:cursor-not-allowed"
                  aria-label="Zoom in"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
                <div className="relative" ref={speedDropdownRef}>
                  <button
                    ref={speedButtonRef}
                    type="button"
                    className="flex items-center justify-center gap-1 px-2 py-1 text-xs font-medium text-white cursor-pointer transition-colors border rounded-md border-base-400 hover:text-accent hover:bg-accent/20"
                    aria-label="Change playback speed"
                    aria-haspopup="menu"
                    aria-expanded={showSpeedMenu}
                    onClick={() => {
                      if (showSpeedMenu) {
                        setShowSpeedMenu(false);
                        speedButtonRef.current?.blur();
                      } else {
                        setShowSpeedMenu(true);
                      }
                    }}
                  >
                    <span>{formatPlaybackRateLabel(playbackRate)}</span>
                  </button>
                  <div
                    className={`absolute right-0 bottom-full z-50 mb-2 border rounded-md shadow-lg bg-black/90 border-base-400 transition-all duration-300 ${showSpeedMenu ? 'opacity-100 translate-y-0 pointer-events-auto' : 'opacity-0 translate-y-2 pointer-events-none'}`}
                    inert={!showSpeedMenu}
                  >
                    <div className="flex flex-col">
                      {PLAYBACK_SPEEDS.map((speed) => {
                        const isActive = speed === playbackRate;
                        return (
                          <button
                            key={speed}
                            role="menuitemradio"
                            aria-checked={isActive}
                            onClick={() => {
                              setPlaybackRateForPlayer(speed);
                              setShowSpeedMenu(false);
                              speedButtonRef.current?.blur();
                            }}
                            className={`flex w-full items-center justify-center px-3 py-1 cursor-pointer text-sm transition-colors ${isActive ? 'text-white bg-accent/20' : 'text-white/80 hover:text-white hover:bg-accent/10'}`}
                          >
                            <span>{formatPlaybackRateLabel(speed)}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <button
                  onClick={toggleFullscreen}
                  className="text-white cursor-pointer transition-colors hover:text-accent"
                  aria-label={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}
                >
                  {isFullscreen ? (
                    <Minimize className="w-5 h-5" />
                  ) : (
                    <Maximize className="w-5 h-5" />
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
        <div
          // The height is fixed with room for the scrollbar, so zooming in does not move the layout
          className={`relative w-full mt-2 overflow-x-auto overflow-y-hidden select-none shrink-0 timeline-wrapper ${hasBookmarkLane ? 'h-[106px]' : 'h-[82px]'}`}
          ref={scrollContainerRef}
        >
          <div
            className={`relative overflow-hidden ${hasBookmarkLane ? 'h-[44px]' : 'h-[20px]'}`}
            style={{
              width: `${duration * pixelsPerSecond}px`,
              minWidth: '100%',
            }}
          >
            {bookmarkGroups.map(({ left, items }) => {
              const [{ bookmark, time }] = items;
              const Icon = getIconMapping(video.igdbId)[bookmark.type] || Skull;
              const label = items
                .map(
                  ({ bookmark: { type, subtype }, time: at }) =>
                    `${type}${subtype ? ` - ${subtype}` : ''} (${formatTime(at)})`,
                )
                .join('\n');
              // Keep the icon inside the timeline; the stem still marks the exact position
              const shift =
                Math.max(11, Math.min(left, duration * pixelsPerSecond - 11)) - left - 11;
              const remove = () => {
                if (items.length === 1) handleDeleteBookmark(bookmark.id);
              };

              return (
                <div key={bookmark.id} className="ed-bookmark" style={{ left }}>
                  <button
                    style={{ transform: `translateX(${shift}px)` }}
                    title={`${label}\n${items.length === 1 ? 'Right-click or Delete removes it' : 'Zoom in to separate them'}`}
                    aria-label={label}
                    onMouseDown={keepKeysOnPlayer}
                    onClick={() => seekTo(time - (bookmark.type === BookmarkType.Manual ? 10 : 5))}
                    onKeyDown={(e) => {
                      if (e.key === 'Delete') remove();
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      remove();
                    }}
                  >
                    <Icon />
                    {items.length > 1 && <span>{items.length}</span>}
                  </button>
                </div>
              );
            })}
            <TimelineRuler
              duration={duration}
              pixelsPerSecond={pixelsPerSecond}
              page={scrollPage}
              pageWidth={containerWidth}
            />
          </div>
          <div
            className="timeline-container bg-base-300 border border-base-400 rounded-lg relative h-[50px] w-full overflow-hidden"
            style={{
              width: `${duration * pixelsPerSecond}px`,
              minWidth: '100%',
            }}
            onClick={handleTimelineClick}
          >
            {settings.showAudioWaveformInTimeline && (
              <canvas
                ref={waveformCanvasRef}
                height={49}
                className="absolute top-0 pointer-events-none"
                style={{
                  height: '49px',
                  opacity: 0.6,
                }}
              />
            )}
            {sortedSegments.map((seg) => {
              const left = seg.startTime * pixelsPerSecond;
              const width = Math.max(4, (seg.endTime - seg.startTime) * pixelsPerSecond);
              const hidden = seg.fileName !== video.fileName;
              return (
                <div
                  key={seg.id}
                  className={`absolute top-0 left-0 h-full cursor-move ${hidden ? 'hidden' : ''} transition-colors overflow-hidden rounded-r-sm rounded-l-sm shadow-md
                                                bg-primary/20 border ${hoveredSegmentId === seg.id ? 'border-primary/60' : 'border-primary/20'}`}
                  style={{ left: `${left}px`, width: `${width}px` }}
                  onMouseEnter={() => {
                    setHoveredSegmentId(seg.id);
                  }}
                  onMouseLeave={() => {
                    setHoveredSegmentId(null);
                  }}
                  onMouseDown={(e) => handleSegmentMouseDown(e, seg.id)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    removeSegment(seg.id);
                  }}
                >
                  {audioTracks.isMultiTrack &&
                    video.audioTrackNames &&
                    video.audioTrackNames.length > 1 && (
                      <button
                        title="Segment audio"
                        aria-label={`Audio of segment ${formatTime(seg.startTime)} - ${formatTime(seg.endTime)}`}
                        className={`absolute top-[4px] right-[12px] flex items-center justify-center w-5 h-5 rounded z-10 cursor-pointer transition-opacity focus-visible:opacity-100 bg-black/45 text-white/70 hover:bg-black/65 ${hoveredSegmentId === seg.id || (timelineAudioMenu?.segId === seg.id && timelineAudioMenu.visible) ? 'opacity-100' : 'opacity-0'}`}
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (timelineAudioMenu?.segId === seg.id && timelineAudioMenu.visible) {
                            setTimelineAudioMenu((prev) =>
                              prev ? { ...prev, visible: false } : null,
                            );
                            return;
                          }
                          const rect = e.currentTarget.getBoundingClientRect();
                          const trackCount = video.audioTrackNames?.length ?? 0;
                          const estimatedHeight = 16 + trackCount * 24;
                          const fitsBelow = rect.bottom + 4 + estimatedHeight <= window.innerHeight;
                          const top = fitsBelow
                            ? rect.bottom + 4
                            : Math.max(8, rect.top - 4 - estimatedHeight);
                          const next = {
                            segId: seg.id,
                            x: rect.left,
                            y: top,
                            flipUp: !fitsBelow,
                            visible: false,
                          };
                          setTimelineAudioMenu(next);
                          requestAnimationFrame(() =>
                            setTimelineAudioMenu((prev) =>
                              prev ? { ...prev, visible: true } : null,
                            ),
                          );
                        }}
                      >
                        <Headphones className="w-3 h-3" />
                      </button>
                    )}

                  {(['start', 'end'] as const).map((edge) => {
                    const time = edge === 'start' ? seg.startTime : seg.endTime;
                    return (
                      <div
                        key={edge}
                        className={`ed-handle ${edge === 'start' ? 'left-0' : 'right-0 justify-end'} ${resizingSegmentId === seg.id && resizeDirection === edge ? 'is-active' : ''}`}
                        role="slider"
                        tabIndex={0}
                        aria-label={`Segment ${edge}`}
                        aria-valuemin={edge === 'start' ? 0 : seg.startTime}
                        aria-valuemax={edge === 'start' ? seg.endTime : duration}
                        aria-valuenow={time}
                        aria-valuetext={formatTime(time)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleResizeMouseDown(e, seg.id, edge);
                        }}
                        onKeyDown={(e) => handleResizeKeyDown(e, seg, edge)}
                        onKeyUp={refreshMovedThumbnail}
                      />
                    );
                  })}
                </div>
              );
            })}
            {resizingSegmentId == null && (
              <div ref={markerRef} className="ed-playhead" onMouseDown={handleMarkerDragStart} />
            )}
          </div>
        </div>
        {timelineAudioMenu &&
          (() => {
            const menuSeg = segments.find((s) => s.id === timelineAudioMenu.segId);
            if (!menuSeg || !video.audioTrackNames) return null;
            const mutedTracks = menuSeg.mutedAudioTracks ?? [];
            const trackVolumes = menuSeg.audioTrackVolumes ?? {};
            return (
              <div
                className={`fixed p-2 bg-black/90 rounded-lg border border-base-400 min-w-48 z-[200] cursor-default transition-all duration-300 ${
                  timelineAudioMenu.visible
                    ? 'opacity-100 translate-y-0 pointer-events-auto'
                    : timelineAudioMenu.flipUp
                      ? 'opacity-0 translate-y-2 pointer-events-none'
                      : 'opacity-0 -translate-y-2 pointer-events-none'
                }`}
                style={{ left: timelineAudioMenu.x, top: timelineAudioMenu.y }}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
              >
                {video.audioTrackNames.map((name, i) => {
                  const isMuted = mutedTracks.includes(i);
                  const vol = trackVolumes[i] ?? 1;
                  return (
                    <div key={i} className="flex items-center justify-between gap-2 py-0.5">
                      <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={!isMuted}
                          onChange={() => {
                            let newMuted: number[];
                            if (isMuted) {
                              // Enabling this track
                              if (i === 0) {
                                // Enabling Full Mix: mute all individual tracks
                                newMuted = (video.audioTrackNames ?? [])
                                  .map((_, idx) => idx)
                                  .filter((idx) => idx !== 0);
                              } else {
                                // Enabling an individual track: mute Full Mix
                                newMuted = mutedTracks.filter((t) => t !== i);
                                if (!newMuted.includes(0)) newMuted.push(0);
                              }
                            } else {
                              // Muting this track
                              newMuted = [...mutedTracks, i];
                            }
                            updateSegment({ id: menuSeg.id, mutedAudioTracks: newMuted });
                          }}
                          className="checkbox checkbox-primary checkbox-xs shrink-0"
                        />
                        <span className="text-xs text-white/80 truncate">
                          {name.replace(' (Default)', '')}
                        </span>
                      </label>
                      <div className="flex items-center gap-2 shrink-0">
                        <input
                          type="range"
                          min="0"
                          max="1"
                          step="0.02"
                          aria-label={`${name} volume`}
                          value={vol}
                          onChange={(e) => {
                            const newVolumes = {
                              ...trackVolumes,
                              [i]: parseFloat(e.target.value),
                            };
                            updateSegment({ id: menuSeg.id, audioTrackVolumes: newVolumes });
                          }}
                          className={`w-16 h-1 rounded-lg appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-moz-range-thumb]:border-0 ${
                            isMuted
                              ? '[&::-webkit-slider-thumb]:w-0 [&::-webkit-slider-thumb]:h-0 [&::-moz-range-thumb]:w-0 [&::-moz-range-thumb]:h-0'
                              : '[&::-webkit-slider-thumb]:w-2 [&::-webkit-slider-thumb]:h-2 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[var(--color-accent)] [&::-moz-range-thumb]:w-2 [&::-moz-range-thumb]:h-2 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-[var(--color-accent)]'
                          }`}
                          style={{
                            backgroundImage: `linear-gradient(to right, var(--color-accent) ${(isMuted ? 0 : vol) * 100}%, #4b5563 ${(isMuted ? 0 : vol) * 100}%)`,
                          }}
                        />
                        <span className="text-[10px] text-white/50 w-7 text-right tabular-nums">
                          {Math.round(vol * 100)}%
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })()}
        <div className="editor-bar shrink-0" onMouseDown={keepKeysOnPlayer}>
          <div className="ed-group">
            <button
              className="ed-btn"
              onClick={() => skipTime(-5)}
              title="Back 5s (Left)"
              aria-label="Back 5 seconds"
            >
              <RotateCcw />
            </button>
            <button
              className="ed-btn ed-play"
              onClick={handlePlayPause}
              title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? <Pause /> : <Play />}
            </button>
            <button
              className="ed-btn"
              onClick={() => skipTime(5)}
              title="Forward 5s (Right)"
              aria-label="Forward 5 seconds"
            >
              <RotateCw />
            </button>
          </div>
          {hasSegmentTools && (
            <>
              <button className="ed-btn" onClick={handleAddSegment}>
                {showNoSegmentsIndicator && <span className="ed-dot animate-pulse" />}
                <SquarePlus />
                <span>Add Segment</span>
              </button>
              <div className="flex items-center gap-2">
                <DropdownSelect
                  items={clipSizeOptions}
                  value={clipSizeOption}
                  onChange={setClipSizeOption}
                  ariaLabel="Clip size limit"
                  buttonClassName="ed-btn ed-select"
                />
                {clipSizeOption === 'custom' && (
                  <input
                    type="number"
                    min={1}
                    max={2147483647}
                    step={1}
                    aria-label="Custom clip size limit in MB"
                    aria-invalid={invalidClipSize}
                    title="Enter a whole number of MB greater than zero"
                    placeholder="MB"
                    className="input input-sm h-9 w-20 rounded-[10px] text-[13px]"
                    value={customClipSize}
                    onChange={(event) => setCustomClipSize(event.target.value)}
                  />
                )}
              </div>
              <button
                className="ed-btn ed-cta"
                onClick={handleCreateClip}
                disabled={!isConnected || invalidClipSize || isCreatingClip}
                title={!isConnected ? 'Waiting for ScreenLoop to reconnect' : undefined}
              >
                {isCreatingClip ? (
                  <span className="loading loading-spinner w-4 h-4" />
                ) : (
                  <Clapperboard />
                )}
                <span>{isCreatingClip ? 'Creating...' : 'Create Clip'}</span>
              </button>
            </>
          )}
          {video.type !== 'Session' && (
            <button
              className="ed-btn"
              onClick={handleCopyFile}
              disabled={!isConnected}
              title={!isConnected ? 'Waiting for ScreenLoop to reconnect' : undefined}
            >
              {fileCopied ? <Check className="text-primary" /> : <Copy />}
              <span>{fileCopied ? 'Copied' : 'Copy'}</span>
            </button>
          )}

          <div className="flex items-center gap-2 ml-auto">
            {hasSegmentTools && (
              <div className="ed-group">
                {availableBookmarkTypes.map((type) => (
                  <button
                    key={type}
                    onClick={() => toggleBookmarkType(type)}
                    className={`ed-btn ${selectedBookmarkTypes.has(type) ? 'is-on' : ''}`}
                    aria-pressed={selectedBookmarkTypes.has(type)}
                    title={`${selectedBookmarkTypes.has(type) ? 'Hide' : 'Show'} ${type.toLowerCase()} bookmarks`}
                    aria-label={`${type} bookmarks`}
                  >
                    {React.createElement(getIconMapping(video.igdbId)[type] || Skull)}
                  </button>
                ))}
                {availableBookmarkTypes.length > 0 && <span className="ed-sep" />}
                <button
                  className="ed-btn"
                  onClick={handleAddBookmark}
                  disabled={!isConnected}
                  title={!isConnected ? 'Waiting for ScreenLoop to reconnect' : 'Add bookmark'}
                  aria-label="Add bookmark"
                >
                  <BookmarkPlus />
                </button>
              </div>
            )}
            <div className="ed-group">
              <button
                className="ed-btn"
                onClick={() => handleZoomChange(false)}
                disabled={zoom <= 1}
                title="Zoom out"
                aria-label="Zoom timeline out"
              >
                <Minus />
              </button>
              <span className="ed-zoom">{zoom < 10 ? zoom.toFixed(1) : Math.round(zoom)}x</span>
              <button
                className="ed-btn"
                onClick={() => handleZoomChange(true)}
                disabled={zoom >= 500}
                title="Zoom in"
                aria-label="Zoom timeline in"
              >
                <Plus />
              </button>
            </div>
          </div>
        </div>
      </div>
      {hasSegmentTools && (
        <div className="flex flex-col h-full pt-4 pl-4 pr-1 border-l bg-base-300 text-neutral-content w-52 2xl:w-70.25 border-base-400">
          <div className="flex-1 min-h-0 p-1 mt-1 overflow-y-auto [scrollbar-gutter:stable]">
            {segments.length === 0 && (
              <div className="ed-empty">
                <SquarePlus />
                <p>No segments yet</p>
                <span>
                  Add one at the playhead, then drag its edges. Create Clip joins them from top to
                  bottom.
                </span>
              </div>
            )}
            {segments.map((seg, index) => (
              <SegmentCard
                key={seg.id}
                segment={seg}
                index={index}
                moveCard={moveCard}
                formatTime={formatTime}
                isHovered={hoveredSegmentId === seg.id}
                setHoveredSegmentId={setHoveredSegmentId}
                removeSegment={removeSegment}
                audioTrackNames={video.audioTrackNames}
                onMutedAudioTracksChange={setSegmentMutedTracks}
                onAudioTrackVolumesChange={setSegmentVolumes}
              />
            ))}
          </div>
          <div className="flex items-center justify-between my-3 mr-3">
            <label className="flex items-center cursor-pointer">
              <input
                type="checkbox"
                name="clipClearSegmentsAfterCreatingClip"
                checked={settings.clipClearSegmentsAfterCreatingClip}
                onChange={(e) =>
                  updateSettings({ clipClearSegmentsAfterCreatingClip: e.target.checked })
                }
                className="checkbox checkbox-sm checkbox-accent"
              />
              <span className="ml-2 text-sm">Auto-Clear Segments</span>
            </label>
          </div>
          <div className="flex items-center h-10 gap-0 px-0 mb-2 mr-3 rounded-lg bg-base-300 tooltip">
            <Button
              variant="primary"
              size="sm"
              className="w-full h-10 py-0 hover:text-accent"
              onClick={clearAllSegments}
              disabled={segments.length === 0}
            >
              <Trash2 className="w-4 h-4" />
              <span>Clear</span>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
