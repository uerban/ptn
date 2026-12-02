import type { Alert, AlertEffect, AlertSeverity, RoutingBundleRoute, ServiceNotice } from "@pt/shared";
import { describeCoverage, type Coverage } from "./coverage.ts";

/**
 * City updates: the city's curated notices and live service alerts as one
 * list in three groups. Now (running) comes first, then Upcoming, then
 * Earlier (ended). Everything here runs on the device.
 */

export type CityUpdateKind = "special" | "free" | "event" | "disruption" | "info";
export type CityUpdateGroup = "now" | "upcoming" | "earlier";

export type CityUpdateSource =
  | { notice: ServiceNotice; alert?: undefined }
  | { alert: Alert; notice?: undefined };

export type CityUpdate = CityUpdateSource & {
  /** `notice:<id>` or `alert:<id>`; unique across both sources. */
  key: string;
  kind: CityUpdateKind;
  group: CityUpdateGroup;
  /** The window that places it in its group; null bounds are open. */
  startMs: number | null;
  endMs: number | null;
};

export interface CityUpdateGroups {
  now: CityUpdate[];
  upcoming: CityUpdate[];
  earlier: CityUpdate[];
}

/** An item this device has shown, kept until 30 days after it ends. */
export interface SeenUpdate {
  key: string;
  /** Epoch ms when it was last on screen (in the notices file or alerts feed). */
  seenMs: number;
  notice?: ServiceNotice;
  alert?: Alert;
}

export const EARLIER_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** Per city; the oldest go first. */
export const EARLIER_MAX = 100;

const DISRUPTION_EFFECTS: ReadonlySet<AlertEffect> = new Set<AlertEffect>([
  "NO_SERVICE",
  "REDUCED_SERVICE",
  "SIGNIFICANT_DELAYS",
  "DETOUR",
  "STOP_MOVED",
  "MODIFIED_SERVICE",
  "ACCESSIBILITY_ISSUE",
]);

const SEVERITY_RANK: Record<AlertSeverity, number> = { SEVERE: 0, WARNING: 1, INFO: 2, UNKNOWN: 3 };

export function noticeKey(notice: ServiceNotice): string {
  return `notice:${notice.id}`;
}

export function alertKey(alert: Alert): string {
  return `alert:${alert.id}`;
}

export function noticeKind(notice: ServiceNotice): CityUpdateKind {
  return notice.kind === "seasonal" ? "special" : notice.kind;
}

export function alertKind(alert: Alert): CityUpdateKind {
  if (DISRUPTION_EFFECTS.has(alert.effect)) return "disruption";
  return alert.severity === "SEVERE" || alert.severity === "WARNING" ? "disruption" : "info";
}

type Window = [start: number | null, end: number | null];

function instant(value: string | undefined): number | null {
  if (value === undefined) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function noticeWindows(notice: ServiceNotice): Window[] {
  return notice.windows.map((w) => [instant(w.start), instant(w.end)]);
}

function alertWindows(alert: Alert): Window[] {
  // No active period: active until further notice.
  if (alert.activePeriods.length === 0) return [[null, null]];
  return alert.activePeriods.map((p) => [instant(p.start), instant(p.end)]);
}

/**
 * The group and window of an item at `nowMs`. Notice windows are half-open,
 * alert periods inclusive at the end (GTFS-RT). `endedBy` closes open-ended
 * windows: an alert that left the feed ended when it was last seen.
 */
function place(windows: Window[], nowMs: number, inclusiveEnd: boolean, endedBy?: number) {
  const bounded = windows.map(([s, e]): Window => [s, e ?? endedBy ?? null]);
  const running = (w: Window) =>
    (w[0] === null || w[0] <= nowMs) && (w[1] === null || (inclusiveEnd ? nowMs <= w[1] : nowMs < w[1]));
  const now = bounded.find(running);
  if (now) return { group: "now" as const, window: now };
  const next = bounded
    .filter((w) => w[0] !== null && w[0] > nowMs)
    .sort((a, b) => a[0]! - b[0]!)[0];
  if (next) return { group: "upcoming" as const, window: next };
  const last = bounded
    .filter((w) => w[1] !== null)
    .sort((a, b) => b[1]! - a[1]!)[0];
  return last ? { group: "earlier" as const, window: last } : null;
}

function fromNotice(notice: ServiceNotice, nowMs: number): CityUpdate | null {
  const placed = place(noticeWindows(notice), nowMs, false);
  if (!placed) return null;
  return {
    key: noticeKey(notice), notice, kind: noticeKind(notice), group: placed.group,
    startMs: placed.window[0], endMs: placed.window[1],
  };
}

function fromAlert(alert: Alert, nowMs: number, endedBy?: number): CityUpdate | null {
  const placed = place(alertWindows(alert), nowMs, true, endedBy);
  if (!placed) return null;
  return {
    key: alertKey(alert), alert, kind: alertKind(alert), group: placed.group,
    startMs: placed.window[0], endMs: placed.window[1],
  };
}

const newestFirst = (a: CityUpdate, b: CityUpdate) =>
  (b.startMs ?? Number.NEGATIVE_INFINITY) - (a.startMs ?? Number.NEGATIVE_INFINITY);

function nowOrder(a: CityUpdate, b: CityUpdate): number {
  const disruption = Number(b.kind === "disruption") - Number(a.kind === "disruption");
  if (disruption !== 0) return disruption;
  if (a.alert && b.alert && a.kind === "disruption") {
    const severity = SEVERITY_RANK[a.alert.severity] - SEVERITY_RANK[b.alert.severity];
    if (severity !== 0) return severity;
  }
  return newestFirst(a, b);
}

export interface CityUpdatesInput {
  /** The city's whole published notices file. */
  notices: readonly ServiceNotice[];
  /** The live alerts feed; undefined when alerts are off or not loaded. */
  alerts?: readonly Alert[];
  /** What this device has shown before (see {@link recordSeen}). */
  seen?: readonly SeenUpdate[];
  nowMs: number;
}

/**
 * Merge notices, alerts and what this device has shown into groups. Now:
 * disruptions first (most severe first), then the rest, newest first.
 * Upcoming: soonest first. Earlier: last ended first, for 30 days.
 */
export function cityUpdates({ notices, alerts, seen = [], nowMs }: CityUpdatesInput): CityUpdateGroups {
  const items = new Map<string, CityUpdate>();
  const seenKeys = new Set(seen.map((e) => e.key));
  // Earlier lists only what this device has shown: a fresh install starts
  // with none, even though the notices file still carries ended entries.
  const keep = (item: CityUpdate | null): item is CityUpdate =>
    item !== null && (item.group !== "earlier"
      || (seenKeys.has(item.key) && (item.endMs === null || item.endMs + EARLIER_KEEP_MS >= nowMs)));
  for (const notice of notices) {
    const item = fromNotice(notice, nowMs);
    if (keep(item)) items.set(item.key, item);
  }
  for (const alert of alerts ?? []) {
    const item = fromAlert(alert, nowMs);
    if (keep(item)) items.set(item.key, item);
  }
  for (const entry of seen) {
    if (items.has(entry.key) || notices.some((n) => noticeKey(n) === entry.key)) continue;
    // Gone from its source. A notice dropped from the file has ended; an
    // alert gone from the feed ended by when it was last seen. With the feed
    // unknown (alerts off, failing) a stored alert says nothing about now.
    let item: CityUpdate | null = null;
    if (entry.notice) item = fromNotice(entry.notice, nowMs);
    else if (entry.alert && alerts) item = fromAlert(entry.alert, nowMs, entry.seenMs);
    else if (entry.alert) {
      const placed = fromAlert(entry.alert, nowMs);
      item = placed?.group === "earlier" ? placed : null;
    }
    if (!item) continue;
    if (item.group !== "earlier") {
      if (entry.notice) continue;
      item = { ...item, group: "earlier", endMs: Math.min(item.endMs ?? entry.seenMs, entry.seenMs) };
    }
    if (item.endMs !== null && item.endMs + EARLIER_KEEP_MS < nowMs) continue;
    items.set(item.key, item);
  }

  const groups: CityUpdateGroups = { now: [], upcoming: [], earlier: [] };
  for (const item of items.values()) {
    groups[item.group].push(item);
  }
  groups.now.sort(nowOrder);
  groups.upcoming.sort((a, b) => a.startMs! - b.startMs!);
  groups.earlier.sort((a, b) => (b.endMs ?? 0) - (a.endMs ?? 0));
  return groups;
}

/** When a stored item stops being worth keeping. */
function lastUseful(entry: SeenUpdate): number {
  const windows = entry.notice ? noticeWindows(entry.notice) : entry.alert ? alertWindows(entry.alert) : [];
  let end = Number.NEGATIVE_INFINITY;
  for (const [, e] of windows) end = Math.max(end, e ?? entry.seenMs);
  // A stored alert is no longer in the feed once it stops being refreshed:
  // it ended by when it was last seen, whatever end it announced.
  if (entry.alert) end = Math.min(end, entry.seenMs);
  return end + EARLIER_KEEP_MS;
}

/**
 * The stored list after showing `shown` at `nowMs`: shown items are added or
 * refreshed, items 30 days past their end drop out, then the oldest beyond
 * {@link EARLIER_MAX}.
 */
export function recordSeen(
  stored: readonly SeenUpdate[],
  shown: readonly CityUpdate[],
  nowMs: number,
): SeenUpdate[] {
  const byKey = new Map(stored.map((e) => [e.key, e]));
  for (const item of shown) {
    byKey.set(item.key, item.notice
      ? { key: item.key, seenMs: nowMs, notice: item.notice }
      : { key: item.key, seenMs: nowMs, alert: item.alert });
  }
  return [...byKey.values()]
    .filter((e) => lastUseful(e) >= nowMs)
    .sort((a, b) => b.seenMs - a.seenMs)
    .slice(0, EARLIER_MAX);
}

/**
 * What an alert covers: lines (named against the loaded routes, as for
 * notices) and stops it names without a line. An agency-wide or mode-wide
 * selector covers every loaded line of that agency or mode.
 */
export function alertScope(
  alert: Alert,
  routes: readonly Pick<RoutingBundleRoute, "id" | "shortName" | "mode" | "agencyId" | "routeType">[],
): { coverage: Coverage | null; stopIds: string[] } {
  const routeIds = new Set<string>();
  const stopIds = new Set<string>();
  for (const entity of alert.informedEntities) {
    if (entity.routeId) routeIds.add(entity.routeId);
    else if (entity.tripId) continue;
    else if (entity.stopId) stopIds.add(entity.stopId);
    else if (entity.routeType !== undefined) {
      for (const r of routes) if (r.routeType === entity.routeType) routeIds.add(r.id);
    } else if (entity.agencyId) {
      const own = routes.filter((r) => r.agencyId === entity.agencyId);
      for (const r of own.length ? own : routes) routeIds.add(r.id);
    }
  }
  return { coverage: describeCoverage(routeIds, routes), stopIds: [...stopIds] };
}

/** "Ongoing" and "upcoming" counts for the Settings entry. */
export function updateCounts(groups: CityUpdateGroups): { now: number; upcoming: number } {
  return { now: groups.now.length, upcoming: groups.upcoming.length };
}
