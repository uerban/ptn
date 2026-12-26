// Load the two browser engines exactly as the app ships them.
//
// Forward searches go straight to `PtRouter`. Arrive-by searches go through
// the app's own owner, with the stages the app requests, so the reverse scans
// and narrowed windows are exercised too.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { doorWalks } from "./live.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
export const DEFAULT_ENGINE = join(ROOT, "crates/pt-wasm/pkg-web");
export const DEFAULT_ARRIVE_BY = join(ROOT, "crates/pt-wasm/pkg-web-arrive-by");
const PATTERN_MODE = "covering-merge";

// The wasm-bindgen shims carry no module type, so import them from source.
const fromSource = (code) => import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);

export async function forwardEngine(bundle, transfers, dir = DEFAULT_ENGINE) {
  // Name the package: builds with the same glue would otherwise share one engine.
  const mod = await fromSource(`${readFileSync(join(dir, "pt_wasm.js"))}\n// ${dir}`);
  await mod.default({ module_or_path: readFileSync(join(dir, "pt_wasm_bg.wasm")) });
  const router = new mod.PtRouter(bundle, PATTERN_MODE);
  router.setTransfers(transfers);
  return (query) => router.plan({ entryStops: query.entryStops, exitStops: query.exitStops, date: query.date,
    departureSecs: query.departureSecs, maxRounds: query.maxRounds, walkSpeedMps: query.walkSpeedMps,
    minTransferSecs: query.minTransferSecs, mobilityProfile: query.wheelchair ? "wheelchair" : "default" });
}

/** The stages of `temporalArriveByClient.ts`, in its order. */
const STAGES = [
  { goal: "latest-departure", latestStage: "reverse-scan", walkingTransferBounds: false },
  { goal: "fastest", latestStage: "reverse-scan", walkingTransferBounds: true },
  { goal: "fewest-transfers", latestStage: "reverse-scan", walkingTransferBounds: true },
  { goal: "least-walking", latestStage: "reverse-scan", walkingTransferBounds: true },
  // Opt-in in the app (VITE_PTN_CLOSEST_ARRIVAL); older engines do not have it.
  { goal: "closest-arrival", latestStage: "full-window", walkingTransferBounds: false },
];

/** Import some of the app's own modules. Needs installed frontend dependencies. */
async function appService(paths) {
  const vite = createRequire(join(ROOT, "packages/frontend/package.json")).resolve("vite/package.json");
  const { build } = createRequire(vite)("esbuild");
  const { outputFiles } = await build({ bundle: true, write: false, platform: "node", format: "esm",
    define: { "import.meta.env": "{}" },
    stdin: { contents: paths.map((path) => `export * from "./${path}";`).join("\n"), resolveDir: join(ROOT, "packages/frontend/src") } });
  return fromSource(outputFiles[0].text);
}

/** The app's own store of live times, fed with the bytes a host serves. */
export async function liveStore(now) {
  const { decodeRouteUpdate, useRtStore } = await appService(["../../shared/src/proto/route-update.ts", "stores/rtStore.ts"]);
  return {
    receive(bytes) {
      const clock = Date.now;
      Date.now = () => now;
      try { useRtStore.getState().applyUpdate(decodeRouteUpdate(bytes)); } finally { Date.now = clock; }
    },
    updates: () => new Map([...useRtStore.getState().updates.values()].flat().map((u) => [u.tripId, u])),
  };
}

/** The app's realtime overlay for one journey, or null when it is not offered. */
export async function liveOverlay() {
  const { applyRtOverlay } = await appService(["services/rtOverlay.ts"]);
  return (query, journey, updates, now) => {
    const { access, exit } = doorWalks(query, journey);
    const arrivalSecs = journey.legs.at(-1).arriveSecs + exit;
    const clock = Date.now;
    Date.now = () => now;
    try {
      return applyRtOverlay([{ ...journey, departureSecs: query.departureSecs, sourceWalkSecs: access, destWalkSecs: exit,
        arrivalSecs, totalSecs: arrivalSecs - query.departureSecs }], (tripId) => updates.get(tripId) ?? null, query.minTransferSecs)[0] ?? null;
    } finally {
      Date.now = clock;
    }
  };
}

export async function arriveByEngine(bundle, transfers, dir = DEFAULT_ARRIVE_BY) {
  const { ArriveByWorkerOwner } = await appService(["services/temporalArriveByOwner.ts"]);
  const mod = await fromSource(`${readFileSync(join(dir, "pt_arrive_by.js"))}\n// ${dir}`);
  await mod.default({ module_or_path: readFileSync(join(dir, "pt_arrive_by_bg.wasm")) });
  const owner = new ArriveByWorkerOwner((...args) => new mod.TemporalDeadlineProbe(...args), bundle, PATTERN_MODE, "oracle");
  const stages = STAGES.filter(({ goal }) => goal !== "closest-arrival" || "run_latest_arrival_bucket" in mod.TemporalDeadlineProbe.prototype);
  owner.setEnabled(true);
  owner.invalidateTransfers();
  owner.replaceTransfers(transfers);

  /** The winning point per goal, or null when nothing arrives in time. */
  return (query, windowStart, deadline) => {
    const winners = {};
    let durationBound = null;
    for (const stage of stages) {
      const outcome = owner.run({ ...stage, generation: owner.snapshot().generation, prefixPolicy: "timetable-prepared",
        durationBound: stage.goal === "fastest" ? durationBound : null,
        scope: { serviceDate: Number(query.date), windowStart, windowEnd: deadline + 1, arrivalDeadline: deadline,
          maxRounds: query.maxRounds ?? 4, entryStops: query.entryStops, exitStops: query.exitStops },
        mobilityProfile: query.wheelchair ? "wheelchair" : "default", excludedModes: [],
        walkSpeedMps: query.walkSpeedMps ?? 1.25, minTransferSecs: query.minTransferSecs ?? 120 });
      if (!outcome.ok) return { failure: { goal: stage.goal, ...outcome.failure } };
      const journey = outcome.options[0]?.journey ?? null;
      if (stage.goal === "latest-departure") {
        if (journey === null) return null;
        durationBound = journey.point.arrivalSecs - journey.point.departureSecs;
      }
      winners[stage.goal] = journey;
    }
    return winners;
  };
}
