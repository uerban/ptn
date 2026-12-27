#!/usr/bin/env node
// Compare the shipped browser engines with the independent oracle.
//
//   node tools/search-oracle/run.mjs --gtfs feed.zip --bundle bundle.ptb \
//     --transfers transfers.bin --timezone Europe/Vilnius --first-day 20261116 \
//     [--forward 2000] [--arrive-by 200] [--realtime 0] [--day name=YYYYMMDD]... \
//     [--seed 1] [--jobs 8] [--minutes 30] [--out report.json]
//
//   node tools/search-oracle/run.mjs --gtfs feed.zip --can-read
// A city with several feeds: repeat --gtfs.
//
// Exits 1 when any answer differs, or when the feed cannot be read. See README.md for what is compared.

import { readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { parseArgs } from "node:util";
import { arriveByEngine, forwardEngine, liveOverlay } from "./engines.mjs";
import { loadGtfs, loadTransfers, requireSupported } from "./gtfs.mjs";
import { liveJourney, randomUpdates } from "./live.mjs";
import { arrival, datesAround, Oracle } from "./oracle.mjs";
import { scenarios, serviceDays } from "./scenarios.mjs";

/** The app searches the four hours before the chosen time. */
const ARRIVE_BY_WINDOW_SECS = 4 * 3600;

export function compareForward(oracle, plan, query) {
  const began = performance.now();
  const journeys = plan(query);
  const ms = performance.now() - began;
  const found = journeys.map((j) => [arrival(query, j), j.transfers]);
  const expected = oracle.search(query);
  const problems = journeys.flatMap((j, i) => oracle.check(query, j).map((p) => `journey ${i}: ${p}`));
  if (JSON.stringify(found) !== JSON.stringify(expected)) {
    problems.push(`(arrival, transfers) found ${JSON.stringify(found)}, expected ${JSON.stringify(expected)}`);
  }
  return { ms, answers: found.length, legs: journeys.reduce((n, j) => n + j.legs.length, 0), problems };
}

/** An arrive-by journey in the shape `Oracle.check` reads. */
function asJourney({ point, rides, connections, egress }) {
  const legs = [];
  const walk = (fromStopId, toStopId, departSecs, secs) => {
    if (fromStopId !== toStopId) legs.push({ type: "walk", fromStopId, toStopId, departSecs, arriveSecs: departSecs + secs });
  };
  for (const [i, { witness, tripId, routeId, fromStopId, toStopId }] of rides.entries()) {
    legs.push({ type: "transit", tripId, routeId, fromStopId, toStopId,
      departSecs: witness.boardSecs, arriveSecs: witness.alightSecs, inSeat: witness.inSeat, approximate: null });
    const next = connections[i];
    if (next) walk(next.fromStopId, next.toStopId, next.arrivalSecs, next.walkSecs);
  }
  walk(egress.fromStopId, egress.exitStopId, rides.at(-1).witness.alightSecs, egress.physicalWalkSecs);
  return { transfers: point.actualTransfers, legs };
}

export function compareArriveBy(oracle, arriveBy, query, deadline) {
  const windowStart = deadline - ARRIVE_BY_WINDOW_SECS;
  const began = performance.now();
  const found = arriveBy(query, windowStart, deadline);
  const ms = performance.now() - began;
  if (found?.failure) return { ms, answers: 0, legs: 0, failure: found.failure, problems: [] };
  const expected = oracle.arriveBy(query, windowStart, deadline);
  const problems = [];
  if ((found === null) !== (expected === null)) {
    problems.push(found === null ? "no journey found, one exists" : "found a journey, none exists");
  } else if (found) {
    const same = (what, a, b) => { if (a !== b) problems.push(`${what}: found ${a}, expected ${b}`); };
    const point = (goal) => found[goal].point;
    same("latest departure", point("latest-departure").departureSecs, expected.latestDeparture);
    same("fastest", point("fastest").arrivalSecs - point("fastest").departureSecs, expected.fastest);
    same("fewest transfers", point("fewest-transfers").actualTransfers, expected.transfers);
    same("fewest transfers departure", point("fewest-transfers").departureSecs, expected.transfersDeparture);
    same("least walking", point("least-walking").totalWalkSecs, expected.walking);
    if ("closest-arrival" in found) same("closest arrival", point("closest-arrival").arrivalSecs, expected.closest);
    for (const [goal, option] of Object.entries(found)) {
      const { departureSecs, arrivalSecs } = option.point;
      const own = { ...query, departureSecs };
      const journey = asJourney(option);
      problems.push(...oracle.check(own, journey).map((p) => `${goal}: ${p}`));
      if (arrival(own, journey) !== arrivalSecs) problems.push(`${goal}: says it arrives at ${arrivalSecs}, arrives at ${arrival(own, journey)}`);
      if (arrivalSecs > deadline) problems.push(`${goal}: arrives after the chosen time`);
    }
  }
  return { ms, answers: found ? 1 : 0,
    legs: found ? Object.values(found).reduce((n, j) => n + j.rides.length, 0) : 0, problems };
}

/** Plan a journey, invent live times for its trips, and compare what the app shows. */
export function compareLive(oracle, plan, overlay, query, updatesFor, now = 1_800_000_000_000) {
  const journeys = plan(query);
  const updates = updatesFor(journeys, now);
  const began = performance.now();
  const shown = journeys.map((j) => overlay(query, j, updates, now));
  const ms = performance.now() - began;
  const problems = journeys.flatMap((journey, i) => {
    const expected = liveJourney(query, journey, updates, now, (from, to, walk) => oracle.need(from, to, walk, query.minTransferSecs));
    const found = shown[i] && { cancelled: shown[i].cancelled === true, missed: shown[i].timingUnreliable === true,
      times: shown[i].legs.map((l) => [l.departSecs, l.arriveSecs]), arrival: shown[i].arrivalSecs };
    return JSON.stringify(found) === JSON.stringify(expected) ? []
      : [`journey ${i}: shows ${JSON.stringify(found)}, expected ${JSON.stringify(expected)}`];
  });
  return { ms, answers: journeys.length, legs: journeys.reduce((n, j) => n + j.legs.length, 0), problems };
}

async function work({ options, days, seed, jobs, shard }) {
  const began = performance.now();
  const bundle = readFileSync(options.bundle);
  const transfers = readFileSync(options.transfers);
  // Before the timetable is in memory: both are large.
  const overlay = options.realtime > 0 ? await liveOverlay(bundle) : null;
  const feed = await loadGtfs(options.gtfs, options.timezone, Object.values(days).flatMap(datesAround));
  const oracle = new Oracle(feed, loadTransfers(transfers));
  const scenario = scenarios(feed.stops, days, seed);
  const total = options.forward + options.realtime + options["arrive-by"];
  let share = 0;
  const run = async (kind, count, compare) => {
    // With a time limit, each kind of search gets its part of the time.
    share += count / total;
    const stop = options.minutes === undefined ? Infinity : began + Number(options.minutes) * 60_000 * share;
    // Neighbouring numbers share a service day, so give each job a contiguous block.
    const from = Math.floor(count * shard / jobs);
    const to = Math.floor(count * (shard + 1) / jobs);
    for (let n = from; n < to; n++) {
      if (n > from && performance.now() > stop) break;
      const s = scenario(n);
      parentPort.postMessage({ kind, n, rider: s.rider, time: s.time, day: s.day, km: s.km, ...compare(s.query) });
    }
  };
  const plan = options.forward > 0 || options.realtime > 0 ? await forwardEngine(bundle, transfers, options.engine) : null;
  if (options.forward > 0) {
    await run("forward", options.forward, (q) => compareForward(oracle, plan, q));
  }
  if (options.realtime > 0) {
    let n = seed * 1_000_003 + Math.floor(options.realtime * shard / jobs);
    await run("realtime", options.realtime, (q) => compareLive(oracle, plan, overlay, q, (js, now) => randomUpdates(js, n++, now)));
  }
  if (options["arrive-by"] > 0) {
    const arriveBy = await arriveByEngine(bundle, transfers, options["arrive-by-engine"]);
    // A chosen arrival time, so the same clock reads as a deadline here.
    await run("arrive-by", options["arrive-by"], (q) => compareArriveBy(oracle, arriveBy, q, q.departureSecs + 3600));
  }
}

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
function summarize(rows) {
  const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
  const count = (key) => Object.fromEntries(Object.entries(Object.groupBy(rows, (r) => r[key]))
    .map(([k, v]) => [k, { queries: v.length, different: v.filter((r) => r.problems.length).length, empty: v.filter((r) => !r.answers).length }]));
  return { queries: rows.length, different: rows.filter((r) => r.problems.length).length,
    refused: rows.filter((r) => r.failure).length, empty: rows.filter((r) => !r.answers && !r.failure).length,
    journeys: rows.reduce((n, r) => n + r.answers, 0), legs: rows.reduce((n, r) => n + r.legs, 0),
    engineMs: { p50: percentile(ms, 0.5), p95: percentile(ms, 0.95), max: ms.at(-1) },
    byRider: count("rider"), byTime: count("time"), byDay: count("day") };
}

async function main() {
  const { values } = parseArgs({ options: {
    gtfs: { type: "string", multiple: true }, bundle: { type: "string" }, transfers: { type: "string" },
    timezone: { type: "string" }, "first-day": { type: "string" }, day: { type: "string", multiple: true, default: [] },
    forward: { type: "string", default: "2000" }, "arrive-by": { type: "string", default: "200" }, realtime: { type: "string", default: "0" },
    engine: { type: "string" }, "arrive-by-engine": { type: "string" },
    seed: { type: "string", default: "1" }, jobs: { type: "string" }, minutes: { type: "string" }, out: { type: "string" }, "can-read": { type: "boolean" } } });
  if (values.gtfs && values["can-read"]) {
    await requireSupported(values.gtfs);
    return;
  }
  for (const name of ["gtfs", "bundle", "transfers", "timezone", "first-day"]) {
    if (!values[name]) throw new Error(`--${name} is required`);
  }
  const options = { ...values, forward: Number(values.forward), realtime: Number(values.realtime), "arrive-by": Number(values["arrive-by"]) };
  const days = { ...serviceDays(values["first-day"]), ...Object.fromEntries(values.day.map((d) => d.split("="))) };
  if (values.minutes !== undefined && !(Number(values.minutes) > 0)) throw new Error("--minutes must be above 0");
  const jobs = Number(values.jobs ?? Math.max(1, availableParallelism() - 2));
  const seed = Number(values.seed);
  const rows = [];
  await Promise.all([...Array(jobs).keys()].map((shard) => new Promise((done, fail) => {
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { options, days, seed, jobs, shard } });
    worker.on("message", (row) => {
      rows.push(row);
      if (row.problems.length || row.failure) console.error(`${row.kind} #${row.n} ${row.rider} ${row.time} ${row.day}: ${row.failure ? JSON.stringify(row.failure) : row.problems.join("; ")}`);
      if (rows.length % 500 === 0) console.error(`${rows.length} queries`);
    });
    worker.on("error", fail);
    worker.on("exit", (code) => (code === 0 ? done() : fail(new Error(`worker ${shard} exited with ${code}`))));
  })));
  rows.sort((a, b) => a.kind.localeCompare(b.kind) || a.n - b.n);
  const report = { seed, days };
  for (const [kind, list] of Object.entries(Object.groupBy(rows, (r) => r.kind))) report[kind] = summarize(list);
  report.differences = rows.filter((r) => r.problems.length || r.failure);
  if (values.out) writeFileSync(values.out, `${JSON.stringify(report, null, 2)}\n`);
  const { differences, ...shown } = report;
  console.log(JSON.stringify(shown, null, 2));
  if (rows.some((r) => r.problems.length)) process.exitCode = 1;
}

if (!isMainThread) await work(workerData);
else if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
