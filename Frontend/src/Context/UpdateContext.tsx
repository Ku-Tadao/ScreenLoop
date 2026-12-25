import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useState,
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
} from 'react';
import {
  isUpdateProgressMessage,
  isReleaseNotesMessage,
  isShowReleaseNotesMessage,
} from '../Models/WebSocketMessages';
import { useModal } from './ModalContext';
import { ReleaseNotesContext } from '../App';
import { sendMessageToBackend } from '../Utils/MessageUtils';

// The markdown renderer is only needed here, so it stays out of the first load.
const ReleaseNotesModal = lazy(() => import('../Components/ReleaseNotesModal'));

export interface UpdateProgress {
  version: string;
  progress: number;
  status: 'downloading' | 'downloaded' | 'ready' | 'error';
  message: string;
}

interface UpdateContextType {
  updateInfo: UpdateProgress | null;
  openReleaseNotesModal: (filterVersion?: string | null) => void;
  clearUpdateInfo: () => void;
  checkForUpdates: () => void;
}

const UpdateContext = createContext<UpdateContextType | undefined>(undefined);

const checkForUpdates = () => sendMessageToBackend('CheckForUpdates');

export function UpdateProvider({ children }: { children: ReactNode }) {
  const [updateInfo, setUpdateInfo] = useState<UpdateProgress | null>(null);
  const { openModal, closeModal } = useModal();
  const { setReleaseNotes } = useContext(ReleaseNotesContext);

  const openReleaseNotesModal = useCallback(
    (filterVersion: string | null = __APP_VERSION__) => {
      openModal(
        <Suspense fallback={<h2 id="modal-title">What's New</h2>}>
          <ReleaseNotesModal onClose={closeModal} filterVersion={filterVersion} />
        </Suspense>,
        { size: 'xl' },
      );
    },
    [closeModal, openModal],
  );

  useEffect(() => {
    let oldVersionTimer: ReturnType<typeof setTimeout> | undefined;
    const handleWebSocketMessage = (event: CustomEvent<any>) => {
      const message = event.detail;

      if (isUpdateProgressMessage(message)) {
        setUpdateInfo(message.content);
      }

      if (isReleaseNotesMessage(message)) {
        // Handle the ReleaseNotes message
        if (message.content && message.content.releaseNotesList) {
          setReleaseNotes(message.content.releaseNotesList);
        }
      }

      if (isShowReleaseNotesMessage(message)) {
        openReleaseNotesModal(message.content);
      }
    };

    // Listen for WebSocket messages
    window.addEventListener('websocket-message', handleWebSocketMessage as EventListener);

    // Check if there's an old version stored (set during app update)
    const oldVersion = localStorage.getItem('oldAppVersion');
    if (oldVersion) {
      // Small delay to ensure modal system is ready. The key goes only when the notes open:
      // cleaning up this effect first would otherwise lose them.
      oldVersionTimer = setTimeout(() => {
        localStorage.removeItem('oldAppVersion');
        openReleaseNotesModal(oldVersion);
      }, 1000);
    }

    return () => {
      window.removeEventListener('websocket-message', handleWebSocketMessage as EventListener);
      if (oldVersionTimer) clearTimeout(oldVersionTimer);
    };
  }, [openReleaseNotesModal, setReleaseNotes]);

  const contextValue = useMemo(
    () => ({
      updateInfo,
      openReleaseNotesModal,
      clearUpdateInfo: () => setUpdateInfo(null),
      checkForUpdates,
    }),
    [updateInfo, openReleaseNotesModal],
  );

  return <UpdateContext.Provider value={contextValue}>{children}</UpdateContext.Provider>;
}

export function useUpdate() {
  const context = useContext(UpdateContext);
  if (context === undefined) {
    throw new Error('useUpdate must be used within an UpdateProvider');
  }
  return context;
}
