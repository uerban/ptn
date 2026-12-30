import type { ApiResponse, Stop } from "@pt/shared";
import { api } from "./api.ts";
import { useCityStore } from "../stores/cityStore.ts";
import { useSettingsStore } from "../stores/settingsStore.ts";
import { loadViewport } from "../utils/mapViewport.ts";
import { SCHEDULE_TILE_SIZE_LABEL } from "@pt/shared/poi";
import { warmupBrotli } from "./brotliDecode.ts";
import { isScheduleTileEnabled } from "./scheduleTileFlag.ts";

let early: { cityId: string; response: Promise<ApiResponse<Stop[]>> } | null = null;

/**
 * Ask for the city's stops before the map code has loaded. The map asks for
 * the same list once it is on screen and picks this answer up, so its stops
 * can be tapped as soon as it draws.
 */
export function preloadStops(): void {
  const cityId = useCityStore.getState().activeCity.id;
  const response = api.getAllStops();
  response.catch(() => {}); // The map's own request reports and retries.
  early = { cityId, response };
}

/** The early answer for this city, once. */
export function takePreloadedStops(cityId: string): Promise<ApiResponse<Stop[]>> | null {
  const taken = early?.cityId === cityId ? early.response : null;
  early = null;
  return taken;
}

/**
 * Fetch the departures of the area the map will open on, so the first stop
 * tapped there answers at once. It is the same schedule tile the map fetches
 * for its centre when it settles.
 */
export async function preloadDepartures(): Promise<void> {
  const { startupLocate } = useSettingsStore.getState();
  if (startupLocate || !isScheduleTileEnabled()) return; // The map opens where the rider is.
  const city = useCityStore.getState().activeCity;
  const saved = loadViewport(city.id);
  const centre = saved?.cityId === city.id ? saved : city.center;
  void warmupBrotli();
  const [readPath, cache] = await Promise.all([import("./scheduleTileReadPath.ts"), import("./scheduleTileCache.ts")]);
  await readPath.warmManifest();
  const manifest = readPath.currentManifest();
  const bundleHash = readPath.currentBundleHash();
  const coords = manifest && readPath.resolveTileCoordsForLatLon(manifest, centre.lat, centre.lon);
  if (!bundleHash || !coords || useCityStore.getState().activeCity.id !== city.id) return;
  await cache.getDecodedTile(bundleHash, SCHEDULE_TILE_SIZE_LABEL, coords, { prewarm: true });
}
