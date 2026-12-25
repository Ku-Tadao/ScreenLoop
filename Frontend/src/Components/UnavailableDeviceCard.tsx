import { TriangleAlert } from 'lucide-react';

interface UnavailableDeviceCardProps {
  names: string[];
  onOpenSettings: () => void;
}

export default function UnavailableDeviceCard({
  names,
  onOpenSettings,
}: UnavailableDeviceCardProps) {
  return (
    <button
      type="button"
      className="sidebar-card flex w-full items-start gap-2 text-left transition-colors hover:border-[var(--hairline-strong)]"
      title={names.join('\n')}
      onClick={onOpenSettings}
    >
      <TriangleAlert className="mt-px h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
      <span className="min-w-0 text-xs">
        <span className="block font-medium">
          {names.length === 1
            ? 'Audio device not connected'
            : `${names.length} audio devices not connected`}
        </span>
        <span className="mt-0.5 block truncate text-screen-muted">{names.join(', ')}</span>
      </span>
    </button>
  );
}
