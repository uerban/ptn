import type { MobilityProfile } from "@pt/shared";
import { riderWalkSpeedMps, runSpeedMps } from "@pt/shared/routing";
import { WalkGraphUnavailableError } from "./walkGraphAvailability.ts";
import { walkGraphClient, walkProfileFor } from "./walkGraphClient.ts";
import { distanceMeters } from "./stopFinder.ts";
import type { OsrmWasmClient } from "./osrmWasm.ts";

/** A one-to-many or many-to-one directed walking graph table. Only points
 * within a straight-line budget can warrant a graph query. Sequential requests
 * stop scheduling immediately on cancellation and retain no route geometries. */
export function graphEndpointReach(cityId: string, profile: MobilityProfile, maxWalkSecs: number,
  walkSpeedMps: number, runToCatch: boolean, signal?: AbortSignal, assertCurrent?: () => void,
): Pick<OsrmWasmClient, "isReady" | "init" | "table"> {
  const pace = riderWalkSpeedMps(profile, walkSpeedMps);
  const maxDistance = maxWalkSecs * (runToCatch && profile !== "wheelchair" ? runSpeedMps(pace) : pace);
  const check = () => { signal?.throwIfAborted(); assertCurrent?.(); };
  return {
    isReady: () => walkGraphClient.isReady(cityId),
    init: async () => { await walkGraphClient.ensureCity(cityId); },
    async table(sources, destinations) {
      const release = walkGraphClient.retainForSearch();
      const generation = walkGraphClient.getGeneration();
      try {
        const distances: number[][] = [];
        for (const from of sources) {
          const row: number[] = [];
          distances.push(row);
          for (const to of destinations) {
            check();
            // A small projection tolerance avoids excluding a boundary point
            // before the graph computes the actual budgeted path.
            const straight = distanceMeters(from.lat, from.lon, to.lat, to.lon);
            if (straight > maxDistance * 1.02 + 2) { row.push(-1); continue; }
            if (straight === 0) { row.push(0); continue; }
            const route = await walkGraphClient.routeFor(cityId, from, to, walkProfileFor(profile));
            check();
            if (generation !== walkGraphClient.getGeneration()) return null;
            row.push(route?.distanceMeters ?? -1);
          }
        }
        return {distances};
      } catch (error) {
        check();
        if (error instanceof WalkGraphUnavailableError) return null;
        throw error;
      } finally { release(); }
    },
  };
}
