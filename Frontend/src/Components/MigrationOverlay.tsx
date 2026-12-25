import { useEffect, useState } from 'react';
import { MigrationStatus } from '../Models/types';

const MigrationOverlay: React.FC = () => {
  const [migrationStatus, setMigrationStatus] = useState<MigrationStatus | null>(null);

  useEffect(() => {
    const handleWebSocketMessage = (event: CustomEvent<any>) => {
      const data = event.detail;

      if (data.method === 'MigrationStatus') {
        const status = data.content as MigrationStatus;
        setMigrationStatus(status);
      }
    };

    window.addEventListener('websocket-message', handleWebSocketMessage as EventListener);

    return () => {
      window.removeEventListener('websocket-message', handleWebSocketMessage as EventListener);
    };
  }, []);

  if (!migrationStatus?.isRunning) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-base-200"
      role="alert"
    >
      <div className="max-w-md px-6 text-center">
        <span className="loading loading-spinner loading-lg text-primary"></span>
        <h2 className="mt-6 text-xl font-semibold">Updating your library</h2>
        <p className="mt-2 text-sm text-screen-muted">
          ScreenLoop is converting your recordings for this version. Keep it open until this is
          done.
        </p>
      </div>
    </div>
  );
};

export default MigrationOverlay;
