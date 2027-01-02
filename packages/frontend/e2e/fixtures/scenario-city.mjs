#!/usr/bin/env node
// A small invented city whose timetable contains the situations riders have
// reported as wrong or surprising. Write it as a GTFS feed plus walking table:
//
//   node scenario-city.mjs <out-dir>
//
// `regen-scenario-city.sh` compiles the feed to `scenario-city.ptb`. The search
// oracle reads the same feed directly, so the compiled bytes and the engines
// are both checked against this file (tools/search-oracle/oracle.test.mjs).
//
// GTFS reference: https://gtfs.org/documentation/schedule/reference/

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const TIMEZONE = "Europe/Vilnius";

/** Stops are over a kilometre apart, so only the walks below connect them. */
export const STOPS = {
  bridge: ["Green Bridge", 54.7, 25.26],
  market: ["Market", 54.688, 25.26],
  station: ["Station", 54.67, 25.26],
  gate: ["Dawn Gate", 54.685, 25.281],
  university: ["University", 54.73, 25.3],
  hospital: ["Hospital", 54.715, 25.32],
  square: ["Old Square", 54.7, 25.3],
  outlet: ["Outlet Park", 54.71, 25.36],
  lake: ["Lakeside", 54.74, 25.34],
  fort: ["Hill Fort", 54.65, 25.3],
  depot: ["Depot", 54.65, 25.33],
  airport: ["Airport", 54.63, 25.29],
};

/** Directed walks in seconds at 1.25 m/s. */
export const WALKS = [
  ["market", "gate", 300], ["gate", "market", 300],
  ["square", "gate", 780], ["gate", "square", 780],
];

const ROUTES = [
  ["7", "7", 11], ["5", "5", 3], ["6", "6", 3], ["33", "33", 3], ["34", "34", 3], ["35", "35", 3], ["36", "36", 3],
  ["13", "13", 3], ["26", "26", 3], ["88", "88", 3], ["89", "89", 3], ["N1", "N1", 3],
];

const NO_BOARDING = { pickup: 1 };
const NO_ALIGHTING = { dropOff: 1 };

/** [stop, arrival minute, departure minute, restriction]. */
const LINES = [
  // Rides past Dawn Gate's nearest stop, waits at the station, then comes back.
  { route: "7", every: 10, from: 300, to: 1430, stops: [["bridge", 0], ["market", 5], ["station", 9, 13], ["gate", 16]] },
  // A slow direct ride competes with two quick ones and a change.
  { route: "5", every: 30, from: 310, to: 1390, stops: [["university", 0], ["square", 10], ["outlet", 22]] },
  { route: "33", every: 10, from: 300, to: 1430, stops: [["university", 0], ["hospital", 6]] },
  { route: "34", every: 10, from: 309, to: 1429, stops: [["hospital", 0], ["outlet", 7]] },
  // Does the same part as line 34, a minute later and a minute slower.
  { route: "36", every: 10, from: 310, to: 1430, stops: [["hospital", 0], ["outlet", 8]] },
  // Leaves one minute after line 33 arrives: too soon to change.
  { route: "35", every: 10, from: 307, to: 1427, stops: [["hospital", 0], ["lake", 8]] },
  { route: "6", every: 30, from: 315, to: 1395, stops: [["station", 0], ["square", 12], ["university", 25]] },
  // One vehicle: line 13 becomes line 26 at the depot.
  { route: "13", every: 60, from: 365, to: 1265, block: true, stops: [["fort", 0], ["depot", 15]] },
  { route: "26", every: 60, from: 381, to: 1281, block: true, stops: [["depot", 0], ["airport", 19]] },
  // Airport coaches: the city stop is for airport passengers only.
  { route: "88", every: 60, from: 330, to: 1290, stops: [["airport", 0], ["station", 15, 15, NO_BOARDING], ["university", 24]] },
  { route: "89", every: 60, from: 350, to: 1310, stops: [["university", 0], ["station", 9, 9, NO_ALIGHTING], ["airport", 24]] },
];
/** Runs after midnight on the Friday and Saturday service days. */
const NIGHT = { route: "N1", service: "night", times: [1450, 1510, 1570], stops: [["station", 0], ["bridge", 9], ["lake", 25]] };

const csv = (header, rows) => `${[header, ...rows].map((r) => r.join(",")).join("\n")}\n`;
const time = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}:00`;

export function gtfsFiles() {
  const trips = [];
  const stopTimes = [];
  const trip = (line, service, start, block) => {
    const id = `${line.route}-${service}-${start}`;
    const last = STOPS[line.stops.at(-1)[0]][0];
    trips.push([line.route, service, id, last, 0, block]);
    line.stops.forEach(([stop, arrive, depart = arrive, limit = {}], i) => {
      stopTimes.push([id, time(start + arrive), time(start + depart), stop, i + 1, limit.pickup ?? 0, limit.dropOff ?? 0]);
    });
  };
  for (const line of LINES) {
    for (let start = line.from, n = 0; start <= line.to; start += line.every, n++) {
      trip(line, "weekday", start, line.block ? `block-${n}` : "");
    }
    // Weekends: every third departure, and no line 13/26.
    if (line.block) continue;
    for (let start = line.from; start <= line.to; start += line.every * 3) trip(line, "weekend", start, "");
  }
  for (const start of NIGHT.times) trip(NIGHT, NIGHT.service, start, "");
  return {
    "agency.txt": csv(["agency_id", "agency_name", "agency_url", "agency_timezone"], [["city", "Scenario City", "https://example.org", TIMEZONE]]),
    "stops.txt": csv(["stop_id", "stop_name", "stop_lat", "stop_lon"], Object.entries(STOPS).map(([id, s]) => [id, ...s])),
    "routes.txt": csv(["route_id", "agency_id", "route_short_name", "route_type"], ROUTES.map(([id, name, type]) => [id, "city", name, type])),
    "calendar.txt": csv(["service_id", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "start_date", "end_date"], [
      ["weekday", 1, 1, 1, 1, 1, 0, 0, "20261201", "20271231"],
      ["weekend", 0, 0, 0, 0, 0, 1, 1, "20261201", "20271231"],
      ["night", 0, 0, 0, 0, 1, 1, 0, "20261201", "20271231"],
    ]),
    // Christmas Day is a Friday that runs the weekend timetable.
    "calendar_dates.txt": csv(["service_id", "date", "exception_type"], [["weekday", "20261225", 2], ["weekend", "20261225", 1]]),
    "trips.txt": csv(["route_id", "service_id", "trip_id", "trip_headsign", "direction_id", "block_id"], trips),
    "stop_times.txt": csv(["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence", "pickup_type", "drop_off_type"], stopTimes),
  };
}

/** The walks as a PTFT version 1 table, as the server sends it. */
export function transferTable() {
  const ids = Object.keys(STOPS);
  const bytes = [...Buffer.from("PTFT"), 1];
  const varint = (n) => { for (; n >= 128; n = Math.floor(n / 128)) bytes.push((n % 128) | 128); bytes.push(n); };
  varint(ids.length);
  for (const id of ids) {
    const links = WALKS.filter(([from]) => from === id);
    varint(id.length);
    bytes.push(...Buffer.from(id));
    varint(links.length);
    for (const [, to, secs] of links) { varint(ids.indexOf(to)); varint(secs); }
  }
  return Buffer.from(bytes);
}

export function writeGtfs(dir) {
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(gtfsFiles())) writeFileSync(join(dir, name), text);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error("usage: scenario-city.mjs <out-dir>");
  writeGtfs(process.argv[2]);
}
