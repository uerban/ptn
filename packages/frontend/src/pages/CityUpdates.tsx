import { useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { usePresentationText, type PresentationStringKey } from "../i18n/presentationStrings.ts";
import { useTranslation } from "../i18n/index.ts";
import { useCityStore } from "../stores/cityStore.ts";
import { useGtfsDataStore } from "../stores/gtfsDataStore.ts";
import { useCityDataStore } from "../services/cityData.ts";
import { useCityUpdates } from "../services/useCityUpdates.ts";
import { resolveNoticeTripRuns } from "../services/notices.ts";
import { answerAlertsOffer } from "../services/serviceAlertsOffer.ts";
import { restoreNoticeReminders } from "../services/noticeReminders.ts";
import type { CityUpdate, CityUpdateGroup } from "../services/cityUpdates.ts";
import { CityUpdateCard } from "../components/CityUpdates/CityUpdateCard.tsx";
import { Icon } from "../components/Icon.tsx";

const GROUPS: { group: CityUpdateGroup; title: PresentationStringKey }[] = [
  { group: "now", title: "updates.now" },
  { group: "upcoming", title: "updates.upcoming" },
  { group: "earlier", title: "updates.earlier" },
];

/**
 * City updates (`/updates`) for the active city: its curated notices and,
 * with service alerts on, the live alerts, in Now, Upcoming and Earlier.
 * Earlier lists what this device has shown, for 30 days after it ended.
 * With alerts off, one row offers to turn them on.
 */
export function CityUpdatesPage({ nowMs }: { nowMs?: number } = {}) {
  const text = usePresentationText();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const city = useCityStore((s) => s.activeCity);
  const wire = useCityDataStore((s) => s.active?.wire);
  const view = useCityUpdates({ nowMs });
  const { groups, alerts, alertsAvailable } = view;

  // Lines, stops and trips are named from the loaded timetable.
  useEffect(() => {
    useGtfsDataStore.getState().init(city.id);
  }, [city.id]);
  useEffect(() => restoreNoticeReminders(), []);

  const notices = useMemo(
    () => [...groups.now, ...groups.upcoming].flatMap((item) => (item.notice?.trips ? [item.notice] : [])),
    [groups],
  );
  const runs = useMemo(
    () => (wire && notices.length ? resolveNoticeTripRuns(notices, wire.routes, wire.calendar, city.tz) : []),
    [wire, notices, city.tz],
  );
  const runsOf = (item: CityUpdate) => (item.notice ? runs.filter((run) => run.noticeId === item.notice!.id) : []);

  const back = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1);
    else navigate("/settings");
  };

  const empty = !groups.now.length && !groups.upcoming.length && !groups.earlier.length;
  const alertsOff = alertsAvailable && alerts.status === "blocked";

  return (
    <div className="h-full overflow-y-auto bg-surface" data-testid="city-updates">
      <div className="max-w-lg mx-auto p-4 space-y-6">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={back}
            aria-label={t("common.back", "Back")}
            className="shrink-0 -ml-2 p-2 rounded-full hover:bg-surface-overlay"
          >
            <Icon name="chevron-left" className="text-fg" />
          </button>
          <h1 className="m-0 text-xl font-bold text-fg">{text("updates.titleCity", { city: city.name })}</h1>
        </div>

        {alertsOff && (
          <div data-testid="city-updates-alerts-off" className="flex flex-wrap items-center gap-2 px-4 py-3 rounded-xl border border-divider bg-surface-raised">
            <p className="m-0 flex-1 min-w-[12rem] text-sm text-fg-secondary">{text("updates.alertsOff", { city: city.name })}</p>
            <button
              type="button"
              onClick={() => answerAlertsOffer("allowed")}
              className="min-h-11 px-3 rounded-lg bg-accent text-badge-text text-sm font-semibold"
            >
              {text("updates.turnOnAlerts")}
            </button>
          </div>
        )}
        {alerts.status === "loading" && (
          <p role="status" className="m-0 text-xs text-fg-muted">{text("serviceAlerts.loading")}</p>
        )}
        {alerts.status === "failed" && (
          <p className="m-0 text-xs text-fg-muted">{text("serviceAlerts.failed")}</p>
        )}

        {empty && <p data-testid="city-updates-empty" className="m-0 text-sm text-fg-secondary">{text("updates.empty", { city: city.name })}</p>}

        {GROUPS.map(({ group, title }) => groups[group].length > 0 && (
          <section key={group} data-testid={`city-updates-${group}`} aria-labelledby={`city-updates-${group}-heading`}>
            <h2 id={`city-updates-${group}-heading`} className="text-sm font-semibold text-fg-muted uppercase tracking-wider mb-2">
              {text(title)}
            </h2>
            <ul className="list-none m-0 p-0 bg-surface-raised rounded-xl border border-divider">
              {groups[group].map((item) => (
                <CityUpdateCard key={item.key} item={item} wire={wire} runs={runsOf(item)} nowMs={nowMs ?? Date.now()} />
              ))}
            </ul>
            {group === "earlier" && <p className="m-0 mt-2 text-xs text-fg-muted">{text("updates.earlierNote")}</p>}
          </section>
        ))}
      </div>
    </div>
  );
}
