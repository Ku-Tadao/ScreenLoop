import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  ReactNode,
} from 'react';

type ModalSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl';

interface ModalOptions {
  size?: ModalSize;
  /** Runs when the modal goes away without an answer: Escape, backdrop, or another modal replacing it. */
  onDismiss?: () => void;
}

interface ModalContextType {
  openModal: (content: ReactNode, options?: ModalOptions) => void;
  closeModal: () => void;
}

const ModalContext = createContext<ModalContextType | undefined>(undefined);

const SIZE_CLASS: Record<ModalSize, string> = {
  sm: 'max-w-sm w-full',
  md: 'max-w-md w-full',
  lg: 'max-w-lg w-full',
  xl: 'max-w-xl w-full',
  '2xl': 'max-w-2xl w-full',
  '3xl': 'max-w-3xl w-full',
};

export const ModalProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const modalRef = useRef<HTMLDialogElement>(null);
  const [modalContent, setModalContent] = useState<ReactNode>(null);
  const [sizeClass, setSizeClass] = useState('');
  const cleanupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onDismissRef = useRef<(() => void) | undefined>(undefined);

  const clearPendingCleanup = useCallback(() => {
    if (cleanupTimerRef.current !== null) {
      clearTimeout(cleanupTimerRef.current);
      cleanupTimerRef.current = null;
    }
  }, []);

  const openModal = useCallback(
    (content: ReactNode, options?: ModalOptions) => {
      clearPendingCleanup();
      onDismissRef.current?.();
      onDismissRef.current = options?.onDismiss;
      setModalContent(content);
      setSizeClass(options?.size ? SIZE_CLASS[options.size] : '');
    },
    [clearPendingCleanup],
  );

  // The browser itself returns focus to the element that had it when the dialog closes.
  useLayoutEffect(() => {
    const dialog = modalRef.current;
    if (!dialog || !modalContent) return;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
  }, [modalContent]);

  const closeModal = useCallback(() => {
    onDismissRef.current = undefined;
    modalRef.current?.close();
    clearPendingCleanup();
    cleanupTimerRef.current = setTimeout(() => {
      cleanupTimerRef.current = null;
      setModalContent(null);
      setSizeClass('');
    }, 150);
  }, [clearPendingCleanup]);

  const dismiss = () => {
    onDismissRef.current?.();
    closeModal();
  };

  useEffect(
    () => () => {
      clearPendingCleanup();
    },
    [clearPendingCleanup],
  );

  const contextValue = useMemo(() => ({ openModal, closeModal }), [openModal, closeModal]);

  return (
    <ModalContext.Provider value={contextValue}>
      {children}
      {modalContent && (
        <dialog
          ref={modalRef}
          className="modal modal-bottom sm:modal-middle"
          aria-labelledby="modal-title"
          onCancel={(event) => {
            event.preventDefault();
            dismiss();
          }}
          onClose={() => {
            // The browser can close a dialog without a cancel event. The event also arrives late,
            // when another modal may already be open.
            if (!modalRef.current?.open) dismiss();
          }}
        >
          <div className={`modal-box max-h-[90vh] bg-base-300 ${sizeClass}`}>{modalContent}</div>
          {/* A button only gets a click when the press also started on it, so a text selection
              dragged out of the box does not close the modal. */}
          <div className="modal-backdrop">
            <button type="button" tabIndex={-1} aria-label="Close dialog" onClick={dismiss} />
          </div>
        </dialog>
      )}
    </ModalContext.Provider>
  );
};

export const useModal = (): ModalContextType => {
  const context = useContext(ModalContext);
  if (!context) {
    throw new Error('useModal must be used within a ModalProvider');
  }
  return context;
};
