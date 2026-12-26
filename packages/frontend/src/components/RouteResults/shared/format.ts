import { secondsDuration } from "../../../utils/formatDuration.ts";

/** Formatted time-of-day (HH:MM) for an ISO timestamp, in `tz` when supplied
 *  (the feed/agency tz); otherwise the device tz (local-user path). */
export function formatTime(iso: string, locale: string, tz?: string): string {
  return new Date(iso).toLocaleTimeString(locale, {
    hour: "2-digit",
    minute: "2-digit",
    ...(tz ? { timeZone: tz } : {}),
  });
}

/** Minutes (rounded) from a seconds value. */
export function toMinutes(seconds: number): number {
  return Math.max(0, Math.round(seconds / 60));
}

/** Keep positive journey durations from being displayed as zero minutes. */
export function journeyDuration(seconds: number, minute: string, locale: string) {
  const minutes = toMinutes(seconds);
  if (minutes !== 0 || seconds <= 0) return { value: minutes, unit: minute };

  return secondsDuration(seconds, locale);
}
