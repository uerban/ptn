import { create } from "zustand";

/**
 * Notices a rider hid from the home screen, per city. Stored on this device
 * only. The row comes back when a notice starts that was not hidden.
 */
export const HIDDEN_NOTICES_KEY = "ptn-hidden-notices";

type ByCity = Record<string, string[]>;

interface HiddenNotices {
  byCity: ByCity;
  hide: (cityId: string, ids: readonly string[]) => void;
  load: () => void;
}

function read(): ByCity {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(HIDDEN_NOTICES_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: ByCity = {};
    for (const [city, ids] of Object.entries(parsed)) {
      if (Array.isArray(ids)) out[city] = ids.filter((id): id is string => typeof id === "string");
    }
    return out;
  } catch {
    return {};
  }
}

export const useHiddenNotices = create<HiddenNotices>((set, get) => ({
  byCity: read(),
  hide: (cityId, ids) => {
    // Only the ids shown now: ended notices drop out instead of piling up.
    const byCity = { ...get().byCity, [cityId]: [...ids] };
    set({ byCity });
    try {
      localStorage.setItem(HIDDEN_NOTICES_KEY, JSON.stringify(byCity));
    } catch {
      // Storage blocked: hidden until the page reloads.
    }
  },
  load: () => set({ byCity: read() }),
}));
