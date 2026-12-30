import { useState } from "react";
import type { RoutingBundleData, ServiceNotice } from "@pt/shared";
import { serviceDayToUnix } from "@pt/shared";
import { useTranslation } from "../../i18n/index.ts";
import { usePresentationText, type PresentationText } from "../../i18n/presentationStrings.ts";
import { useCityStore } from "../../stores/cityStore.ts";
import { describeCoverage, type Coverage } from "../../services/coverage.ts";
import { noticeText, type NoticeTripRun } from "../../services/notices.ts";
import {
  cancelNoticeReminder,
  remindersSupported,
  setNoticeReminder,
  useNoticeReminders,
} from "../../services/noticeReminders.ts";

/** Pieces shared by the home row and City updates. */

export interface Formatters {
  time: (unixSec: number) => string;
  day: (ymd: string) => string;
}

/**
 * What the notice covers against the loaded lines. Route ids are
 * feed-internal: only lines the loaded bundle knows are named.
 */
export function noticeCoverage(notice: ServiceNotice, wire: RoutingBundleData | undefined): Coverage | null {
  if (notice.city) return { kind: "all" };
  if (!notice.routeIds || !wire) return null;
  return describeCoverage(notice.routeIds, wire.routes);
}

export function describe(notice: ServiceNotice, locale: string, text: PresentationText, fmt: Formatters): string {
  return noticeText(notice, locale)
    ?? (notice.kind === "event"
      ? text("notices.eventOn", { date: fmt.day(notice.displayUntil) })
      : notice.kind === "free"
        ? text("notices.free")
        : text("notices.seasonalUntil", { date: fmt.day(notice.displayUntil) }));
}

export function CatchIt({ notice, runs, wire, line, nowMs, fmt }: {
  notice: ServiceNotice;
  runs: NoticeTripRun[];
  wire: RoutingBundleData;
  line: string;
  nowMs: number;
  fmt: Formatters;
}) {
  const text = usePresentationText();
  const { locale } = useTranslation();
  const tz = useCityStore((s) => s.activeCity.tz);
  const reminder = useNoticeReminders((s) => s.byId[notice.id]);
  const [supported] = useState(remindersSupported);
  const stopName = (id: string) => wire.stops.find((s) => s.id === id)?.name ?? id;
  const upcoming = runs.find((run) => run.startUnix * 1000 > nowMs);
  // The wire carries one entry per stop pattern; a run's trip is on one of them.
  const tripOf = (run: NoticeTripRun) => {
    for (const route of wire.routes) {
      if (route.id !== run.routeId) continue;
      const trip = route.trips.find((t) => t.tripId === run.tripId);
      if (trip) return { route, trip };
    }
    return undefined;
  };
  const firstStop = (run: NoticeTripRun) => {
    const found = tripOf(run);
    const index = found?.trip.departureSecs.findIndex((secs) => secs >= 0) ?? -1;
    return found && index >= 0 ? stopName(found.route.stopIds[index]!) : "";
  };

  const remind = async () => {
    if (!upcoming) return;
    const time = fmt.time(upcoming.startUnix);
    await setNoticeReminder(notice.id, upcoming.startUnix * 1000, {
      title: text("notices.reminderTitle", { line }),
      body: text("notices.reminderBody", { notice: describe(notice, locale, text, fmt), stop: firstStop(upcoming), time }),
    });
  };

  return (
    <div data-testid="notice-catch-it" className="mt-2">
      <h4 className="text-sm font-semibold">{text("notices.catchIt")}</h4>
      <p className="text-xs text-fg-secondary">{text("notices.catchItIntro")}</p>
      <ul className="list-none m-0 p-0 mt-1 flex flex-col gap-1">
        {runs.map((run) => {
          const found = tripOf(run);
          if (!found) return null;
          const { route, trip } = found;
          return (
            <li key={`${run.tripId}-${run.serviceDate}`} data-testid="notice-trip">
              <details>
                <summary className="text-sm cursor-pointer">
                  {text("notices.tripAt", { stop: firstStop(run), time: fmt.time(run.startUnix) })}
                </summary>
                <ol className="list-none m-0 p-0 pl-3 text-xs text-fg-secondary">
                  {Array.from(trip.departureSecs, (secs, i) => secs < 0 ? null : (
                    <li key={route.stopIds[i]! + i}>
                      <span className="tabular-nums">{fmt.time(serviceDayToUnix(run.serviceDate, secs, tz))}</span>{" "}
                      {stopName(route.stopIds[i]!)}
                    </li>
                  ))}
                </ol>
              </details>
            </li>
          );
        })}
      </ul>
      {supported && upcoming && (
        reminder ? (
          <div className="mt-1 flex items-center gap-2 text-xs">
            <span role="status">{text("notices.reminderSet", { time: fmt.time(reminder.at / 1000) })}</span>
            <button type="button" className="underline min-h-11" onClick={() => cancelNoticeReminder(notice.id)}>
              {text("notices.cancelReminder")}
            </button>
          </div>
        ) : (
          <button
            type="button"
            data-testid="notice-remind"
            className="mt-1 min-h-11 px-3 rounded-lg border border-divider text-sm"
            onClick={() => void remind()}
          >
            {text("notices.remindMe")}
          </button>
        )
      )}
    </div>
  );
}

/** Times in the city's zone and calendar days, in the rider's locale. */
export function useNoticeFormatters(): Formatters {
  const { formattingLocale } = useTranslation();
  const tz = useCityStore((s) => s.activeCity.tz);
  return {
    time: (unix) => new Date(unix * 1000).toLocaleTimeString(formattingLocale, { hour: "2-digit", minute: "2-digit", timeZone: tz }),
    day: (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString(formattingLocale, { day: "numeric", month: "long", timeZone: "UTC" }),
  };
}
