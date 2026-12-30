import { Check, CircleAlert } from 'lucide-react';
import type { ImportProgress } from '../Context/ImportContext';

export default function ImportCard({ importItem }: { importItem: ImportProgress }) {
  const { status, message, fileName, currentFileIndex, totalFiles } = importItem;
  const progress = Math.min(importItem.progress, 100);

  return (
    <div className="sidebar-card">
      <div className="flex items-start gap-2 text-sm font-medium">
        {status === 'done' && <Check size={16} className="mt-0.5 shrink-0 text-success" />}
        {status === 'error' && <CircleAlert size={16} className="mt-0.5 shrink-0 text-error" />}
        <span className="line-clamp-3 min-w-0 break-words">
          {status === 'done'
            ? 'Import complete'
            : status === 'error'
              ? message || 'Import failed'
              : `Importing ${currentFileIndex} of ${totalFiles}`}
        </span>
      </div>
      {/* The closing message counts the files that failed, which "Import complete" would hide. */}
      <p
        className={`mt-1 text-xs text-screen-muted ${status === 'done' ? '' : 'truncate'}`}
        title={fileName}
      >
        {status === 'done' ? message || fileName : fileName}
      </p>
      {status === 'importing' && (
        <div className="mt-2 flex items-center gap-2">
          <div className="storage-bar flex-1">
            <div style={{ width: `${progress}%` }} />
          </div>
          <span className="text-xs tabular-nums text-screen-muted">{progress.toFixed(0)}%</span>
        </div>
      )}
    </div>
  );
}
