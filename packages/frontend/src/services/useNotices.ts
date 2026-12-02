import { useEffect, useMemo, useState } from "react";
import type { Departure, Leg, ServiceNotice } from "@pt/shared";
import { useCityStore } from "../stores/cityStore.ts";
import { useCityDataStore } from "./cityData.ts";
import { useCityNotices } from "./serviceNoticesStore.ts";
import { activeNotices, noticesForDeparture, noticesForLeg, resolveNoticeTrips, type NoticeTrips } from "./notices.ts";

const EMPTY: ServiceNotice[] = [];
const resolved = new WeakMap<readonly ServiceNotice[], { wire: unknown; trips: NoticeTrips }>();

/** The active city's notices and their trip resolution against the loaded bundle. */
export function useActiveNotices(): { notices: readonly ServiceNotice[]; trips: NoticeTrips } {
  const city = useCityStore((s) => s.activeCity);
  const notices = useCityNotices(city.id);
  const wire = useCityDataStore((s) => s.active?.wire);
  return useMemo(() => {
    if (!notices.length) return { notices: EMPTY, trips: new Map() };
    const cached = resolved.get(notices);
    if (cached && cached.wire === wire) return { notices, trips: cached.trips };
    const trips = wire && notices.some((n) => n.trips)
      ? resolveNoticeTrips(notices, wire.routes, wire.calendar, city.tz)
      : new Map();
    resolved.set(notices, { wire, trips });
    return { notices, trips };
  }, [notices, wire, city.tz]);
}

export function useLegNotices(leg: Leg): ServiceNotice[] {
  const { notices, trips } = useActiveNotices();
  return useMemo(() => (notices.length ? noticesForLeg(notices, leg, trips) : EMPTY), [notices, trips, leg]);
}

export function useDepartureNotices(departure: Departure): ServiceNotice[] {
  const { notices, trips } = useActiveNotices();
  return useMemo(() => (notices.length ? noticesForDeparture(notices, departure, trips) : EMPTY), [notices, trips, departure]);
}

const MINUTE = 60_000;

/** Wall clock, ticking each minute; fixed when `nowMs` is given (tests). */
export function useNoticeClock(nowMs?: number): number {
  const [now, setNow] = useState(() => nowMs ?? Date.now());
  useEffect(() => {
    if (nowMs !== undefined) return;
    const id = setInterval(() => setNow(Date.now()), MINUTE);
    return () => clearInterval(id);
  }, [nowMs]);
  return nowMs ?? now;
}

/**
 * Notices naming this line that run now or start within 24 hours. City-wide
 * notices are left out: they are the city's news, not the line's label.
 */
export function useRouteNotices(routeId: string | null | undefined, nowMs?: number): ServiceNotice[] {
  const { notices } = useActiveNotices();
  const now = useNoticeClock(nowMs);
  return useMemo(() => {
    if (!routeId || !notices.length) return EMPTY;
    const own = activeNotices(notices, now).filter((n) => !n.city && n.routeIds?.includes(routeId));
    return own.length ? own : EMPTY;
  }, [notices, routeId, now]);
}

/** Notices covering any of these departures, each once, in notice order. */
export function useDeparturesNotices(departures: readonly Departure[]): ServiceNotice[] {
  const { notices, trips } = useActiveNotices();
  return useMemo(() => {
    if (!notices.length || !departures.length) return EMPTY;
    const hit = new Set<string>();
    for (const departure of departures) for (const n of noticesForDeparture(notices, departure, trips)) hit.add(n.id);
    return hit.size ? notices.filter((n) => hit.has(n.id)) : EMPTY;
  }, [notices, trips, departures]);
}
