import type { LatLon, MobilityProfile } from "@pt/shared";
import { riderWalkSpeedMps, runSpeedMps } from "@pt/shared/routing";
import { walkGraphClient, walkProfileFor } from "./walkGraphClient.ts";
import { distanceMeters } from "./stopFinder.ts";
import type { OsrmWasmClient } from "./osrmWasm.ts";

const pointKey = (point: LatLon) => `${point.lat},${point.lon}`;
const MAX_MEMO_POINTS = 1024;
/** Enough for a dense city centre in one search; cancellation is checked between batches. */
const BATCH_POINTS = 512;
let memoEnabled = false;
let activeMemo: {key: string; rows: Map<string, Map<string, number>>} | undefined;

/** Only the currently open Search pair, in memory. */
export function clearGraphEndpointReach(): void { activeMemo = undefined; }
export function openGraphEndpointReach(): () => void {
  memoEnabled = true;
  return () => { memoEnabled = false; clearGraphEndpointReach(); };
}

/** A one-to-many or many-to-one walking graph table. Only points within a
 * straight-line budget can warrant a graph query. The worker measures a whole
 * batch in one search outward from the endpoint, and keeps no route geometries. */
export function graphEndpointReach(cityId: string, profile: MobilityProfile, maxWalkSecs: number,
  walkSpeedMps: number, runToCatch: boolean, signal?: AbortSignal, assertCurrent?: () => void, pair?: readonly [LatLon, LatLon],
): Pick<OsrmWasmClient, "isReady" | "init" | "table"> {
  const pace = riderWalkSpeedMps(profile, walkSpeedMps);
  const maxDistance = maxWalkSecs * (runToCatch && profile !== "wheelchair" ? runSpeedMps(pace) : pace);
  const check = () => { signal?.throwIfAborted(); assertCurrent?.(); };
  const scopeKey = () => memoEnabled && pair && JSON.stringify([cityId, profile, walkGraphClient.getGeneration(), ...pair.map(pointKey).sort()]);
  check();
  if (pair && activeMemo?.key !== scopeKey()) clearGraphEndpointReach();
  return {
    isReady: () => walkGraphClient.isReady(cityId),
    init: async () => { await walkGraphClient.ensureCity(cityId); },
    async table(sources, destinations) {
      const release = walkGraphClient.retainForSearch();
      const generation = walkGraphClient.getGeneration();
      try {
        const reverse = destinations.length === 1;
        const endpoint = reverse ? destinations[0] : sources[0];
        const points = reverse ? sources : destinations;
        check();
        const scope = scopeKey();
        if (scope && activeMemo?.key !== scope) activeMemo = {key: scope, rows: new Map()};
        const memo = scope ? activeMemo : undefined;
        const key = pointKey(endpoint);
        const row = memo?.rows.get(key);
        const values = points.map(() => -1);
        const candidates: number[] = [];
        for (let i = 0; i < points.length; i++) {
          check();
          const point = points[i];
          const straight = distanceMeters(endpoint.lat, endpoint.lon, point.lat, point.lon);
          if (straight === 0) values[i] = 0;
          else if (straight <= maxDistance * 1.02 + 2) {
            const cached = row?.get(pointKey(point));
            if (cached === undefined) candidates.push(i);
            else values[i] = cached;
          }
        }
        for (let i = 0; i < candidates.length; i += BATCH_POINTS) {
          check();
          const batch = candidates.slice(i, i + BATCH_POINTS);
          const distances = await walkGraphClient.distanceFor(cityId, endpoint, batch.map(index => points[index]), walkProfileFor(profile));
          check();
          if (distances?.length !== batch.length || generation !== walkGraphClient.getGeneration()) return null;
          batch.forEach((index, j) => { values[index] = distances[j]; });
        }
        if (candidates.length && memo && activeMemo === memo && generation === walkGraphClient.getGeneration()) {
          const next = new Map(memo.rows.get(key));
          for (const index of candidates) {
            if (next.size >= MAX_MEMO_POINTS) break;
            next.set(pointKey(points[index]), values[index]);
          }
          if (memo.rows.size < 4 || memo.rows.has(key)) memo.rows.set(key, next);
        }
        return {distances: reverse ? values.map(value => [value]) : [values]};
      } finally { release(); }
    },
  };
}
