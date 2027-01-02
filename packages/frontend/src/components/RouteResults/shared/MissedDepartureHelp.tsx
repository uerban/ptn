import { useEffect, useState } from "react";
import type { Itinerary, Leg } from "@pt/shared";
import { useTranslation } from "../../../i18n/index.ts";
import { useFirstRideLive, useRetainRoutes } from "../../../hooks/useLiveRt.ts";
import { serverTime } from "../../../services/serverTime.ts";
import { useRtStore } from "../../../stores/rtStore.ts";
import { deriveItineraryDisplay, firstRideBoardable } from "./itineraryDisplay.ts";
import { formatTime } from "./format.ts";

interface Props {
  itineraries: Itinerary[];
  findJourneysFrom: (at: Date, signal: AbortSignal) => Promise<Itinerary[]>;
  onSelect: (itinerary: Itinerary) => void;
  nowMs: number;
  runSpeedRatio?: number;
  /** The leave time the rider chose, when it is not now. */
  departAtMs?: number;
  feedTz?: string;
}

/** A list asked for a time longer ago than this is being looked back at, not missed. */
const LOOKING_BACK_MS = 10 * 60_000;

/** How many cancelled or unreachable first rides one search looks past. */
const MAX_PLANS = 3;

type TripDelayOf = Parameters<typeof firstRideBoardable>[3];

const canTake = (it: Itinerary, nowMs: number, runSpeedRatio: number | undefined, delayOf: TripDelayOf) =>
  !it.cancelled && !it.timingUnreliable && firstRideBoardable(it, nowMs, runSpeedRatio, delayOf, true);

const firstRideOf = (it: Itinerary) => it.legs.find((leg) => leg.mode !== "WALK");

/** The latest moment a rider could leave for the earliest first ride here. */
function lastLeaveMs(plans: readonly Itinerary[]): number {
  return Math.min(...plans.flatMap((plan) => {
    const index = plan.legs.findIndex((leg) => leg.mode !== "WALK");
    if (index < 0) return [];
    const walkSeconds = plan.legs.slice(0, index).reduce((sum, leg) => sum + leg.durationSeconds, 0);
    return [Date.parse(plan.legs[index].departureTime) - walkSeconds * 1000];
  }));
}

/**
 * When the first journey shown can no longer be caught, the best way from now
 * on any line. It plans once, on the device, and again only after the journey
 * it offered is missed too. Says nothing when a journey already in the list,
 * the walk included, gets there as early.
 */
export function MissedDepartureHelp({
  itineraries, findJourneysFrom, onSelect, nowMs, runSpeedRatio, departAtMs, feedTz,
}: Props) {
  const { t, formattingLocale } = useTranslation();
  const first = itineraries[0];
  const live = useFirstRideLive(first);
  useRtStore((state) => state.updates);
  const { getTripDelay } = useRtStore.getState();
  const [found, setFound] = useState<{ itineraries: Itinerary[]; find: Props["findJourneysFrom"]; plans: Itinerary[] } | null>(null);
  const plans = found?.itineraries === itineraries && found.find === findJourneysFrom ? found.plans : null;

  const status = deriveItineraryDisplay(first, {
    referenceNowMs: nowMs,
    bufferSeconds: 0,
    runSpeedRatio,
    firstDepartureShiftSeconds: live.shiftSeconds,
    firstRideCancelled: live.cancelled,
    firstRideRemoved: live.removed,
  }).catchStatus;
  const missed = (first.cancelled === true || status === "likely-miss" || status === "departed" ||
    status === "cancelled" || status === "removed") &&
    (departAtMs === undefined || nowMs - departAtMs < LOOKING_BACK_MS);

  const usable = (it: Itinerary) => canTake(it, nowMs, runSpeedRatio, getTripDelay);
  // The planner's own order already follows what the rider prefers.
  const best = plans?.find(usable);
  // Everything found has been missed as well. An empty answer is final.
  const needed = missed && (plans === null || (plans.length > 0 && !best));

  useEffect(() => {
    if (!needed) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      let atMs = Math.max(serverTime.now(), departAtMs ?? 0);
      let next: Itinerary[] = [];
      try {
        // The planner does not know about cancellations, so a cancelled ride
        // can hide every other way: then look again from just after it.
        for (let i = 0; i < MAX_PLANS && Number.isFinite(atMs); i++) {
          next = await findJourneysFrom(new Date(atMs), signal);
          if (signal.aborted) return;
          const delayOf = useRtStore.getState().getTripDelay;
          if (next.some((it) => canTake(it, serverTime.now(), runSpeedRatio, delayOf))) break;
          atMs = Math.max(atMs, lastLeaveMs(next)) + 60_000;
        }
      } catch {
        next = []; // The list stays as it was when this cannot be planned.
      }
      if (!signal.aborted) setFound({ itineraries, find: findJourneysFrom, plans: next });
    })();
    return () => controller.abort();
  }, [needed, itineraries, findJourneysFrom, departAtMs, runSpeedRatio]);

  const ride = best && firstRideOf(best);
  useRetainRoutes(missed && ride?.routeId ? [ride.routeId] : []);

  if (!missed || !best || !ride) return null;
  const shiftMs = (leg: Leg) => {
    const delay = leg.tripId ? getTripDelay(leg.tripId) : null;
    return delay ? (delay.delaySeconds - (leg.appliedDelaySeconds ?? 0)) * 1000 : 0;
  };
  // As on the cards: live data moves the arrival of a single ride only, and a
  // walk starts when the rider does.
  const arrivesAt = (it: Itinerary) => {
    const rides = it.legs.filter((leg) => leg.mode !== "WALK");
    if (rides.length === 0) return Math.max(nowMs, departAtMs ?? 0) + it.durationSeconds * 1000;
    return Date.parse(it.arrivalTime) + (rides.length === 1 ? shiftMs(rides[0]) : 0);
  };
  const arrivalMs = arrivesAt(best);
  if (itineraries.some((it) => usable(it) && arrivesAt(it) <= arrivalMs)) return null;

  const clock = (ms: number) => formatTime(new Date(ms).toISOString(), formattingLocale, feedTz);
  return (
    <div className="px-3 pb-2">
      <button
        type="button"
        data-testid="missed-departure-help"
        onClick={() => onSelect(best)}
        className="w-full min-h-11 rounded-xl border border-accent px-3 py-2 text-left text-sm font-medium text-accent hover:bg-accent/10"
      >
        {t("route.best_way_now", "Best way now: {line} at {time}, arrive {arrival}")
          .replace("{line}", ride.routeShortName || t(`settings.mode_${ride.mode.toLowerCase()}`, ride.mode))
          .replace("{time}", clock(Date.parse(ride.departureTime) + shiftMs(ride)))
          .replace("{arrival}", clock(arrivalMs))}
      </button>
    </div>
  );
}
