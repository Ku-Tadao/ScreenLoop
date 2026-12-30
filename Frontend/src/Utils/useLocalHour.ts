import { useEffect, useState } from 'react';

const startOfHour = () => new Date().setMinutes(0, 0, 0);

/**
 * The start of the current hour. Cards that show "Today" or "New" take it as a prop: the app
 * stays open for days, and nothing else would make them render again after midnight.
 */
export function useLocalHour(): number {
  const [hour, setHour] = useState(startOfHour);

  useEffect(() => {
    const timer = setTimeout(
      () => setHour(startOfHour()),
      // Local time, because some zones are 30 or 45 minutes off the hour.
      new Date().setMinutes(60, 0, 0) - Date.now(),
    );
    return () => clearTimeout(timer);
  }, [hour]);

  return hour;
}
