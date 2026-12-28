/**
 * The journey being followed, kept in this tab's session storage so a page
 * reload can offer to continue it. Nothing leaves the device, and closing the
 * tab forgets it.
 */
import type { Itinerary } from "@pt/shared";

const KEY = "ptn_guidance_session";
/** How long a journey can be continued after its planned arrival, or after it
 *  was last being followed if that is later: a late ride outlasts its plan. */
export const RECOVERY_GRACE_MS = 30 * 60_000;
export const RECOVERY_REFRESH_MS = 60_000;

export interface GuidanceRecovery {
  version: 1;
  cityId: string;
  itinerary: Itinerary;
  legIndex: number;
  expiresAt: number;
  /** Trip notifications already shown, so continuing does not repeat them. */
  notified: string[];
}

let refreshTimer: ReturnType<typeof setInterval> | undefined;

function write(recovery: GuidanceRecovery): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(recovery));
  } catch { /* Guidance works without storage. */ }
}

export function clearGuidanceRecovery(): void {
  clearInterval(refreshTimer);
  try {
    sessionStorage.removeItem(KEY);
  } catch { /* Storage is optional. */ }
}

/** Keep the journey for a reload, for as long as it is being followed. */
export function saveGuidanceRecovery(cityId: string, itinerary: Itinerary, legIndex: number): void {
  const arrival = Date.parse(itinerary.arrivalTime);
  if (!Number.isFinite(arrival)) {
    clearGuidanceRecovery();
    return;
  }
  const save = () => write({
    version: 1, cityId, itinerary, legIndex,
    expiresAt: Math.max(arrival, Date.now()) + RECOVERY_GRACE_MS,
    notified: readGuidanceRecovery(cityId)?.notified ?? [],
  });
  save();
  clearInterval(refreshTimer);
  refreshTimer = setInterval(() => { if (Date.now() > arrival) save(); }, RECOVERY_REFRESH_MS);
}

export function readGuidanceRecovery(cityId: string): GuidanceRecovery | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as GuidanceRecovery | null;
    if (value?.version === 1 && value.cityId === cityId && value.expiresAt > Date.now() && Array.isArray(value.notified) &&
        Number.isInteger(value.legIndex) && value.legIndex >= 0 && value.legIndex < value.itinerary.legs.length &&
        value.itinerary.legs.every((leg) => typeof leg.mode === "string" &&
          Number.isFinite(Date.parse(leg.departureTime)) && Number.isFinite(Date.parse(leg.arrivalTime)) &&
          [leg.from, leg.to].every((place) => typeof place.name === "string" &&
            Number.isFinite(place.location.lat) && Number.isFinite(place.location.lon)))) {
      return value;
    }
  } catch { /* Damaged or unavailable storage: there is nothing to continue. */ }
  return null;
}

/** Whether this notification was shown before a reload; notes it if not. */
export function alreadyNotified(cityId: string, event: string): boolean {
  const recovery = readGuidanceRecovery(cityId);
  if (!recovery) return false;
  if (recovery.notified.includes(event)) return true;
  write({ ...recovery, notified: [...recovery.notified, event] });
  return false;
}
