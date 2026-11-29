import { useEffect, useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useLineClick } from "../../hooks/useLineClick.ts";
import { useTranslation } from "../../i18n/index.ts";
import { usePresentationText } from "../../i18n/presentationStrings.ts";
import { useCityStore } from "../../stores/cityStore.ts";
import { useCityDataStore } from "../../services/cityData.ts";
import { useActiveNotices, useNoticeClock } from "../../services/useNotices.ts";
import { singleLine, type CoverageLine } from "../../services/coverage.ts";
import { activeNotices, noticeText, resolveNoticeTripRuns } from "../../services/notices.ts";
import { restoreNoticeReminders } from "../../services/noticeReminders.ts";
import { useHiddenNotices } from "../../services/hiddenNotices.ts";
import { noticeKey, noticeKind } from "../../services/cityUpdates.ts";
import { useCityUpdatesSeen } from "../../services/cityUpdatesSeen.ts";
import { Icon } from "../Icon.tsx";
import { noticeIcon } from "./NoticeBadge.tsx";
import { NoticeCoverage } from "./NoticeCoverage.tsx";
import { CatchIt, describe, noticeCoverage, useNoticeFormatters } from "./noticeParts.tsx";

/**
 * "Special lines this season": the notices running now or starting within
 * 24 hours. Starts as one row (icons, title, count) that opens to the text,
 * in-app actions and, for trip-level events, the trips to catch with an
 * optional local reminder; operator links live in City updates, linked at
 * the end. The close button hides the shown notices on this device
 * until one starts that was not hidden. Hidden when there are none.
 */
export function SpecialServicesList({ placement = "inline", nowMs }: { placement?: "inline" | "overlay"; nowMs?: number }) {
  const text = usePresentationText();
  const { locale } = useTranslation();
  const fmt = useNoticeFormatters();
  const headingId = useId();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const city = useCityStore((s) => s.activeCity);
  const hidden = useHiddenNotices((s) => s.byCity[city.id]);
  const wire = useCityDataStore((s) => s.active?.wire);
  const { notices } = useActiveNotices();
  const now = useNoticeClock(nowMs);
  const { openLine } = useLineClick();
  useEffect(() => restoreNoticeReminders(), []);
  const shown = useMemo(() => activeNotices(notices, now), [notices, now]);
  const runs = useMemo(
    () => (wire && shown.some((n) => n.trips) ? resolveNoticeTripRuns(shown, wire.routes, wire.calendar, city.tz) : []),
    [wire, shown, city.tz],
  );
  // What the row shows counts as shown for City updates' Earlier list.
  useEffect(() => {
    if (!shown.length) return;
    useCityUpdatesSeen.getState().record(city.id, shown.map((notice) => ({
      key: noticeKey(notice), notice, kind: noticeKind(notice), group: "now" as const, startMs: null, endMs: null,
    })), now);
  }, [shown, city.id, now]);
  if (!shown.length || shown.every((n) => hidden?.includes(n.id))) return null;
  const icons = [...new Set(shown.map(noticeIcon))].slice(0, 3).join(" ");


  return (
    <section
      aria-labelledby={headingId}
      data-testid="special-services"
      className={placement === "overlay"
        ? "pointer-events-auto mx-3 mt-2 sm:ml-auto sm:w-96 rounded-xl bg-surface-raised shadow-2 border border-divider px-3 py-1 text-fg"
        : "mx-3 mt-3 rounded-xl bg-surface-raised shadow-1 border border-divider px-3 py-1 text-fg"}
    >
      <div className="flex items-center gap-1">
        <h2 id={headingId} className="flex-1 min-w-0 m-0 text-sm font-semibold">
          <button
            type="button"
            data-testid="special-services-toggle"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen((v) => !v)}
            className="w-full min-h-11 flex items-center gap-2 text-left"
          >
            <span aria-hidden="true" className="shrink-0">{icons}</span>
            <span className="flex-1 min-w-0 truncate">{text("notices.listTitle")}</span>
            <span className="shrink-0 min-w-5 px-1.5 rounded-full bg-surface-overlay text-xs text-fg-secondary text-center tabular-nums">
              {shown.length}
            </span>
            <Icon name="chevron-down" className={`shrink-0 text-fg-muted transition-transform ${open ? "rotate-180" : ""}`} />
          </button>
        </h2>
        <button
          type="button"
          onClick={() => useHiddenNotices.getState().hide(city.id, shown.map((n) => n.id))}
          aria-label={text("notices.hide")}
          data-testid="special-services-hide"
          className="shrink-0 -mr-1 p-2 rounded-full hover:bg-surface-overlay"
        >
          <Icon name="close" className="text-fg-muted" />
        </button>
      </div>
      {open && <ul
        id={listId}
        className={`list-none m-0 p-0 mt-1 flex flex-col gap-3${placement === "overlay" ? " max-h-[40vh] overflow-y-auto overscroll-contain" : ""}`}
      >
        {shown.map((notice) => {
          const coverage = noticeCoverage(notice, wire);
          const only = singleLine(coverage);
          const line = only?.shortName ?? "";
          const show = (target: CoverageLine) => {
            const color = wire?.routes.find((r) => r.id === target.id)?.color;
            void openLine(target.id, target.shortName, color, "");
          };
          const own = runs.filter((run) => run.noticeId === notice.id);
          return (
            <li key={notice.id} data-testid="special-service" data-notice={notice.id}>
              <h3 className="text-sm font-semibold">
                <span aria-hidden="true">{noticeIcon(notice)} </span>
                {line ? text("notices.legNotice", { line, notice: describe(notice, locale, text, fmt) }) : describe(notice, locale, text, fmt)}
              </h3>
              {notice.free && !(notice.kind === "free" && !noticeText(notice, locale)) && (
                <p className="text-sm text-success">{text("notices.free")}</p>
              )}
              {only ? (
                <button
                  type="button"
                  data-testid="notice-show-line"
                  onClick={() => show(only)}
                  className="mt-1 min-h-11 px-3 rounded-lg border border-divider text-sm"
                >
                  {text("coverage.showLine", { line: only.shortName })}
                </button>
              ) : coverage && <NoticeCoverage coverage={coverage} onLine={show} />}
              {wire && own.length > 0 && <CatchIt notice={notice} runs={own} wire={wire} line={line} nowMs={now} fmt={fmt} />}
            </li>
          );
        })}
        <li>
          <Link to="/updates" data-testid="special-services-all" className="inline-flex items-center min-h-11 text-sm font-medium text-accent">
            {text("updates.all")}
          </Link>
        </li>
      </ul>}
    </section>
  );
}
