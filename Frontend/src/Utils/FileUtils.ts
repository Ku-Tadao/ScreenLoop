import { sendMessageToBackend } from './MessageUtils';

export const openFileLocation = (filePath: string) => {
  if (!filePath) return;
  sendMessageToBackend('OpenFileLocation', { FilePath: filePath });
};

/** Backend TimeSpan text ("01:02:03.4560000") as "1:02:03" or "02:03". */
export function formatDuration(duration: string): string {
  const parts = duration.split('.')[0].split(':').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return '00:00';
  const [hours, ...rest] = parts;
  const clock = rest.map((part) => String(part).padStart(2, '0')).join(':');
  return hours > 0 ? `${hours}:${clock}` : clock;
}

/** "Today, 14:32", "Yesterday, 14:32", "12 Dec, 14:32", or "12 Dec 2024" for earlier years. */
export function formatCreatedAt(createdAt: string, now = new Date()): string {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return '';
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  // Rounded, because a day with a clock change is 23 or 25 hours long.
  const daysAgo = Math.round(
    (new Date(now).setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86_400_000,
  );
  if (daysAgo === 0) return `Today, ${time}`;
  if (daysAgo === 1) return `Yesterday, ${time}`;
  if (date.getFullYear() !== now.getFullYear()) {
    return date.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
  }
  return `${date.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
}
