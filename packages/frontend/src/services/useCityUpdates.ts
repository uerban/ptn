import { useEffect, useMemo } from "react";
import type { ServiceNotice } from "@pt/shared";
import { useCityStore } from "../stores/cityStore.ts";
import { cityUpdates, type CityUpdateGroups } from "./cityUpdates.ts";
import { useCityUpdatesSeen } from "./cityUpdatesSeen.ts";
import { useNoticeClock } from "./useNotices.ts";
import { useCityNotices } from "./serviceNoticesStore.ts";
import { useServiceAlerts, type ServiceAlertsSnapshot } from "./serviceAlertsClient.ts";
import { useRealtimeKindStatus } from "./realtimeAvailability.ts";

export interface CityUpdatesView {
  cityId: string;
  cityName: string;
  groups: CityUpdateGroups;
  /** The city's alerts feed state ("blocked" while alerts are off). */
  alerts: ServiceAlertsSnapshot;
  /** The city publishes service alerts. */
  alertsAvailable: boolean;
  /** City updates has anything to offer here: notices or an alerts source. */
  offered: boolean;
}

const NO_NOTICES: readonly ServiceNotice[] = [];

/**
 * The active city's updates, grouped, and the alerts state. Records what is
 * shown (Now and Upcoming) so Earlier can list it after it ends.
 * `visible = false` keeps the alerts feed from polling for this caller.
 */
export function useCityUpdates({ visible = true, nowMs }: { visible?: boolean; nowMs?: number } = {}): CityUpdatesView {
  const city = useCityStore((s) => s.activeCity);
  const notices = useCityNotices(city.id) ?? NO_NOTICES;
  const alerts = useServiceAlerts(city.id, visible);
  const alertsAvailable = useRealtimeKindStatus(city.id, "alerts") === "available";
  const seen = useCityUpdatesSeen((s) => s.byCity[city.id]);
  const now = useNoticeClock(nowMs);
  const feed = alerts.response?.alerts;
  const groups = useMemo(
    () => cityUpdates({ notices, alerts: feed, seen, nowMs: now }),
    [notices, feed, seen, now],
  );
  useEffect(() => {
    const shown = [...groups.now, ...groups.upcoming];
    if (shown.length) useCityUpdatesSeen.getState().record(city.id, shown, now);
  }, [groups, city.id, now]);
  return {
    cityId: city.id,
    cityName: city.name,
    groups,
    alerts,
    alertsAvailable,
    offered: notices.length > 0 || alertsAvailable || (seen?.length ?? 0) > 0,
  };
}
