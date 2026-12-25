import { createContext, useContext, useState, ReactNode, useEffect, useRef } from 'react';
import { State, initialState, reuseUnchangedContent } from '../Models/types';

const AppStateContext = createContext<State>(initialState);
// Changes several times a second while recording, so it has its own context: only the
// meter that shows it re-renders.
const SystemAudioLevelContext = createContext(0);

export function useAppState(): State {
  return useContext(AppStateContext);
}

export function useSystemAudioLevel(): number {
  return useContext(SystemAudioLevelContext);
}

interface AppStateProviderProps {
  children: ReactNode;
}

export function AppStateProvider({ children }: AppStateProviderProps) {
  const STORAGE_KEY = 'ScreenLoop.appstate.v1';

  const loadCachedState = (): State => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return initialState;
      const cached = JSON.parse(raw);
      const revived: State = { ...initialState, ...cached };
      // Do not restore live recording info from cache
      revived.recording = undefined;
      revived.preRecording = undefined;
      revived.hasLoadedObs = false;
      return revived;
    } catch {
      return initialState;
    }
  };

  const [appState, setAppState] = useState<State>(() => loadCachedState());
  const [systemAudioLevel, setSystemAudioLevel] = useState(0);

  // State pushes come in bursts and can include the whole library. Coalesce the writes and
  // skip the live-only fields that loadCachedState throws away anyway.
  const pendingStateRef = useRef<State | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  const scheduleCacheSave = (value: State) => {
    pendingStateRef.current = value;
    if (saveTimerRef.current !== null) return;

    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      const snapshot = pendingStateRef.current;
      pendingStateRef.current = null;
      if (!snapshot) return;

      try {
        const persisted: Partial<State> = { ...snapshot };
        delete persisted.recording;
        delete persisted.preRecording;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted));
      } catch {
        // ignore caching errors
      }
    }, 1000);
  };

  useEffect(() => {
    const updateAudioLevel = (value: unknown) => {
      const level = Number(value);
      if (Number.isFinite(level)) setSystemAudioLevel(level);
    };

    const handleWebSocketMessage = (event: CustomEvent<any>) => {
      const data = event.detail;

      if (data.method === 'State') {
        const { systemAudioLevel: level, ...changes } = data.content;
        if (level !== undefined) updateAudioLevel(level);
        setAppState((prev) => {
          const next: State = { ...prev, ...changes };
          if (changes.content) next.content = reuseUnchangedContent(prev.content, changes.content);
          scheduleCacheSave(next);
          return next;
        });
      } else if (data.method === 'SystemAudioLevel') {
        updateAudioLevel(data.content?.level);
      }
    };

    window.addEventListener('websocket-message', handleWebSocketMessage as EventListener);
    return () => {
      window.removeEventListener('websocket-message', handleWebSocketMessage as EventListener);
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, []);

  return (
    <AppStateContext.Provider value={appState}>
      <SystemAudioLevelContext.Provider value={systemAudioLevel}>
        {children}
      </SystemAudioLevelContext.Provider>
    </AppStateContext.Provider>
  );
}
