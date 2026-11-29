import type { TransportMode } from "@pt/shared";

/**
 * What a notice or alert covers, named the way a rider reads it: "All
 * lines", "All buses", "All buses except 3G, 17", or the lines themselves.
 * Totals come from the lines the loaded city data knows, per mode.
 */

export interface CoverageRoute {
  id: string;
  shortName: string;
  mode: TransportMode;
}

/** Modes named on their own; every other mode counts as "other". */
export const COVERAGE_MODES = ["BUS", "TROLLEYBUS", "TRAM", "METRO", "RAIL", "FERRY"] as const;
export type CoverageMode = (typeof COVERAGE_MODES)[number] | "OTHER";

export interface CoverageLine {
  id: string;
  shortName: string;
}

export type ModeCoverage =
  | { mode: CoverageMode; kind: "all" }
  | { mode: CoverageMode; kind: "except"; except: CoverageLine[] }
  | { mode: CoverageMode; kind: "lines"; lines: CoverageLine[] };

export type Coverage = { kind: "all" } | { kind: "modes"; modes: ModeCoverage[] };

/** "All except" only while it is the shorter way to say it. */
const MAX_EXCEPT = 5;

function coverageMode(mode: TransportMode): CoverageMode {
  return (COVERAGE_MODES as readonly string[]).includes(mode) ? (mode as CoverageMode) : "OTHER";
}

const byName = (a: CoverageLine, b: CoverageLine) =>
  a.shortName.localeCompare(b.shortName, undefined, { numeric: true });

/**
 * Names `routeIds` against the city's `routes` (one entry per route id is
 * enough; repeats are ignored). Ids the city data does not know are left out.
 * Null when nothing known is covered.
 */
export function describeCoverage(routeIds: Iterable<string>, routes: readonly CoverageRoute[]): Coverage | null {
  const wanted = new Set(routeIds);
  const all = new Map<string, CoverageRoute>();
  for (const route of routes) if (!all.has(route.id)) all.set(route.id, route);
  const covered = [...all.values()].filter((r) => wanted.has(r.id));
  if (covered.length === 0) return null;
  if (covered.length === all.size && all.size > 1) return { kind: "all" };

  const groups = new Map<CoverageMode, { total: CoverageRoute[]; covered: CoverageRoute[] }>();
  for (const route of all.values()) {
    const mode = coverageMode(route.mode);
    const group = groups.get(mode) ?? { total: [], covered: [] };
    group.total.push(route);
    if (wanted.has(route.id)) group.covered.push(route);
    groups.set(mode, group);
  }
  const order: CoverageMode[] = [...COVERAGE_MODES, "OTHER"];
  const modes: ModeCoverage[] = [];
  for (const mode of order) {
    const group = groups.get(mode);
    if (!group || group.covered.length === 0) continue;
    const line = (r: CoverageRoute): CoverageLine => ({ id: r.id, shortName: r.shortName });
    const missing = group.total.length - group.covered.length;
    if (missing === 0 && group.total.length > 1) {
      modes.push({ mode, kind: "all" });
    } else if (missing > 0 && missing <= MAX_EXCEPT && group.covered.length * 2 > group.total.length) {
      modes.push({ mode, kind: "except", except: group.total.filter((r) => !wanted.has(r.id)).map(line).sort(byName) });
    } else {
      modes.push({ mode, kind: "lines", lines: group.covered.map(line).sort(byName) });
    }
  }
  return { kind: "modes", modes };
}

/** The single line covered, when that is all there is. */
export function singleLine(coverage: Coverage | null): CoverageLine | null {
  if (coverage?.kind !== "modes" || coverage.modes.length !== 1) return null;
  const only = coverage.modes[0]!;
  return only.kind === "lines" && only.lines.length === 1 ? only.lines[0]! : null;
}
