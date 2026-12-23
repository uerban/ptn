import type { Leg, UpcomingStop, ConnectingDeparture } from "@pt/shared";
import { useTranslation } from "../../i18n/index.ts";
import { LiveTransferOffer } from "./LiveTransferOffer.tsx";
import { Icon } from "../Icon.tsx";
import { useGuidanceStore } from "../../stores/guidanceStore.ts";
import { useSettingsStore } from "../../stores/settingsStore.ts";
import { getBadgeMinWidth } from "../../utils/appearance.ts";

interface RiderDashboardProps {
  leg: Leg;
  upcomingStops: UpcomingStop[];
  /** Lists aligned with upcoming stops, including repeated platform occurrences. */
  connectingDepartures: ConnectingDeparture[][];
  onExit: () => void;
}

export function RiderDashboard({
  leg,
  upcomingStops,
  connectingDepartures,
  onExit,
}: RiderDashboardProps) {
  const { t } = useTranslation();
  const variant = useSettingsStore((s) => s.routeSearchVariant);
  const destinationStopId = leg.to.stopId;
  const continuesInSeat = useGuidanceStore(s => !!s.itinerary?.legs[s.currentLegIndex + 1]?.inSeat);

  return (
    <div
      data-testid="rider-dashboard"
      role="region"
      aria-live="polite"
      aria-label={t("guidance.rider_dashboard", "Rider dashboard")}
      className="bg-surface-raised rounded-t-2xl shadow-2 max-h-[60vh] overflow-hidden flex flex-col"
    >
      {/* Header: route badge + headsign + exit */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-divider">
        <div className="flex items-center gap-2.5 flex-1 min-w-0">
          <span
            className="font-bold text-center rounded-md px-2 py-0.5 shrink-0 text-badge-text"
            style={{
              "--route-color": leg.routeColor ? `#${leg.routeColor}` : "#6b7280",
              backgroundColor: "var(--route-color)",
              fontSize: "var(--variant-primary-text-size)",
              minWidth: getBadgeMinWidth(variant),
            } as React.CSSProperties}
          >
            {leg.routeShortName}
          </span>
          <span className="text-base font-semibold text-fg truncate">
            {leg.headsign && t("route.toward_headsign", "toward {headsign}").replace("{headsign}", leg.headsign)}
          </span>
        </div>
        <button
          onClick={onExit}
          className="p-2 rounded-full hover:bg-surface-overlay"
          aria-label={t("guidance.rider_exit", "Exit rider mode")}
        >
          <Icon name="close" className="text-fg-muted" />
        </button>
      </div>

      {import.meta.env.VITE_PTN_LIVE_TRANSFER_REPLAN === "1" && <LiveTransferOffer />}

      {/* Upcoming stops with connecting line */}
      <div className="overflow-y-auto flex-1 px-4 py-3">
        {connectingDepartures.some(connection => connection.length > 0) && (
          <p className="mb-2 text-xs text-fg-muted">
            {t("dashboard.departures_from_now", "Departure times from now")}
          </p>
        )}
        <div className="relative">
          {/* Vertical connecting line */}
          <div className="absolute left-[7px] top-3 bottom-3 w-0.5 bg-divider" />

          <div className="space-y-0">
            {upcomingStops.map((stop, index) => {
              const isEnd = stop.id === destinationStopId && index === upcomingStops.length - 1;
              const isDestination = isEnd && !continuesInSeat;
              const connections = connectingDepartures[index];

              return (
                <div
                  key={`${stop.id}-${index}`}
                  className="relative pl-6 pt-2 pb-4 border-b border-[color:var(--variant-row-separator)]"
                >
                  {/* Stop dot */}
                  <div
                    className={`absolute left-0 top-1 w-[15px] h-[15px] rounded-full border-2 z-10 ${
                      isDestination
                        ? "bg-accent border-accent"
                        : "bg-surface-raised border-fg-muted"
                    }`}
                  />

                  {/* Stop name */}
                  <div
                    data-destination={isDestination || undefined}
                    className={`text-[length:var(--variant-primary-text-size)] ${isDestination ? "font-bold text-accent" : "text-fg"}`}
                  >
                    {stop.name}
                    {isEnd && continuesInSeat && <div className="text-sm text-fg-secondary">{t("guidance.stay_on_board", "Stay on board")}</div>}
                  </div>

                  {/* Connecting departures at this stop */}
                  {connections && !stop.alightingRestricted && (
                    <div
                      data-testid={`connecting-departures-${stop.id}`}
                      className="mt-1 flex flex-wrap gap-1.5"
                    >
                      {connections.length === 0 ? (
                        <p
                          data-testid="dashboard-no-upcoming"
                          className="text-xs text-fg-muted"
                        >
                          {t("sheet.no_departures", "No upcoming departures")}
                        </p>
                      ) : (
                        connections.map((dep, j) => (
                          <div
                            key={j}
                            data-testid="connection-chip"
                            className="flex items-center gap-1 text-fg-muted bg-surface-overlay rounded px-1.5 py-0.5 text-[length:var(--variant-meta-text-size)]"
                            aria-label={
                              dep.isApproximate
                                ? t(
                                    "dashboard.connection_approx_aria",
                                    "{line} {headsign}, {n} minutes, approximate",
                                  )
                                    .replace("{line}", dep.routeShortName)
                                    .replace("{headsign}", dep.headsign)
                                    .replace("{n}", String(dep.minutesUntil))
                                : undefined
                            }
                          >
                            <span className="font-bold text-fg-secondary">
                              {dep.routeShortName}
                            </span>
                            <span className="truncate max-w-[80px]">
                              {dep.headsign}
                            </span>
                            <span className="text-fg-muted">
                              {dep.isApproximate ? "~" : ""}
                              {t("unit.minutes_compact", "{n}m").replace(
                                "{n}",
                                String(dep.minutesUntil),
                              )}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
