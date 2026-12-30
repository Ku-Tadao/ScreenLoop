import { createContext, useContext, ReactNode, useMemo, useRef } from 'react';
import useWebSocket, { ReadyState } from 'react-use-websocket';
import { sendMessageToBackend } from '../Utils/MessageUtils';

interface WebSocketContextType {
  isConnected: boolean;
}

const WebSocketContext = createContext<WebSocketContextType | undefined>(undefined);

interface WebSocketMessage {
  method: string;
  content: any;
}

export function WebSocketProvider({ children }: { children: ReactNode }) {
  // Ref to track if we've already handled a version mismatch (prevent multiple reloads)
  const versionCheckHandled = useRef(false);
  // Ref to track if this is a reconnection (not initial connection)
  const hasConnectedBefore = useRef(false);

  // Configure WebSocket with reconnection and heartbeat
  const { readyState } = useWebSocket('ws://localhost:44030/', {
    onOpen: () => {
      // Check if this is a reconnection
      if (hasConnectedBefore.current) {
        console.log('WebSocket reconnected after disconnect - resyncing state');
      } else {
        console.log('WebSocket connected for the first time');
        hasConnectedBefore.current = true;
      }

      sendMessageToBackend('NewConnection');
    },
    onClose: (event) => {
      console.warn('WebSocket closed:', event.code, event.reason);
    },
    onError: (event) => {
      console.error('WebSocket error:', event);
    },
    onMessage: (event) => {
      // The heartbeat reply is a bare string, not a JSON envelope.
      if (typeof event.data !== 'string' || event.data === 'pong') return;

      try {
        const data: WebSocketMessage = JSON.parse(event.data);
        // Both of these arrive several times a second while recording.
        if (data.method !== 'RecordingPreviewFrame' && data.method !== 'SystemAudioLevel') {
          // Name only: a logged object stays in memory, and State can carry the whole library.
          console.log('WebSocket message received:', data.method);
        }

        // Handle version check
        if (data.method === 'AppVersion' && !versionCheckHandled.current) {
          versionCheckHandled.current = true;
          const backendVersion = data.content?.version;

          // Reload at most once per backend version: if the reloaded page still does not match
          // (a local build, a stale cache), reloading again would loop forever.
          const alreadyReloaded = sessionStorage.getItem('versionReloadFor') === backendVersion;
          if (backendVersion && backendVersion !== __APP_VERSION__ && !alreadyReloaded) {
            sessionStorage.setItem('versionReloadFor', backendVersion);
            console.log(
              `Version mismatch: Backend ${backendVersion}, Frontend ${__APP_VERSION__}. Reloading...`,
            );
            // Store the old version before reloading
            localStorage.setItem('oldAppVersion', __APP_VERSION__);
            window.location.reload();
            return;
          }
        }

        // Dispatch the message to all listeners
        window.dispatchEvent(
          new CustomEvent('websocket-message', {
            detail: data,
          }),
        );
      } catch (error) {
        console.error('Failed to parse WebSocket message:', error);
      }
    },
    // onMessage handles everything; without this the hook also stores each message in state
    // and re-renders this provider for it.
    filter: () => false,
    shouldReconnect: () => {
      console.log('WebSocket closed, will attempt to reconnect');
      return true;
    },
    reconnectAttempts: Infinity,
    reconnectInterval: 3000,
    heartbeat: {
      message: 'ping',
      returnMessage: 'pong',
      // A hidden window's timers run once a minute, so anything under that would drop a healthy
      // connection every minute and load the whole library again.
      timeout: 90000,
      interval: 15000,
    },
  });

  const isConnected = readyState === ReadyState.OPEN;
  const contextValue = useMemo(() => ({ isConnected }), [isConnected]);

  return <WebSocketContext.Provider value={contextValue}>{children}</WebSocketContext.Provider>;
}

export function useWebSocketContext() {
  const context = useContext(WebSocketContext);
  if (!context) {
    throw new Error('useWebSocketContext must be used within a WebSocketProvider');
  }
  return context;
}
