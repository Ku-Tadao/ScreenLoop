import { createContext, useContext, ReactNode, useState, useEffect } from 'react';

export interface ImportProgress {
  id: number;
  fileName: string;
  progress: number;
  status: 'importing' | 'done' | 'error';
  totalFiles: number;
  currentFileIndex: number;
  message?: string;
}

interface ImportContextType {
  imports: Record<string, ImportProgress>;
}

const ImportContext = createContext<ImportContextType | undefined>(undefined);

export function ImportProvider({ children }: { children: ReactNode }) {
  const [imports, setImports] = useState<Record<string, ImportProgress>>({});

  useEffect(() => {
    // One import reports all its files under the same id, so a file that failed must not take the
    // progress of the next one away.
    const removeTimers = new Map<number, number>();

    const handleWebSocketMessage = (event: CustomEvent<any>) => {
      const data = event.detail;

      if (data.method === 'ImportProgress') {
        const { id, fileName, progress, status, totalFiles, currentFileIndex, message } =
          data.content;
        setImports((prev) => ({
          ...prev,
          [id]: {
            id,
            fileName,
            progress,
            status,
            totalFiles,
            currentFileIndex,
            message,
          },
        }));

        clearTimeout(removeTimers.get(id));
        if (status === 'done' || status === 'error') {
          removeTimers.set(
            id,
            window.setTimeout(() => {
              removeTimers.delete(id);
              setImports((prev) => {
                const newImports = { ...prev };
                delete newImports[id];
                return newImports;
              });
            }, 8000), // Long enough to read why a file failed
          );
        }
      }
    };

    window.addEventListener('websocket-message', handleWebSocketMessage as EventListener);

    return () => {
      window.removeEventListener('websocket-message', handleWebSocketMessage as EventListener);
      removeTimers.forEach((timer) => clearTimeout(timer));
    };
  }, []);

  return <ImportContext.Provider value={{ imports }}>{children}</ImportContext.Provider>;
}

export function useImports() {
  const context = useContext(ImportContext);
  if (!context) {
    throw new Error('useImports must be used within an ImportProvider');
  }
  return context;
}
