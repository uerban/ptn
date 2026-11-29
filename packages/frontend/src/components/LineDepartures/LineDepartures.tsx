import { useMemo } from "react";
import { unixToServiceDate } from "@pt/shared";
import { useTranslation } from "../../i18n/index.ts";
import { usePresentationText } from "../../i18n/presentationStrings.ts";
import { useCityStore } from "../../stores/cityStore.ts";
import { useCityDataStore } from "../../services/cityData.ts";
import { lineDepartures, type LineDepartureTime } from "../../services/lineDepartures.ts";
import { useNoticeClock } from "../../services/useNotices.ts";
import type { LinePattern } from "../../stores/lineViewStore.ts";

/**
 * First, last and next scheduled departures of a line from the first stop of
 * the direction shown — enough to know whether it still runs today, without a
 * full timetable. Times are the timetable's; live delays are not applied.
 */
export function LineDepartures({ routeId, pattern, nowMs }: {
  routeId: string;
  pattern: LinePattern;
  nowMs?: number;
}) {
  const text = usePresentationText();
  const { formattingLocale } = useTranslation();
  const tz = useCityStore((s) => s.activeCity.tz);
  const wire = useCityDataStore((s) => s.active?.wire);
  const now = useNoticeClock(nowMs);
  const nowUnix = Math.floor(now / 1000);
  const stop = pattern.stops[0];

  const day = useMemo(
    () => (wire && stop
      ? lineDepartures({
        wire,
        routeId,
        stopId: stop.id,
        gtfsDirectionId: pattern.gtfsDirectionId,
        headsign: pattern.headsign,
        nowUnix,
        tz,
      })
      : null),
    [wire, stop, routeId, pattern.gtfsDirectionId, pattern.headsign, nowUnix, tz],
  );
  if (!day || !stop) return null;

  // Past today's service date, the first time of each day names the weekday.
  const time = (d: LineDepartureTime, after?: LineDepartureTime) => {
    const date = unixToServiceDate(d.unix, tz);
    const otherDay = date !== day.serviceDate && (!after || unixToServiceDate(after.unix, tz) !== date);
    const label = new Date(d.unix * 1000).toLocaleString(formattingLocale, {
      ...(otherDay ? { weekday: "short" } : {}),
      hour: "2-digit",
      minute: "2-digit",
      timeZone: tz,
    });
    return d.approx ? `~${label}` : label;
  };

  return (
    <section data-testid="line-departures" aria-labelledby="line-departures-heading" className="px-4 py-3 border-b border-divider">
      <h2 id="line-departures-heading" className="m-0 text-xs font-semibold text-fg-muted uppercase tracking-wider truncate">
        {text("lineDepartures.title", { stop: stop.name })}
      </h2>
      <p data-testid="line-departures-span" className="m-0 mt-1 text-sm text-fg">
        {day.first && day.last
          ? <>{text("lineDepartures.first", { time: time(day.first) })} · {text("lineDepartures.last", { time: time(day.last) })}</>
          : text(day.next.length ? "lineDepartures.noService" : "lineDepartures.none")}
      </p>
      {day.next.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span aria-hidden="true" className="text-xs text-fg-secondary mr-1">{text("lineDepartures.next")}</span>
          <ul aria-label={text("lineDepartures.next")} className="contents list-none">
            {day.next.map((d, i) => (
              <li
                key={`${d.tripId}-${d.unix}`}
                data-testid="line-departures-next"
                className="px-2 py-1 rounded-md border border-divider text-sm tabular-nums text-fg"
              >
                {time(d, day.next[i - 1])}
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="m-0 mt-1.5 text-xs text-fg-muted">{text("lineDepartures.scheduled")}</p>
    </section>
  );
}
