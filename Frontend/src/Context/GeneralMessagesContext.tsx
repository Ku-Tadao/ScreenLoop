import { ReactNode, useCallback, useEffect } from 'react';
import {
  isShowModalMessage,
  isStorageWarningMessage,
  isRecoveryPromptMessage,
  ModalMessage,
  StorageWarningMessage,
  RecoveryPromptMessage,
} from '../Models/WebSocketMessages';
import { useModal } from './ModalContext';
import GenericModal from '../Components/GenericModal';
import ConfirmationModal from '../Components/ConfirmationModal';
import RecoveryModal from '../Components/RecoveryModal';
import { sendMessageToBackend } from '../Utils/MessageUtils';

export function GeneralMessagesProvider({ children }: { children: ReactNode }) {
  const { openModal, closeModal } = useModal();

  const openGenericModal = useCallback(
    (modalData: ModalMessage) => {
      openModal(
        <GenericModal
          title={modalData.title}
          subtitle={modalData.subtitle}
          description={modalData.description}
          type={modalData.type}
          onClose={closeModal}
        />,
      );
    },
    [closeModal, openModal],
  );

  const openStorageWarningModal = useCallback(
    (warningData: StorageWarningMessage) => {
      const answer = (confirmed: boolean) =>
        sendMessageToBackend('StorageWarningConfirm', {
          warningId: warningData.warningId,
          confirmed,
          action: warningData.action,
          actionData: warningData.actionData,
        });

      openModal(
        <ConfirmationModal
          title={warningData.title}
          description={warningData.description}
          confirmText={warningData.confirmText}
          cancelText={warningData.cancelText}
          onConfirm={() => {
            answer(true);
            closeModal();
          }}
          onCancel={() => {
            answer(false);
            closeModal();
          }}
        />,
        // The backend keeps the import or folder change pending until it gets an answer.
        { onDismiss: () => answer(false) },
      );
    },
    [closeModal, openModal],
  );

  const openRecoveryPromptModal = useCallback(
    (recoveryData: RecoveryPromptMessage) => {
      openModal(<RecoveryModal files={recoveryData.files} onClose={closeModal} />);
    },
    [closeModal, openModal],
  );

  useEffect(() => {
    const handleWebSocketMessage = (event: CustomEvent<any>) => {
      const message = event.detail;

      if (isShowModalMessage(message)) openGenericModal(message.content);
      if (isStorageWarningMessage(message)) openStorageWarningModal(message.content);
      if (isRecoveryPromptMessage(message)) openRecoveryPromptModal(message.content);
    };

    window.addEventListener('websocket-message', handleWebSocketMessage as EventListener);
    return () =>
      window.removeEventListener('websocket-message', handleWebSocketMessage as EventListener);
  }, [openGenericModal, openRecoveryPromptModal, openStorageWarningModal]);

  return children;
}
