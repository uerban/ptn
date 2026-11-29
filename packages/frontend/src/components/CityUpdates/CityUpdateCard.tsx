import { useId, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { RoutingBundleData } from "@pt/shared";
import { useTranslation } from "../../i18n/index.ts";
import { usePresentationText, type PresentationStringKey } from "../../i18n/presentationStrings.ts";
import { useCityStore } from "../../stores/cityStore.ts";
import { alertScope, type CityUpdate, type CityUpdateKind } from "../../services/cityUpdates.ts";
import { singleLine, type Coverage, type CoverageLine } from "../../services/coverage.ts";
import type { NoticeTripRun } from "../../services/notices.ts";
import { pickTranslation } from "../../services/serviceAlertSelection.ts";
import { lineViewHref, LINE_VIEW_STATE } from "../../hooks/useLineViewHistory.ts";
import type { HomeStopState } from "../../pages/HomeDispatcher.tsx";
import { langAttribute, safeAlertUrl, SeverityLabel } from "../ServiceAlerts/ServiceAlertItem.tsx";
import { noticeIcon } from "../ServiceNotices/NoticeBadge.tsx";
import { MAX_CHIPS, NoticeCoverage } from "../ServiceNotices/NoticeCoverage.tsx";
import { CatchIt, describe, noticeCoverage, useNoticeFormatters } from "../ServiceNotices/noticeParts.tsx";

const KIND_KEY: Record<CityUpdateKind, PresentationStringKey> = {
  special: "updates.kind.special",
  free: "updates.kind.free",
  event: "updates.kind.event",
  disruption: "updates.kind.disruption",
  info: "updates.kind.info",
};

const ACTION = "min-h-11 px-3 inline-flex items-center rounded-lg border border-divider text-sm";

/** Stops an alert names without a line: each opens the map on the stop. */
function StopButtons({ stopIds, wire }: { stopIds: string[]; wire: RoutingBundleData }) {
  const text = usePresentationText();
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(false);
  const stops = stopIds
    .map((id) => wire.stops.find((s) => s.id === id))
    .filter((s): s is NonNullable<typeof s> => s !== undefined);
  if (!stops.length) return null;
  const shown = expanded ? stops : stops.slice(0, MAX_CHIPS);
  return (
    <ul aria-label={text("updates.stops")} className="list-none m-0 p-0 mt-1 flex flex-wrap gap-1.5">
      {shown.map((stop) => (
        <li key={stop.id}>
          <button
            type="button"
            data-testid="city-update-stop"
            className={ACTION}
            aria-label={text("updates.showStop", { stop: stop.name })}
            onClick={() => {
              const state: HomeStopState = { stop: { id: stop.id, name: stop.name, location: { lat: stop.lat, lon: stop.lon } } };
              navigate("/", { state });
            }}
          >
            {stop.name}
          </button>
        </li>
      ))}
      {stops.length > shown.length && (
        <li>
          <button type="button" className="min-h-11 px-2 text-sm underline" onClick={() => setExpanded(true)}>
            {text("coverage.more", { count: String(stops.length - shown.length) })}
          </button>
        </li>
      )}
    </ul>
  );
}

/**
 * One City updates item: icon and title, what kind it is and when, the
 * in-app actions (the line on the map or its route page, line buttons, stops,
 * the trips to catch), then the operator's page, which leaves the app.
 */
export function CityUpdateCard({ item, wire, runs = [], nowMs }: {
  item: CityUpdate;
  wire: RoutingBundleData | undefined;
  /** Trip runs of the notice, for "Catch this vehicle". */
  runs?: NoticeTripRun[];
  nowMs: number;
}) {
  const text = usePresentationText();
  const { locale, formattingLocale } = useTranslation();
  const tz = useCityStore((s) => s.activeCity.tz);
  const navigate = useNavigate();
  const fmt = useNoticeFormatters();
  const descriptionId = useId();
  const [expanded, setExpanded] = useState(false);

  const instant = (ms: number) => new Date(ms).toLocaleString(formattingLocale, {
    day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: tz,
  });
  const { notice, alert } = item;
  // A notice ends on its last listed day; that reads better than midnight.
  const endText = (ms: number) => (notice ? fmt.day(notice.displayUntil) : instant(ms));
  const when = item.group === "upcoming"
    ? text("updates.from", { when: item.startMs === null ? "" : instant(item.startMs) })
    : item.group === "earlier"
      ? text("updates.ended", { when: item.endMs === null ? "" : endText(item.endMs) })
      : item.endMs === null
        ? text("updates.ongoing")
        : text("updates.until", { when: endText(item.endMs) });

  let coverage: Coverage | null = null;
  let stopIds: string[] = [];
  if (notice) coverage = noticeCoverage(notice, wire);
  else if (alert && wire) ({ coverage, stopIds } = alertScope(alert, wire.routes));
  const only = singleLine(coverage);

  const showLine = (line: CoverageLine) => navigate(lineViewHref(line.id), { state: LINE_VIEW_STATE });

  const header = alert ? pickTranslation(alert.header, locale) : undefined;
  const description = alert ? pickTranslation(alert.description, locale) : undefined;
  const long = (description?.text.length ?? 0) > 160;
  const title = notice
    ? (only ? text("notices.legNotice", { line: only.shortName, notice: describe(notice, locale, text, fmt) }) : describe(notice, locale, text, fmt))
    : header?.text ?? description?.text ?? text(KIND_KEY[item.kind]);
  const href = safeAlertUrl(notice ? notice.source : alert ? pickTranslation(alert.url, locale)?.text : undefined);
  // A free-ride notice says so in its kind already.
  const freeShown = notice?.free && notice.kind !== "free";

  return (
    <li
      data-testid="city-update"
      data-key={item.key}
      data-kind={item.kind}
      data-group={item.group}
      className="px-4 py-3 border-b border-divider last:border-b-0"
    >
      <h3 className="m-0 text-sm font-semibold text-fg flex gap-2">
        {notice && <span aria-hidden="true">{noticeIcon(notice)}</span>}
        <span lang={header ? langAttribute(header, locale) : undefined} className="min-w-0 break-words">{title}</span>
      </h3>
      <p className="m-0 mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-fg-secondary">
        {alert ? <SeverityLabel severity={alert.severity} /> : <span>{text(KIND_KEY[item.kind])}</span>}
        <span data-testid="city-update-when">{when}</span>
        {freeShown && <span className="text-success">{text("notices.free")}</span>}
      </p>
      {description && header && (
        <>
          <p
            id={descriptionId}
            lang={langAttribute(description, locale)}
            className={`m-0 mt-1 text-xs text-fg-secondary whitespace-pre-line break-words ${long && !expanded ? "line-clamp-3" : ""}`}
          >
            {description.text}
          </p>
          {long && (
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={descriptionId}
              onClick={() => setExpanded((v) => !v)}
              className="min-h-9 text-xs font-medium text-accent"
            >
              {expanded ? text("serviceAlerts.showLess") : text("serviceAlerts.showMore")}
            </button>
          )}
        </>
      )}
      {only ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          <button type="button" data-testid="city-update-show-line" className={ACTION} onClick={() => showLine(only)}>
            {text("updates.showOnMap")}
          </button>
          <Link to={`/line/${encodeURIComponent(only.id)}`} data-testid="city-update-route" className={ACTION}>
            {text("updates.route", { line: only.shortName })}
          </Link>
        </div>
      ) : coverage && <NoticeCoverage coverage={coverage} onLine={showLine} />}
      {wire && stopIds.length > 0 && <StopButtons stopIds={stopIds} wire={wire} />}
      {notice && wire && runs.length > 0 && item.group !== "earlier" && (
        <CatchIt notice={notice} runs={runs} wire={wire} line={only?.shortName ?? ""} nowMs={nowMs} fmt={fmt} />
      )}
      {href && (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="city-update-source"
          className="mt-2 min-h-9 inline-flex items-center text-xs font-medium text-accent underline underline-offset-2"
        >
          {text("updates.operatorPage")}
          <span className="sr-only"> {text("serviceAlerts.leavesApp")}</span>
          <span aria-hidden className="ml-1">↗</span>
        </a>
      )}
    </li>
  );
}
