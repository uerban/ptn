import type { FirstRideConstraint } from "@pt/shared";
import { useEffect, useState } from "react";
import type { Itinerary } from "@pt/shared";
import { useFirstRideLive, useRetainRoutes } from "../../../hooks/useLiveRt.ts";
import { useSettingsStore } from "../../../stores/settingsStore.ts";
import { useRtStore } from "../../../stores/rtStore.ts";
import { useTranslation } from "../../../i18n/index.ts";
import { serverTime } from "../../../services/serverTime.ts";
import { selectVerifiedDifferentJourneys, selectVerifiedLaterJourney } from "../../../services/verifiedLaterJourney.ts";
import { formatTime } from "./format.ts";
import { deriveItineraryDisplay, shownTripSpan } from "./itineraryDisplay.ts";

interface Props {
  itineraries: Itinerary[];
  onSelect: (itinerary: Itinerary) => void;
  referenceNowMs: number;
  bufferSeconds: number;
  runSpeedRatio?: number;
  departAtMs?: number;
  arriveByMs?: number;
  preferLessWalking?: boolean;
  feedTz?: string;
  findDifferentPlans?: (at: Date, signal: AbortSignal, excludeRouteId: string, arriveByMs?: number, shownRoutes?: readonly string[]) => Promise<Itinerary[]>;
  findLaterPlans?: (at: Date, signal: AbortSignal, firstRide: FirstRideConstraint & { direct: boolean }) => Promise<Itinerary[]>;
}

export function LaterJourney({
  itineraries, onSelect, referenceNowMs, bufferSeconds, runSpeedRatio, departAtMs, arriveByMs, feedTz, findLaterPlans, findDifferentPlans, preferLessWalking,
}: Props) {
  const { t, formattingLocale } = useTranslation();
  const primary = itineraries[0];
  const [request, setRequest] = useState<{ primary: Itinerary; find: Props["findLaterPlans"]; skipSameLine: boolean }>();
  const requested = request?.primary === primary && request.find === findLaterPlans;
  const [probe, setProbe] = useState<{
    primary: Itinerary; find: NonNullable<Props["findLaterPlans"]>; differentFinder: Props["findDifferentPlans"]; requested: boolean; plans: Itinerary[]; differentPlans: Itinerary[];
  }>();
  const completed = probe?.primary === primary && probe.find === findLaterPlans && probe.differentFinder === findDifferentPlans;
  // An automatic fallback can be followed by a rider request, but a
  // completed lookup must not restart when an option expires.
  const completedForTrigger = completed && (!requested || probe.requested);
  const additional = completed ? probe.plans : [];
  const firstRide = primary.legs.find((leg) => leg.mode !== "WALK");
  const powerMode = useSettingsStore((state) => state.searchPowerMode);
  const batterySaver = import.meta.env.VITE_PTN_SEARCH_POWER_MODES === "1" && powerMode === "battery-saver";
  const showJourneyAlternatives = useSettingsStore((state) => state.showJourneyAlternatives);
  const canRequest = import.meta.env.VITE_PTN_SHOW_JOURNEY_ALTERNATIVES === "1" && showJourneyAlternatives &&
    (itineraries.every(plan => plan === primary || plan.legs.every(leg => leg.mode === "WALK")) || (arriveByMs !== undefined && !!findDifferentPlans)) && !!findLaterPlans && !!firstRide?.routeId && !!firstRide.from.stopId &&
    !!firstRide.to.stopId && !primary.cancelled && !primary.timingUnreliable;
  const live = useFirstRideLive(primary);
  const display = deriveItineraryDisplay(primary, {
    referenceNowMs, bufferSeconds, runSpeedRatio, earliestLeaveMs: departAtMs,
    firstDepartureShiftSeconds: live.shiftSeconds, firstRideCancelled: live.cancelled,
    firstRideRemoved: live.removed,
  });
  const missed = display.catchStatus === "departed" || display.catchStatus === "likely-miss";
  const needsFallback = import.meta.env.VITE_PTN_VERIFIED_LATER_JOURNEY === "1" && missed;
  // A retained fallback is free to show in either mode. Battery saver
  // avoids dispatching speculative work for a missed departure.
  const showAlternative = needsFallback || (canRequest && requested);
  const canProbe = (needsFallback && !batterySaver) || (canRequest && requested);
  const constraints = { earliestLeaveMs: departAtMs ?? -Infinity, arriveByMs };
  const eligible = (plan: Itinerary, state: ReturnType<typeof useRtStore.getState>, nowMs = referenceNowMs) => {
    if (!plan.legs.every((leg) => {
      const live = leg.tripId ? state.getTripDelay(leg.tripId) : null;
      return !live || (!live.cancelled && !live.deleted && live.delaySeconds === (leg.appliedDelaySeconds ?? 0));
    })) return false;
    // The planner anchors an access walk at the lookup time. It can still
    // be retimed until there is no longer enough time to reach the first ride.
    const { catchStatus } = deriveItineraryDisplay(plan, {
      referenceNowMs: Math.max(nowMs, constraints.earliestLeaveMs),
      bufferSeconds, runSpeedRatio,
    });
    return catchStatus === "on-time" || catchStatus === "tight" || catchStatus === "hurry";
  };
  const later = useRtStore((state) => showAlternative
    ? selectVerifiedLaterJourney(primary, [...itineraries, ...additional].filter((plan) => eligible(plan, state)), constraints)
    : null);
  const shownRoutesKey = JSON.stringify([...new Set(itineraries.flatMap(plan => {
    const routeId = plan.legs.find(leg => leg.mode !== "WALK")?.routeId;
    return routeId ? [routeId] : [];
  }))].sort());
  const shownFirstRoutes: string[] = JSON.parse(shownRoutesKey);
  useRtStore((state) => canRequest && requested && completed ? state.updates : null);
  const realtime = useRtStore.getState();
  const different = showAlternative && canRequest && requested && completed && firstRide?.routeId
    ? selectVerifiedDifferentJourneys(preferLessWalking ? undefined : firstRide.routeId, probe.differentPlans.filter((plan) => eligible(plan, realtime) &&
      (preferLessWalking ? !plan.walkingDistanceEstimated && itineraries.every(shown => !shown.walkingDistanceEstimated && plan.walkingDistanceMeters < shown.walkingDistanceMeters)
        : !shownFirstRoutes.includes(plan.legs.find(leg => leg.mode !== "WALK")?.routeId ?? ""))), constraints)
    : [];
  // Keep the first routes of the bounded probe results until its owner
  // changes. Releasing a route as soon as its ride is hidden would discard
  // the realtime update that hid it.
  useRetainRoutes(completed && requested && canRequest && !batterySaver
    ? probe.differentPlans.flatMap(plan => {
      const routeId = plan.legs.find(leg => leg.mode !== "WALK")?.routeId;
      return routeId ? [routeId] : [];
    })
    : []);
  const retainedLater = later !== null && itineraries.includes(later);
  const skipSameLine = requested ? request.skipSameLine : retainedLater;
  const primaryLeaveMs = Date.parse(primary.departureTime);
  const explicitBoardingFloor = firstRide ? Date.parse(firstRide.departureTime) + 1_000 : NaN;
  const probeFloor = canRequest && requested ? explicitBoardingFloor : primaryLeaveMs + 1_000;
  const lookupFloor = canRequest && !missed ? explicitBoardingFloor : probeFloor;
  const withinDeadline = arriveByMs === undefined ||
    Math.max(referenceNowMs, departAtMs ?? -Infinity, lookupFloor) < arriveByMs;
  const canProbeDifferent = !batterySaver && requested && canRequest && !!findDifferentPlans;
  useEffect(() => {
    if (completedForTrigger || !findLaterPlans || !canProbe || !Number.isFinite(probeFloor) || !withinDeadline ||
        (skipSameLine && !canProbeDifferent)) return;
    const controller = new AbortController();
    // A rider asking for another option can search explicitly after the
    // planned boarding. A missed departure keeps the earlier access floor.
    const departureFloor = Math.max(serverTime.now(), departAtMs ?? -Infinity, probeFloor);
    if (arriveByMs !== undefined && departureFloor >= arriveByMs) return;
    const rides = primary.legs.filter((leg) => leg.mode !== "WALK");
    const ride = rides[0];
    const routeId = ride?.routeId;
    const boardStopId = ride?.from.stopId;
    const alightStopId = ride?.to.stopId;
    if (!routeId || !boardStopId || !alightStopId) return;
    void (async () => {
      const plans = skipSameLine ? [] : await findLaterPlans(new Date(departureFloor), controller.signal, {
        routeId, boardStopId, alightStopId, direct: rides.length === 1,
      }).catch(() => []);
      if (controller.signal.aborted) return;
      // A valid Arrive By alternative can require leaving earlier than
      // the latest-departure recommendation.
      const differentAt = Math.max(serverTime.now(), departAtMs ?? -Infinity,
        arriveByMs === undefined ? primaryLeaveMs : -Infinity);
      const differentPlans = canProbeDifferent &&
        (arriveByMs === undefined || differentAt < arriveByMs)
        ? await (arriveByMs === undefined
          ? findDifferentPlans(new Date(differentAt), controller.signal, routeId)
          : findDifferentPlans(new Date(differentAt), controller.signal, routeId, arriveByMs, JSON.parse(shownRoutesKey))).catch(() => [])
        : [];
      if (!controller.signal.aborted) setProbe({ primary, find: findLaterPlans, differentFinder: findDifferentPlans, requested, plans, differentPlans });
    })();

    return () => controller.abort();
  }, [completedForTrigger, requested, findLaterPlans, canProbe, primary, skipSameLine, probeFloor, departAtMs, arriveByMs, withinDeadline, canProbeDifferent, findDifferentPlans, primaryLeaveMs, shownRoutesKey]);

  const requestButton = <button type="button" className="text-sm text-accent underline" disabled={requested}
    onClick={() => {
      // Decide the work once per request. Clock ticks can change what is
      // shown without restarting the plan already running for this tap.
      const state = useRtStore.getState();
      const retained = selectVerifiedLaterJourney(primary, itineraries.filter(plan => eligible(plan, state)), constraints);
      setRequest({ primary, find: findLaterPlans, skipSameLine: retained !== null });
    }}>
    {requested ? t("search.looking_for_departures", "Checking departures…") :
      t("search.show_journey_alternatives", "Show alternatives")}
  </button>;
  if (!later && different.length === 0) {
    if (!canRequest || (missed && !batterySaver) || !Number.isFinite(probeFloor) || !withinDeadline ||
      display.catchStatus === "cancelled" || display.catchStatus === "removed") return null;
    return (
      <div className="px-3 pb-2">
        {requested && completed ? <p role="status" className="text-sm text-fg-secondary">
          {batterySaver
            ? t("search.no_same_line_alternative", "Battery saver found no verified departure on this line.")
            : preferLessWalking
              ? t("search.no_shorter_walking_alternative", "No verified alternative with less walking found")
              : t("search.no_journey_alternative", "No verified alternative found")}
        </p> : requestButton}
      </div>
    );
  }
  const formatDeparture = (plan: Itinerary) => formatTime(shownTripSpan(plan, deriveItineraryDisplay(plan, {
    referenceNowMs, bufferSeconds, runSpeedRatio, earliestLeaveMs: departAtMs,
  })).departureTime, formattingLocale, feedTz);
  const selectEligible = (plan: Itinerary) => {
    if (eligible(plan, useRtStore.getState(), serverTime.now())) onSelect(plan);
  };
  return (
    <div className="flex flex-col items-start gap-1 px-3 pb-2">
      {retainedLater && different.length === 0 && canRequest && !batterySaver && !!findDifferentPlans &&
        withinDeadline && !completed && requestButton}
      {later && <button type="button" onClick={() => selectEligible(later)} className="text-left text-sm text-accent underline">
        {t("search.later_journey", "Also leaves at {departure} · arrives at {arrival}")
          .replace("{departure}", formatDeparture(later))
          .replace("{arrival}", formatTime(later.arrivalTime, formattingLocale, feedTz))}
      </button>}
      {different.map((different) => <button key={JSON.stringify(different.legs.map(leg => leg.routeId))} type="button" onClick={() => selectEligible(different)} className="text-left text-sm text-accent underline">
        {t("search.different_journey", "Take {lines} · leaves {departure} · arrives {arrival}")
          .replace("{lines}", different.legs.filter((leg) => leg.mode !== "WALK").map((leg) => leg.routeShortName ?? leg.mode).join(" → "))
          .replace("{departure}", formatDeparture(different))
          .replace("{arrival}", formatTime(different.arrivalTime, formattingLocale, feedTz))}
        {" · "}{t("search.alternative_transfer_count", "Transfers: {n}").replace("{n}", String(different.transfers))}
        {" · "}{t("unit.meters", "{n} m").replace("{n}",
          `${different.walkingDistanceEstimated ? "~" : ""}${Math.round(different.walkingDistanceMeters)}`)} {t("route.walk", "walk")}
      </button>)}
    </div>
  );
}
