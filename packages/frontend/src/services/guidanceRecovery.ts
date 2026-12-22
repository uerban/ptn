import type { Itinerary } from "@pt/shared";

const key = "ptn_guidance_session";
const graceMs = 30 * 60 * 1000;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

export function subscribeGuidanceRecoveryCleared(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function scheduleExpiry(expiresAt: number): void {
  clearTimeout(expiryTimer);
  expiryTimer = setTimeout(() => {
    if (Date.now() >= expiresAt) clearGuidanceRecovery();
    else scheduleExpiry(expiresAt);
  }, Math.max(0, Math.min(expiresAt - Date.now(), 2_147_483_647)));
}

export interface GuidanceRecovery {
  version: 1;
  cityId: string;
  itinerary: Itinerary;
  legIndex: number;
  expiresAt: number;
  notified?: string[];
}

export function clearGuidanceRecovery(): void {
  clearTimeout(expiryTimer);
  try { sessionStorage.removeItem(key); } catch { /* Storage is optional. */ }
  listeners.forEach(listener => listener());
}

export function saveGuidanceRecovery(cityId: string, itinerary: Itinerary, legIndex: number): void {
  const expiresAt = Date.parse(itinerary.arrivalTime) + graceMs;
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    clearGuidanceRecovery();
    return;
  }
  try {
    const notified = readGuidanceRecovery(cityId)?.notified;
    sessionStorage.setItem(key, JSON.stringify({ version: 1, cityId, itinerary, legIndex, expiresAt, notified } satisfies GuidanceRecovery));
    scheduleExpiry(expiresAt);
  } catch { clearGuidanceRecovery(); }
}

export function readGuidanceRecovery(cityId: string): GuidanceRecovery | null {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as GuidanceRecovery;
    if (value.version === 1 && value.cityId === cityId &&
        value.expiresAt === Date.parse(value.itinerary.arrivalTime) + graceMs && value.expiresAt > Date.now() &&
        Number.isInteger(value.legIndex) && value.legIndex >= 0 && value.legIndex < value.itinerary.legs.length &&
        value.itinerary.legs.every(leg => typeof leg.mode === "string" && typeof leg.from.name === "string" &&
          typeof leg.to.name === "string" && Number.isFinite(Date.parse(leg.departureTime)) &&
          Number.isFinite(Date.parse(leg.arrivalTime)) &&
          Number.isFinite(leg.from.location.lat) && Number.isFinite(leg.from.location.lon) &&
          Number.isFinite(leg.to.location.lat) && Number.isFinite(leg.to.location.lon))) {
      scheduleExpiry(value.expiresAt);
      return value;
    }
  } catch { /* Invalid or unavailable session storage. */ }
  clearGuidanceRecovery();
  return null;
}

/** Record only event identifiers, so resuming cannot replay already issued alerts. */
export function alreadyNotified(cityId: string, event: string): boolean {
  const recovery = readGuidanceRecovery(cityId);
  if (!recovery) return false;
  if (recovery.notified?.includes(event)) return true;
  try {
    sessionStorage.setItem(key, JSON.stringify({ ...recovery, notified: [...(recovery.notified ?? []), event] }));
  } catch { /* Guidance remains usable without storage. */ }
  return false;
}
