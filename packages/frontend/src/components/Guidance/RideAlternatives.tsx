import { useMemo } from "react";
import { minTransferSecsFor } from "@pt/shared/routing";
import { useRetainRoutes } from "../../hooks/useLiveRt.ts";
import { useTranslation } from "../../i18n/index.ts";
import { rideAlternatives } from "../../services/rideAlternatives.ts";
import { excludedRouteIdsForCity } from "../../services/routeGroups.ts";
import { useCityStore } from "../../stores/cityStore.ts";
import { useGtfsDataStore } from "../../stores/gtfsDataStore.ts";
import { guidanceCityId, useGuidanceStore } from "../../stores/guidanceStore.ts";
import { useRtStore } from "../../stores/rtStore.ts";
import { effectiveExcludedModes, useSettingsStore } from "../../stores/settingsStore.ts";
import { formatTime } from "../RouteResults/shared/format.ts";

/** How often the lines are read again while nothing else changes. */
const STEP_MS = 15_000;

/**
 * Below a ride ahead: the other lines that do the same part of the journey,
 * "or take 10 or 12 here". Tapping one puts it in the journey; the line it
 * replaced is then offered in its place.
 */
export function RideAlternatives({ legIndex, nowMs, isNext }: {
  legIndex: number;
  nowMs: number;
  /** The first ride ahead: live data is fetched for the lines offered. */
  isNext: boolean;
}) {
  const { t, formattingLocale } = useTranslation();
  const itinerary = useGuidanceStore((s) => s.itinerary);
  const currentIndex = useGuidanceStore((s) => s.currentLegIndex);
  const remainingFraction = useGuidanceStore((s) => s.walkingProgress?.remainingFraction ?? 1);
  const index = useGtfsDataStore((s) => s.raptorIndex);
  const city = useCityStore((s) => s.activeCity);
  const updates = useRtStore((s) => s.updates);
  // Rounded up, so that nothing is offered that has just left.
  const readMs = Math.ceil(nowMs / STEP_MS) * STEP_MS;

  const found = useMemo(() => {
    if (!itinerary || !index || city.id !== guidanceCityId()) return [];
    const settings = useSettingsStore.getState();
    return rideAlternatives(itinerary, currentIndex, legIndex, index,
      { nowMs: readMs, remainingFraction, delayOf: useRtStore.getState().getTripDelay },
      {
        feedTz: city.tz,
        minTransferSecs: minTransferSecsFor(settings.mobilityProfile),
        excludedModes: effectiveExcludedModes(settings, city.defaultExcludedModes),
        excludedRouteIds: excludedRouteIdsForCity(index, city, settings),
      });
    // updates: getTripDelay reads it.
  }, [itinerary, index, city, currentIndex, legIndex, readMs, remainingFraction, updates]);

  useRetainRoutes(isNext ? found.flatMap(({ ride }) => ride.routeId ?? []) : []);

  if (found.length === 0) return null;
  const clock = (ms: number) => formatTime(new Date(ms).toISOString(), formattingLocale, city.tz);
  const label = t("guidance.or_take", "Or take");
  return (
    // The step list is a live region; these change too often to be read out.
    <div role="group" aria-label={label} aria-live="off" data-testid="ride-alternatives"
      className="flex flex-wrap items-center gap-2 px-3 pb-2 text-sm text-fg-secondary">
      <span aria-hidden="true">{label}</span>
      {found.map(({ ride, departureMs, arrivalMs, itinerary: next }, i) => (
        <button key={i} type="button" onClick={() => useGuidanceStore.getState().switchJourney(next, currentIndex)}
          className="min-h-11 px-3 rounded-lg border border-divider text-fg tabular-nums hover:bg-surface-overlay">
          <b>{ride.routeShortName || t(`settings.mode_${ride.mode.toLowerCase()}`, ride.mode)}</b>{" "}
          {clock(departureMs)} → {clock(arrivalMs)}
        </button>
      ))}
    </div>
  );
}
