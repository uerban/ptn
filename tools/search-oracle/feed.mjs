#!/usr/bin/env node
// Check real live times end to end: what the operator publishes against what a
// PTN host serves and what the app then shows.
//
//   node tools/search-oracle/feed.mjs --gtfs feed.zip --bundle bundle.ptb \
//     --transfers transfers.bin --timezone Europe/Vilnius \
//     --trip-updates trip_updates.pb --api http://127.0.0.1:9000/api/vilnius \
//     [--searches 2000] [--seed 1] [--out report.json]
//
// Point the host's tripUpdatesURL at the same recorded file first, or the feed
// moves on between the two readings. Exits 1 when anything differs.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { forwardEngine, liveOverlay, liveStore } from "./engines.mjs";
import { addDays, loadGtfs, loadTransfers, serviceOrigin } from "./gtfs.mjs";
import { Oracle } from "./oracle.mjs";
import { compareLive } from "./run.mjs";
import { meters, random, RIDERS } from "./scenarios.mjs";

/** Fields of one protobuf message: number -> values, in order. https://protobuf.dev/programming-guides/encoding/ */
function message(bytes) {
  const fields = new Map();
  let at = 0;
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      if (at >= bytes.length) throw new Error("truncated feed");
      const byte = bytes[at++];
      value |= BigInt(byte & 127) << shift;
      if (byte < 128) return value;
    }
  };
  while (at < bytes.length) {
    const tag = Number(varint());
    const type = tag & 7;
    let value;
    if (type === 0) value = varint();
    else {
      const size = { 1: () => 8, 2: () => Number(varint()), 5: () => 4 }[type]?.();
      if (size === undefined) throw new Error(`unsupported wire type ${type}`);
      if (at + size > bytes.length) throw new Error("truncated feed");
      value = bytes.subarray(at, at += size);
    }
    fields.set(tag >>> 3, [...(fields.get(tag >>> 3) ?? []), value]);
  }
  return fields;
}
const last = (fields, n) => fields.get(n)?.at(-1);
const int = (value) => (value === undefined ? undefined : Number(BigInt.asIntN(64, value)));
const text = (value) => (value === undefined ? "" : new TextDecoder().decode(value));

/**
 * The trips of a GTFS-Realtime feed: `{ timestamp, updates, times }`.
 * https://gtfs.org/documentation/realtime/reference/
 *
 * A trip's delay is that of its last served stop that has one, else the trip's
 * own. A trip whose last prediction is a clock time without a delay is also in
 * `times`, for `resolveTimes`.
 */
export function readTripUpdates(bytes) {
  const feed = message(bytes);
  const updates = new Map();
  const times = new Map();
  for (const entity of feed.get(2) ?? []) {
    const body = last(message(entity), 3);
    if (!body) continue;
    const update = message(body);
    const trip = message(last(update, 1));
    const id = text(last(trip, 1));
    if (!id) continue;
    const stops = (update.get(2) ?? []).map((raw) => {
      const stop = message(raw);
      const relationship = int(last(stop, 5)) ?? 0;
      const [arrival, departure] = [2, 3].map((n) => message(last(stop, n) ?? new Uint8Array()));
      return { stop: text(last(stop, 4)), skipped: relationship === 1, served: relationship !== 1 && relationship !== 2,
        delay: int(last(departure, 1)) ?? int(last(arrival, 1)), time: int(last(departure, 2)) ?? int(last(arrival, 2)) };
    });
    const predicted = stops.filter((s) => s.served && (s.delay !== undefined || (s.time !== undefined && s.stop)));
    times.delete(id);
    if (predicted.length && predicted.at(-1).delay === undefined) {
      times.set(id, { stop: predicted.at(-1).stop, time: predicted.at(-1).time, date: text(last(trip, 3)) });
    }
    const relationship = int(last(trip, 4)) ?? 0;
    const deleted = relationship === 7;
    updates.set(id, { delaySeconds: predicted.findLast((s) => s.delay !== undefined)?.delay ?? int(last(update, 5)) ?? 0,
      cancelled: !deleted && (relationship === 3 || (stops.length > 0 && stops.every((s) => s.skipped))), deleted });
  }
  return { timestamp: int(last(message(last(feed, 1)), 3)), updates, times };
}

/** A clock time further than this from the timetable says nothing about the delay. */
const FAR_SECS = 3600;

/**
 * Turn clock times into delays with the published timetable: the difference
 * from the trip's nearest departure at that stop. Returns the trips left as
 * they were, because the timetable has no departure near that time.
 */
export function resolveTimes(published, feed) {
  const unresolved = [];
  for (const [id, { stop, time, date }] of published.times) {
    const trip = feed.trips.get(id);
    if (!trip) continue;
    const near = cityClock(time, feed.zone).date;
    const dates = (date ? [date] : [-1, 0, 1].map((n) => addDays(near, n))).filter((d) => feed.active(trip.service, d));
    const late = dates.flatMap((d) => trip.rows.filter((r) => r.stop === stop && Number.isFinite(r.dep)).map((r) => time - serviceOrigin(d, feed.zone) - r.dep))
      .sort((a, b) => Math.abs(a) - Math.abs(b))[0];
    if (late === undefined || Math.abs(late) > FAR_SECS) unresolved.push(id);
    else published.updates.get(id).delaySeconds = late;
  }
  return unresolved;
}

/** Where the operator's updates and the ones the app holds differ. */
export function compareUpdates(published, held, trips) {
  const problems = [];
  const unknown = [];
  const say = (u) => (u ? `${u.delaySeconds} s${u.cancelled ? " cancelled" : ""}${u.deleted ? " withdrawn" : ""}` : "nothing");
  for (const [id, update] of published.updates) {
    if (!trips.has(id)) unknown.push(id);
    else if (say(held.get(id)) !== say(update)) problems.push(`${id}: published ${say(update)}, app has ${say(held.get(id))}`);
  }
  for (const id of held.keys()) if (!published.updates.has(id)) problems.push(`${id}: not published, app has ${say(held.get(id))}`);
  return { problems, unknown };
}

/** The service date and seconds of a moment, on the city's clock. */
function cityClock(seconds, zone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", year: "numeric",
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(seconds * 1000).map((p) => [p.type, p.value]));
  return { date: `${parts.year}${parts.month}${parts.day}`, secs: Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second) };
}

async function main() {
  const { values } = parseArgs({ options: { gtfs: { type: "string" }, bundle: { type: "string" }, transfers: { type: "string" },
    timezone: { type: "string" }, "trip-updates": { type: "string" }, api: { type: "string" }, engine: { type: "string" },
    searches: { type: "string", default: "2000" }, seed: { type: "string", default: "1" }, out: { type: "string" } } });
  for (const name of ["gtfs", "bundle", "transfers", "timezone", "trip-updates", "api"]) {
    if (!values[name]) throw new Error(`--${name} is required`);
  }
  const feed = await loadGtfs(values.gtfs, values.timezone);
  const published = readTripUpdates(readFileSync(values["trip-updates"]));
  const unresolved = resolveTimes(published, feed);
  const now = published.timestamp * 1000;
  const store = await liveStore(now);
  for (const route of feed.routes.keys()) {
    const response = await fetch(`${values.api}/rt/${encodeURIComponent(route)}`);
    if (!response.ok) throw new Error(`live times of route ${route}: HTTP ${response.status}`);
    store.receive(new Uint8Array(await response.arrayBuffer()));
  }
  const held = store.updates();
  const { problems, unknown } = compareUpdates(published, held, feed.trips);

  const bundle = readFileSync(values.bundle);
  const transfers = readFileSync(values.transfers);
  // Judge journeys by the operator's own numbers, not by what the host passed on.
  const plan = await forwardEngine(bundle, transfers, values.engine);
  const overlay = await liveOverlay(bundle);
  const oracle = new Oracle(feed, loadTransfers(transfers));
  const places = [...feed.stops.values()].filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon));
  const clock = cityClock(published.timestamp, values.timezone);
  const rnd = random(Number(values.seed));
  const totals = { searches: Number(values.searches), different: 0, offered: 0, journeysWithLiveTimes: 0, cancelled: 0, missed: 0, withdrawn: 0 };
  for (let n = 0; n < totals.searches; n++) {
    const { limitSecs, ...pace } = Object.values(RIDERS)[n % Object.keys(RIDERS).length];
    const near = () => {
      const door = places[Math.floor(rnd() * places.length)];
      return places.flatMap((s) => {
        const walkSecs = Math.round(meters(door, s) * 1.3 / pace.walkSpeedMps);
        return walkSecs <= limitSecs ? [{ stopId: s.id, walkSecs }] : [];
      });
    };
    const query = { ...pace, date: clock.date, departureSecs: clock.secs + Math.floor(rnd() * 1800), entryStops: near(), exitStops: near() };
    const result = compareLive(oracle, plan, (q, journey, _published, at) => {
      const live = overlay(q, journey, held, at);
      if (journey.legs.some((l) => published.updates.has(l.tripId))) totals.journeysWithLiveTimes++;
      totals[!live ? "withdrawn" : live.timingUnreliable ? "missed" : live.cancelled ? "cancelled" : "offered"]++;
      return live;
    }, query, () => published.updates, now);
    if (result.problems.length) totals.different++;
    problems.push(...result.problems.map((p) => `search ${n}: ${p}`));
  }
  const report = { feedTime: new Date(now).toISOString(), published: published.updates.size, served: held.size,
    unknownTrips: unknown.length, clockTimes: published.times.size, unresolvedClockTimes: unresolved.length, ...totals };
  for (const problem of problems) console.error(problem);
  if (values.out) writeFileSync(values.out, `${JSON.stringify({ ...report, unknown, unresolved, problems }, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  if (problems.length) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
