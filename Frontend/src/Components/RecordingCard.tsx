import { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { PreRecording, Recording } from '../Models/types';

const pad = (n: number) => String(n).padStart(2, '0');

interface RecordingCardProps {
  recording?: Recording;
  preRecording?: PreRecording;
}

const RecordingCard: React.FC<RecordingCardProps> = ({ recording, preRecording }) => {
  const timerRef = useRef<HTMLSpanElement>(null);
  const previewImgRef = useRef<HTMLImageElement>(null);
  const [showShockwave, setShowShockwave] = useState(false);
  const [previewEnabled, setPreviewEnabled] = useState(false);
  const [hasPreviewFrame, setHasPreviewFrame] = useState(false);

  // Listen for bookmark created, preview state, and preview-frame events
  useEffect(() => {
    const handleMessage = (event: CustomEvent) => {
      const method = event.detail?.method;
      if (method === 'BookmarkCreated') {
        setShowShockwave(true);
        // Reset after animation completes
        setTimeout(() => setShowShockwave(false), 600);
      } else if (method === 'RecordingPreviewState') {
        const enabled = !!event.detail?.content?.enabled;
        setPreviewEnabled((prev) => {
          // On re-enable, hide the stale frame via opacity so the new one fades in.
          // (We don't clear src — a blank src would render the broken-image icon.)
          // On disable, keep hasPreviewFrame so the last frame stays visible through the exit animation.
          if (enabled && !prev) {
            setHasPreviewFrame(false);
          }
          return enabled;
        });
      } else if (method === 'RecordingPreviewFrame') {
        const img = previewImgRef.current;
        const b64 = event.detail?.content?.jpegBase64;
        if (img && typeof b64 === 'string' && b64.length > 0) {
          img.src = `data:image/jpeg;base64,${b64}`;
          setHasPreviewFrame(true);
        }
      }
    };

    window.addEventListener('websocket-message', handleMessage as EventListener);
    return () => {
      window.removeEventListener('websocket-message', handleMessage as EventListener);
    };
  }, []);

  // Reset preview-enabled when recording stops; let the exit animation play with the last frame still visible.
  useEffect(() => {
    if (!recording) {
      setPreviewEnabled(false);
    }
  }, [recording]);

  useEffect(() => {
    if (preRecording) {
      if (timerRef.current) timerRef.current.textContent = '00:00';
      return;
    }

    if (!recording?.startTime) return;

    const startTime = new Date(recording.startTime).getTime();

    const updateElapsedTime = () => {
      if (!timerRef.current) return;
      const now = Date.now();
      const secondsElapsed = Math.max(0, Math.floor((now - startTime) / 1000));

      const hours = Math.floor(secondsElapsed / 3600);
      const minutes = Math.floor((secondsElapsed % 3600) / 60);
      const seconds = secondsElapsed % 60;

      timerRef.current.textContent =
        hours > 0
          ? `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
          : `${pad(minutes)}:${pad(seconds)}`;
    };

    updateElapsedTime();
    const intervalId = setInterval(updateElapsedTime, 1000);
    return () => clearInterval(intervalId);
  }, [recording?.startTime, preRecording]);

  return (
    <div className="sidebar-card relative">
      {/* Shockwave effect on bookmark creation */}
      {showShockwave && (
        <div className="absolute inset-0 z-20 pointer-events-none overflow-hidden rounded-[10px]">
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-0 h-0 rounded-full bg-primary/40 animate-shockwave" />
        </div>
      )}
      {/* Recording Indicator */}
      <div className="relative z-10 flex items-center gap-2 text-sm font-medium">
        <span
          className={`h-2.5 w-2.5 shrink-0 rounded-[3px] ${preRecording ? 'bg-warning' : 'bg-screen-red'}`}
        ></span>
        <span className="min-w-0 truncate">{preRecording ? preRecording.status : 'Recording'}</span>
        <span ref={timerRef} className="ml-auto tabular-nums">
          00:00
        </span>
      </div>
      <p
        className="relative z-10 mt-1 truncate text-xs text-screen-muted"
        title={preRecording ? preRecording.game : recording?.game}
      >
        {preRecording ? preRecording.game : recording?.game}
      </p>

      {/* Live preview (toggled by hotkey while actively recording) */}
      <AnimatePresence initial={false}>
        {recording && previewEnabled && (
          <motion.div
            initial={{ opacity: 0, height: 0, marginTop: 0 }}
            animate={{
              opacity: 1,
              height: 'auto',
              marginTop: 8,
              transition: {
                duration: 0.25,
                height: { type: 'spring', stiffness: 300, damping: 30 },
              },
            }}
            exit={{ opacity: 0, height: 0, marginTop: 0, transition: { duration: 0.2 } }}
            className="relative z-10 w-full overflow-hidden"
          >
            <div className="aspect-video w-full overflow-hidden rounded bg-black">
              <img
                ref={previewImgRef}
                alt=""
                className={`h-full w-full object-contain transition-opacity duration-200 ${hasPreviewFrame ? 'opacity-100' : 'opacity-0'}`}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default RecordingCard;
