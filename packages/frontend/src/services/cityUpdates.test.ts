import { describe, expect, it } from "vitest";
import type { Alert, ServiceNotice } from "@pt/shared";
import {
  alertKind,
  alertScope,
  cityUpdates,
  EARLIER_KEEP_MS,
  EARLIER_MAX,
  recordSeen,
  type SeenUpdate,
} from "./cityUpdates.ts";

const DAY = 24 * 60 * 60 * 1000;
const at = (iso: string) => Date.parse(iso);
const NOW = at("2026-12-10T10:00:00Z");

const notice = (id: string, start: string, end: string, extra: Partial<ServiceNotice> = {}): ServiceNotice => ({
  id, routeIds: ["201"], kind: "seasonal", free: false,
  windows: [{ start, end }], displayUntil: end.slice(0, 10), source: "https://example.org", ...extra,
});

const alert = (id: string, extra: Partial<Alert> = {}): Alert => ({
  id, cause: "UNKNOWN_CAUSE", effect: "DETOUR", severity: "WARNING",
  header: [{ text: id }], description: [], url: [], activePeriods: [],
  informedEntities: [{ routeId: "201" }], ...extra,
});

const keys = (items: { key: string }[]) => items.map((i) => i.key);

describe("cityUpdates", () => {
  const xmas = notice("xmas", "2026-11-28T00:00:00Z", "2027-01-01T00:00:00Z");
  const choir = notice("choir", "2026-12-12T16:00:00Z", "2026-12-12T18:00:00Z", { kind: "event" });
  const fair = notice("fair", "2026-12-01T00:00:00Z", "2026-12-03T00:00:00Z");

  it("puts running items in Now, future ones in Upcoming", () => {
    const groups = cityUpdates({ notices: [xmas, choir], nowMs: NOW });
    expect(keys(groups.now)).toEqual(["notice:xmas"]);
    expect(keys(groups.upcoming)).toEqual(["notice:choir"]);
    expect(groups.upcoming[0]).toMatchObject({ kind: "event", startMs: at("2026-12-12T16:00:00Z") });
  });

  it("lists disruptions first in Now, most severe first, then the rest newest first", () => {
    const older = notice("older", "2026-11-01T00:00:00Z", "2027-01-01T00:00:00Z");
    const groups = cityUpdates({
      notices: [older, xmas],
      alerts: [
        alert("detour"),
        alert("closed", { severity: "SEVERE", effect: "NO_SERVICE" }),
        alert("news", { severity: "INFO", effect: "OTHER_EFFECT" }),
      ],
      nowMs: NOW,
    });
    expect(keys(groups.now)).toEqual(["alert:closed", "alert:detour", "notice:xmas", "notice:older", "alert:news"]);
    expect(groups.now.at(-1)!.kind).toBe("info");
  });

  it("orders Upcoming soonest first", () => {
    const later = notice("later", "2026-12-20T00:00:00Z", "2026-12-21T00:00:00Z");
    expect(keys(cityUpdates({ notices: [later, choir], nowMs: NOW }).upcoming)).toEqual(["notice:choir", "notice:later"]);
  });

  it("lists in Earlier only what this device has shown", () => {
    expect(cityUpdates({ notices: [fair], nowMs: NOW }).earlier).toEqual([]);
    const seen: SeenUpdate[] = [{ key: "notice:fair", seenMs: at("2026-12-02T10:00:00Z"), notice: fair }];
    const groups = cityUpdates({ notices: [fair], seen, nowMs: NOW });
    expect(keys(groups.earlier)).toEqual(["notice:fair"]);
    expect(groups.earlier[0]!.endMs).toBe(at("2026-12-03T00:00:00Z"));
  });

  it("keeps a notice the file no longer carries, from what was stored", () => {
    const seen: SeenUpdate[] = [{ key: "notice:fair", seenMs: at("2026-12-02T10:00:00Z"), notice: fair }];
    expect(keys(cityUpdates({ notices: [], seen, nowMs: NOW }).earlier)).toEqual(["notice:fair"]);
  });

  it("drops Earlier items 30 days after they end, last ended first", () => {
    const early = notice("early", "2026-11-09T00:00:00Z", "2026-11-10T00:00:00Z");
    const seen: SeenUpdate[] = [
      { key: "notice:early", seenMs: at("2026-11-09T10:00:00Z"), notice: early },
      { key: "notice:fair", seenMs: at("2026-12-02T10:00:00Z"), notice: fair },
    ];
    expect(keys(cityUpdates({ notices: [], seen, nowMs: at("2026-12-04T00:00:00Z") }).earlier))
      .toEqual(["notice:fair", "notice:early"]);
    expect(keys(cityUpdates({ notices: [], seen, nowMs: at("2026-11-10T00:00:00Z") + EARLIER_KEEP_MS + 1 }).earlier))
      .toEqual(["notice:fair"]);
  });

  it("an alert gone from the feed ended by when it was last seen", () => {
    const gone = alert("gone");
    const seen: SeenUpdate[] = [{ key: "alert:gone", seenMs: NOW - DAY, alert: gone }];
    const groups = cityUpdates({ notices: [], alerts: [], seen, nowMs: NOW });
    expect(keys(groups.earlier)).toEqual(["alert:gone"]);
    expect(groups.earlier[0]!.endMs).toBe(NOW - DAY);
  });

  it("without the feed (alerts off), a stored open-ended alert is not shown at all", () => {
    const seen: SeenUpdate[] = [{ key: "alert:gone", seenMs: NOW - DAY, alert: alert("gone") }];
    const groups = cityUpdates({ notices: [], seen, nowMs: NOW });
    expect(groups.now).toEqual([]);
    expect(groups.earlier).toEqual([]);
  });

  it("an alert still in the feed but past its period is Earlier once seen", () => {
    const ended = alert("ended", { activePeriods: [{ start: "2026-12-01T00:00:00Z", end: "2026-12-02T00:00:00Z" }] });
    expect(cityUpdates({ notices: [], alerts: [ended], nowMs: NOW }).earlier).toEqual([]);
    const seen: SeenUpdate[] = [{ key: "alert:ended", seenMs: at("2026-12-01T12:00:00Z"), alert: ended }];
    expect(keys(cityUpdates({ notices: [], alerts: [ended], seen, nowMs: NOW }).earlier)).toEqual(["alert:ended"]);
  });

  it("an alert period end is inclusive, a notice window end is not", () => {
    const end = "2026-12-10T10:00:00Z";
    const a = alert("a", { activePeriods: [{ start: "2026-12-01T00:00:00Z", end }] });
    const n = notice("n", "2026-12-01T00:00:00Z", end);
    const groups = cityUpdates({ notices: [n], alerts: [a], seen: [{ key: "notice:n", seenMs: NOW, notice: n }], nowMs: NOW });
    expect(keys(groups.now)).toEqual(["alert:a"]);
    expect(keys(groups.earlier)).toEqual(["notice:n"]);
  });
});

describe("recordSeen", () => {
  const live = cityUpdates({ notices: [notice("xmas", "2026-11-28T00:00:00Z", "2027-01-01T00:00:00Z")], alerts: [alert("detour")], nowMs: NOW });

  it("stores what is shown with the time it was seen", () => {
    const stored = recordSeen([], live.now, NOW);
    expect(stored.map((e) => [e.key, e.seenMs])).toEqual([["alert:detour", NOW], ["notice:xmas", NOW]]);
    expect(stored[0]!.alert?.id).toBe("detour");
    expect(stored[1]!.notice?.id).toBe("xmas");
  });

  it("drops entries 30 days past their end", () => {
    const old = notice("old", "2026-10-01T00:00:00Z", "2026-10-02T00:00:00Z");
    const gone = alert("gone");
    const stored: SeenUpdate[] = [
      { key: "notice:old", seenMs: at("2026-10-01T10:00:00Z"), notice: old },
      { key: "alert:gone", seenMs: NOW - EARLIER_KEEP_MS - 1, alert: gone },
      { key: "alert:recent", seenMs: NOW - DAY, alert: alert("recent") },
    ];
    expect(recordSeen(stored, [], NOW).map((e) => e.key)).toEqual(["alert:recent"]);
  });

  it(`keeps at most ${EARLIER_MAX} entries, the newest`, () => {
    const many: SeenUpdate[] = Array.from({ length: EARLIER_MAX + 5 }, (_, i) => ({
      key: `alert:${i}`, seenMs: NOW - i * 1000, alert: alert(String(i)),
    }));
    const kept = recordSeen(many, [], NOW);
    expect(kept).toHaveLength(EARLIER_MAX);
    expect(kept[0]!.key).toBe("alert:0");
  });
});

describe("alerts", () => {
  const routes = [
    { id: "1", shortName: "1", mode: "BUS" as const, agencyId: "VVT", routeType: 3 },
    { id: "2", shortName: "2", mode: "BUS" as const, agencyId: "VVT", routeType: 3 },
    { id: "T1", shortName: "T1", mode: "TROLLEYBUS" as const, agencyId: "VVT", routeType: 11 },
    { id: "T2", shortName: "T2", mode: "TROLLEYBUS" as const, agencyId: "VVT", routeType: 11 },
    { id: "R", shortName: "R", mode: "RAIL" as const, agencyId: "LTG", routeType: 2 },
  ];

  it("names an alert's lines like a notice's", () => {
    expect(alertScope(alert("a", { informedEntities: [{ routeId: "1" }, { routeId: "1", stopId: "s" }] }), routes))
      .toEqual({ coverage: { kind: "modes", modes: [{ mode: "BUS", kind: "lines", lines: [{ id: "1", shortName: "1" }] }] }, stopIds: [] });
  });

  it("a mode-wide selector covers that mode's lines", () => {
    expect(alertScope(alert("a", { informedEntities: [{ routeType: 3 }] }), routes).coverage)
      .toEqual({ kind: "modes", modes: [{ mode: "BUS", kind: "all" }] });
  });

  it("an agency-wide selector covers the agency's lines", () => {
    expect(alertScope(alert("a", { informedEntities: [{ agencyId: "VVT" }] }), routes).coverage)
      .toEqual({ kind: "modes", modes: [{ mode: "BUS", kind: "all" }, { mode: "TROLLEYBUS", kind: "all" }] });
    expect(alertScope(alert("a", { informedEntities: [{ agencyId: "VVT" }, { agencyId: "LTG" }] }), routes).coverage)
      .toEqual({ kind: "all" });
  });

  it("collects stops named without a line, and ignores trip-only selectors", () => {
    expect(alertScope(alert("a", { informedEntities: [{ stopId: "s1" }, { stopId: "s2" }, { tripId: "t" }] }), routes))
      .toEqual({ coverage: null, stopIds: ["s1", "s2"] });
  });

  it("calls an informational alert information, a service change a disruption", () => {
    expect(alertKind(alert("a", { severity: "INFO", effect: "OTHER_EFFECT" }))).toBe("info");
    expect(alertKind(alert("a", { severity: "INFO", effect: "REDUCED_SERVICE" }))).toBe("disruption");
    expect(alertKind(alert("a", { severity: "SEVERE", effect: "UNKNOWN_EFFECT" }))).toBe("disruption");
  });
});
