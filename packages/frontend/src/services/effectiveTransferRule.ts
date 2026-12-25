import type { RaptorTransitLeg } from "@pt/shared";
import type { RaptorIndex } from "./raptorIndex.ts";
import { transferRouteScopedKey, transferRuleKey, transferTripScopedKey } from "./transferRuleKeys.ts";

type Rules = Pick<RaptorIndex, "transferRules" | "transferRulesTripScoped" | "transferRulesRouteScoped">;

/**
 * Seconds the feed asks for between two rides, as the engine reads it
 * (`ordinary_floor` in pt-core): a trip rule wins over a route rule, which wins
 * over a stop rule. Null means the change is not allowed. The walk between two
 * stops is not included.
 */
export function effectiveTransferFloor(
  index: Rules,
  from: Pick<RaptorTransitLeg, "toStopId" | "tripId" | "routeId">,
  to: Pick<RaptorTransitLeg, "fromStopId" | "routeId"> & { tripId?: string },
  fallback: number,
): number | null {
  const a = from.toStopId, b = to.fromStopId;
  const rule = (to.tripId ? index.transferRulesTripScoped?.get(transferTripScopedKey(a, b, from.tripId, to.tripId)) : undefined)
    ?? index.transferRulesRouteScoped?.get(transferRouteScopedKey(a, b, from.routeId, to.routeId))
    ?? index.transferRules?.get(transferRuleKey(a, b));
  if (!rule) return fallback;
  const min = typeof rule.minSecs === "number" && Number.isFinite(rule.minSecs) && rule.minSecs >= 0 ? rule.minSecs : undefined;
  switch (rule.type) {
    case 3: return null;
    case 2: return min ?? fallback;
    case 1: return min ?? 0;
    // Staying on board needs no change time; it never applies across a walk.
    case 4: return a === b ? 0 : fallback;
    default: return Math.max(min ?? 0, fallback);
  }
}
