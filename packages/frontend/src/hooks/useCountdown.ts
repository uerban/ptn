import { useMemo } from "react";
import { COUNTDOWN_INTERVAL_MS } from "@pt/shared/constants";
import { serverTime } from "../services/serverTime.ts";
import { useServerNow } from "./useServerNow.ts";

/** Returns minutes until each timestamp (negative = departed). Updates every second. */
export function useCountdown(timestamps: string[]): number[] {
  const key = JSON.stringify(timestamps);
  const times = useMemo(() => (JSON.parse(key) as string[]).map(Date.parse), [key]);
  useServerNow(COUNTDOWN_INTERVAL_MS, times.length > 0);
  const now = serverTime.now();
  return times.map(time => minutesUntil(time, now));
}

/**
 * Minutes from `now` until `time` (both epoch ms), rounded up: the countdown
 * every departure surface shows (≤ 0 reads "Due", negative = departed).
 */
export function minutesUntil(time: number, now: number): number {
  return Math.ceil((time - now) / 60_000);
}
