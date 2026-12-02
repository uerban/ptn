import { create } from "zustand";
import { recordSeen, type CityUpdate, type SeenUpdate } from "./cityUpdates.ts";

/**
 * City updates this device has shown, per city, so Earlier can list them for
 * 30 days after they end. Operator text only (the notice or alert as
 * received); nothing about the rider. Stored on this device only and cleared
 * with downloaded data.
 */
export const CITY_UPDATES_SEEN_KEY = "ptn-city-updates-seen";

type ByCity = Record<string, SeenUpdate[]>;

interface CityUpdatesSeen {
  byCity: ByCity;
  /** Record what is on screen now; refreshes and prunes the city's list. */
  record: (cityId: string, shown: readonly CityUpdate[], nowMs?: number) => void;
  clear: () => void;
}

function valid(entry: unknown): entry is SeenUpdate {
  if (!entry || typeof entry !== "object") return false;
  const e = entry as Partial<SeenUpdate>;
  return typeof e.key === "string" && typeof e.seenMs === "number"
    && (typeof e.notice === "object" || typeof e.alert === "object");
}

function read(): ByCity {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(CITY_UPDATES_SEEN_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: ByCity = {};
    for (const [city, entries] of Object.entries(parsed)) {
      if (Array.isArray(entries)) out[city] = entries.filter(valid);
    }
    return out;
  } catch {
    return {};
  }
}

function write(byCity: ByCity): void {
  try {
    localStorage.setItem(CITY_UPDATES_SEEN_KEY, JSON.stringify(byCity));
  } catch {
    // Storage blocked or full: Earlier lasts until the page reloads.
  }
}

const sameList = (a: readonly SeenUpdate[], b: readonly SeenUpdate[]) =>
  a.length === b.length && a.every((e, i) => e.key === b[i]!.key && e.seenMs === b[i]!.seenMs);

/** Refresh an entry at most this often, so a page left open does not write every minute. */
const REFRESH_MS = 60 * 60 * 1000;

export const useCityUpdatesSeen = create<CityUpdatesSeen>((set, get) => ({
  byCity: read(),
  record: (cityId, shown, nowMs = Date.now()) => {
    const stored = get().byCity[cityId] ?? [];
    const fresh = new Map(stored.map((e) => [e.key, e.seenMs]));
    const due = shown.filter((item) => {
      const at = fresh.get(item.key);
      return at === undefined || nowMs - at >= REFRESH_MS;
    });
    const next = recordSeen(stored, due, nowMs);
    if (sameList(next, stored)) return;
    const byCity = { ...get().byCity, [cityId]: next };
    set({ byCity });
    write(byCity);
  },
  clear: () => {
    set({ byCity: {} });
    try {
      localStorage.removeItem(CITY_UPDATES_SEEN_KEY);
    } catch {
      // Nothing stored.
    }
  },
}));
