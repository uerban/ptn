import { useMemo } from "react";
import type { Itinerary } from "@pt/shared";
import { useFirstRideLive } from "../../../hooks/useLiveRt.ts";
import { useNextDepartureInMin } from "../../../hooks/useNextDepartureAfter.ts";
import { useLeaveFloorMs } from "./leaveFloor.ts";
import { useTranslation } from "../../../i18n/index.ts";
import { itineraryAriaLabel } from "./itineraryAriaLabel.ts";
import { journeyDuration, toMinutes } from "./format.ts";
import { transferRisk, peakDelayMinutes, rideSeconds } from "./legHelpers.ts";
import { transferWaitingLabel } from "./transferWaiting.ts";
import { deriveItineraryDisplay, shownTripSpan } from "./itineraryDisplay.ts";

/** All result variants use the same live catch status, timings and next departure. */
export function useResultDisplay(it: Itinerary, referenceNowMs: number, bufferSeconds: number,
  runSpeedRatio: number | undefined, distinctions: readonly string[], feedTz?: string) {
  const { t, locale, formattingLocale } = useTranslation();
  const live = useFirstRideLive(it);
  const earliestLeaveMs = useLeaveFloorMs();
  const display = useMemo(
    () => deriveItineraryDisplay(it, {
      referenceNowMs, bufferSeconds, runSpeedRatio,
      firstDepartureShiftSeconds: live.shiftSeconds,
      firstRideCancelled: live.cancelled,
      firstRideRemoved: live.removed,
      earliestLeaveMs,
    }),
    [it, referenceNowMs, bufferSeconds, runSpeedRatio, live.shiftSeconds, live.cancelled, live.removed, earliestLeaveMs],
  );
  const span = shownTripSpan(it, display);
  const nextDepartureInMin = useNextDepartureInMin(it, display, referenceNowMs);
  const ariaLabel = itineraryAriaLabel(it, display, { t, locale, formattingLocale, referenceNowMs, feedTz, distinctions, nextDepartureInMin });
  const risk = useMemo(() => transferRisk(display.segments), [display.segments]);
  return {
    t, locale, formattingLocale, display, span, nextDepartureInMin, ariaLabel, risk,
    onBoard: toMinutes(rideSeconds(it)),
    duration: journeyDuration(span.durationSeconds, t("time.min", "min"), formattingLocale),
    transferWait: transferWaitingLabel(it, display, t), liveDelay: peakDelayMinutes(it),
    hideBufferChrome: display.parseFailed || display.alreadyDeparted,
  };
}
