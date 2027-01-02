import { useEffect, useState } from "react";
import type { Itinerary } from "@pt/shared";
import { COUNTDOWN_INTERVAL_MS } from "@pt/shared/constants";
import { useServerNow } from "../../hooks/useServerNow.ts";
import { useTranslation } from "../../i18n/index.ts";
import { journeyProblem, rideShiftMs, isOnBoard, type JourneyState } from "../../services/journeyProblem.ts";
import { liveLocation } from "../../services/liveLocation.ts";
import type { Replan } from "../../services/replanJourney.ts";
import { serverTime } from "../../services/serverTime.ts";
import { useCityStore } from "../../stores/cityStore.ts";
import { guidanceCityId, useGuidanceStore } from "../../stores/guidanceStore.ts";
import { useRtStore } from "../../stores/rtStore.ts";
import { selectRunSpeedRatio, useSettingsStore } from "../../stores/settingsStore.ts";
import { formatTime } from "../RouteResults/shared/format.ts";

type Finder = typeof import("../../services/replanJourney.ts");

/**
 * When a ride ahead can no longer be taken, the best way to finish the
 * journey from where the rider is, with a button to follow it. Nothing
 * changes until they tap. It plans once for each ride that fails, and again
 * when the rider boards or the way it offered fails too.
 */
export function ReplanBanner() {
  const { t, formattingLocale } = useTranslation();
  const phase = useGuidanceStore((s) => s.phase);
  const itinerary = useGuidanceStore((s) => s.itinerary);
  const legIndex = useGuidanceStore((s) => s.currentLegIndex);
  const walking = useGuidanceStore((s) => s.walkingProgress);
  const runSpeedRatio = useSettingsStore(selectRunSpeedRatio);
  const cityId = useCityStore((s) => s.activeCity.id);
  const feedTz = useCityStore((s) => s.activeCity.tz);
  useRtStore((s) => s.updates);
  const active = phase !== "idle" && itinerary !== null && cityId === guidanceCityId();
  const nowMs = useServerNow(COUNTDOWN_INTERVAL_MS, active);
  const [found, setFound] = useState<{ key: string; itinerary: Itinerary; plans: Replan[]; holds: Finder["replanHolds"] | null } | null>(null);

  const state: JourneyState = { nowMs, runSpeedRatio, delayOf: useRtStore.getState().getTripDelay, remainingFraction: walking?.remainingFraction ?? 1 };
  const problem = active ? journeyProblem(itinerary, legIndex, state) : null;
  // A way found at the stop is no way once the rider has boarded.
  const boarded = problem !== null && isOnBoard(itinerary?.legs[legIndex], nowMs, state.delayOf);
  const key = problem ? `${legIndex}:${boarded}:${problem.kind}:${problem.ride.tripId}` : "";
  const answer = found?.key === key && found.itinerary === itinerary ? found : null;
  const best = answer?.holds ? answer.plans.find((plan) => answer.holds!(plan, state)) : undefined;
  const needed = problem !== null && (answer === null || (answer.plans.length > 0 && !best));

  useEffect(() => {
    if (!needed || !itinerary) return;
    const controller = new AbortController();
    const { signal } = controller;
    const live = liveLocation.getSnapshot();
    const now = (): JourneyState => ({
      nowMs: serverTime.now(), runSpeedRatio, delayOf: useRtStore.getState().getTripDelay,
      remainingFraction: useGuidanceStore.getState().walkingProgress?.remainingFraction ?? 1,
    });
    import("../../services/replanJourney.ts").then(async ({ replanJourney, replanHolds }) => {
      const plans = await replanJourney(itinerary, legIndex, live.paused ? null : live.position, now,
        { origin: t("search.my_location", "My location"), destination: "" }, signal);
      if (!signal.aborted) setFound({ key, itinerary, plans, holds: replanHolds });
    }).catch(() => {
      // Guidance goes on as it was when the rest cannot be planned.
      if (!signal.aborted) setFound({ key, itinerary, plans: [], holds: null });
    });
    return () => controller.abort();
  }, [needed, key, itinerary, legIndex, runSpeedRatio, t]);

  if (!problem || !best) return null;
  const clock = (ms: number) => formatTime(new Date(ms).toISOString(), formattingLocale, feedTz);
  const line = (leg: { routeShortName?: string; mode: string }) => leg.routeShortName || t(`settings.mode_${leg.mode.toLowerCase()}`, leg.mode);
  const { legs } = best.itinerary;
  const onBoard = isOnBoard(legs[best.legIndex], nowMs, state.delayOf);
  const ahead = legs.slice(best.legIndex + (onBoard ? 1 : 0));
  const ride = ahead.find((leg) => leg.mode !== "WALK");
  const last = legs.filter((leg) => leg.mode !== "WALK").at(-1);
  const arrival = clock(Date.parse(best.itinerary.arrivalTime) + (ride && last === ride ? rideShiftMs(ride, state.delayOf) : 0));

  return (
    <div role="alert" data-testid="guidance-replan"
      className="mx-3 mb-2 px-4 py-3 rounded-xl shadow-2 flex items-center gap-3 bg-surface-raised text-fg border border-divider">
      <div className="flex-1 min-w-0">
        <div className="text-sm font-semibold">
          {(problem.kind === "missed"
            ? t("guidance.replan_missed", "You'll likely miss {line}")
            : t("guidance.replan_not_running", "{line} is not running")).replace("{line}", line(problem.ride))}
        </div>
        {onBoard && <div className="text-sm">{t("guidance.replan_get_off", "Get off at {stop}").replace("{stop}", legs[best.legIndex].to.name)}</div>}
        <div className="text-sm">
          {ride
            ? t("route.best_way_now", "Best way now: {line} at {time}, arrive {arrival}").replace("{line}", line(ride))
                .replace("{time}", clock(Date.parse(ride.departureTime) + rideShiftMs(ride, state.delayOf))).replace("{arrival}", arrival)
            : t("guidance.replan_on_foot", "Best way now: on foot, arrive {arrival}").replace("{arrival}", arrival)}
        </div>
      </div>
      <button type="button" onClick={() => useGuidanceStore.getState().switchJourney(best.itinerary, best.legIndex)}
        className="shrink-0 min-h-11 px-4 rounded-lg bg-accent text-badge-text text-sm font-semibold">
        {t("guidance.replan_switch", "Switch")}
      </button>
    </div>
  );
}
