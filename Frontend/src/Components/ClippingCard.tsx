import { X } from 'lucide-react';
import { useClipping, type ClippingProgress } from '../Context/ClippingContext';

export default function ClippingCard({ clipping }: { clipping: ClippingProgress }) {
  const { cancelClip } = useClipping();
  const isError = clipping.progress === -1;

  return (
    <div className="sidebar-card">
      <div className="flex items-center justify-between gap-2 text-sm font-medium">
        <span className={isError ? 'text-error' : ''}>
          {isError ? 'Clip failed' : 'Creating clip'}
        </span>
        {!isError && (
          <button
            type="button"
            onClick={() => cancelClip(clipping.id)}
            className="-my-1 -mr-1 rounded p-1 text-screen-muted transition-colors hover:text-base-content"
            aria-label="Cancel clip"
            title="Cancel clip"
          >
            <X size={16} />
          </button>
        )}
      </div>
      {isError ? (
        <p className="mt-1 line-clamp-3 break-words text-xs text-screen-muted">
          {clipping.error || 'Unknown error'}
        </p>
      ) : (
        <div className="mt-2 flex items-center gap-2">
          <div className="storage-bar flex-1">
            <div style={{ width: `${clipping.progress}%` }} />
          </div>
          <span className="text-xs tabular-nums text-screen-muted">
            {Math.round(clipping.progress)}%
          </span>
        </div>
      )}
    </div>
  );
}
