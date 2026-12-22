import { useRef, useMemo } from "react";
import { COUNTDOWN_INTERVAL_MS } from "@pt/shared/constants";
import { serverTime } from "../services/serverTime.ts";
import { useServerNow } from "./useServerNow.ts";

/** Returns minutes until each timestamp (negative = departed). Updates every second. */
export function useCountdown(timestamps: string[]): number[] {
  const timestampsRef = useRef(timestamps);
  timestampsRef.current = timestamps;
  const now = useServerNow(COUNTDOWN_INTERVAL_MS, timestamps.length > 0);

  const timestampsKey = JSON.stringify(timestamps);
  // Compute synchronously during render so the first paint is never stale.
  // Recomputes when timestamps change (via timestampsKey) or on each interval tick.
  return useMemo(() => computeMinutes(timestampsRef.current), [timestampsKey, now]);
}

/**
 * Minutes from `now` until `time` (both epoch ms), rounded up: the countdown
 * every departure surface shows (≤ 0 reads "Due", negative = departed).
 */
export function minutesUntil(time: number, now: number): number {
  return Math.ceil((time - now) / 60_000);
}

function computeMinutes(timestamps: string[]): number[] {
  const now = serverTime.now();
  return timestamps.map((ts) => minutesUntil(new Date(ts).getTime(), now));
}
