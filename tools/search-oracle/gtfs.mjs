// Read a GTFS timetable for the search oracle.
//
// This deliberately shares no code with pt-producer or pt-core: the oracle is
// only useful while a bug in the compiled timetable or the engine cannot be
// repeated here. It reads the published text files directly.
//
// GTFS reference: https://gtfs.org/documentation/schedule/reference/

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** Read one file of a feed directory or zip, or null when the feed omits it. */
function readFeedFile(feed, name) {
  if (statSync(feed).isDirectory()) {
    const path = join(feed, name);
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  }
  const listed = execFileSync("unzip", ["-Z1", feed], { encoding: "utf8" }).split("\n");
  if (!listed.includes(name)) return null;
  return execFileSync("unzip", ["-p", feed, name], { encoding: "utf8", maxBuffer: 1 << 30 });
}

/** RFC 4180 rows as arrays, one at a time. Feeds may start with a byte order mark. */
export function* parseCsv(text) {
  let row = [];
  let field = "";
  let quoted = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (src[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") {
      row.push(field);
      if (row.length > 1 || row[0] !== "") yield row;
      row = [];
      field = "";
    }
    else if (c !== "\r") field += c;
  }
  if (field !== "" || row.length > 0) yield [...row, field];
}

function* feedTable(feed, name, required) {
  const text = readFeedFile(feed, name);
  if (text === null) {
    if (required) throw new Error(`the feed has no ${name}`);
    return;
  }
  const rows = parseCsv(text);
  const names = rows.next().value.map((h) => h.trim());
  for (const r of rows) yield Object.fromEntries(names.map((n, i) => [n, r[i] ?? ""]));
}

/** The rows of one table of a feed, or of every feed of a city together. */
function* table(feeds, name, required) {
  for (const feed of [feeds].flat()) yield* feedTable(feed, name, required);
}

/** Feeds of one city must have IDs of their own, or their rows would mix. */
function add(map, id, value, what) {
  if (map.has(id)) throw new Error(`${what} ${id} is listed twice`);
  map.set(id, value);
}

/** GTFS `Time` in seconds. It counts from noon minus 12 hours and may pass 24:00:00. */
export function parseTime(value) {
  const m = /^\s*(\d+):(\d\d):(\d\d)\s*$/.exec(value);
  if (!m) throw new Error(`unsupported stop time: ${JSON.stringify(value)}`);
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

const dayMs = 86_400_000;
const toUtc = (d) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8)));

/** `YYYYMMDD` moved by whole calendar days. */
export function addDays(date, days) {
  return new Date(toUtc(date) + days * dayMs).toISOString().slice(0, 10).replaceAll("-", "");
}

const zoneFormats = new Map();
/** Unix seconds of local noon minus 12 hours: the origin of a GTFS service day. */
export function serviceOrigin(date, zone) {
  let format = zoneFormats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23",
      year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    zoneFormats.set(zone, format);
  }
  const noon = toUtc(date) + 43_200_000;
  // The offset at local noon: shift once by the offset seen at UTC noon, then re-read it.
  let instant = noon;
  for (let i = 0; i < 2; i++) {
    const p = Object.fromEntries(format.formatToParts(instant).map((x) => [x.type, Number(x.value)]));
    instant -= Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - noon;
  }
  return instant / 1000 - 43_200;
}

/** Throw on features the oracle does not model. Reads only the tables that decide it. */
export function requireSupported(feed) {
  if (!table(feed, "frequencies.txt").next().done) throw new Error("the oracle does not model frequencies.txt");
  // Type 0 between two stops only recommends a place to change. Without a
  // minimum time, and naming no trip or route, it leaves every journey as it was.
  const changes = (t) => (t.transfer_type || "0") !== "0" || t.min_transfer_time
    || t.from_trip_id || t.to_trip_id || t.from_route_id || t.to_route_id;
  for (const rule of table(feed, "transfers.txt")) if (changes(rule)) throw new Error("the oracle does not model transfers.txt rules that change a transfer");
}

/** Load a feed, or the feeds of one city together. Throws on features the oracle does not model. */
export function loadGtfs(feed, zone) {
  requireSupported(feed);

  const stops = new Map();
  for (const s of table(feed, "stops.txt", true)) {
    add(stops, s.stop_id, { id: s.stop_id, name: s.stop_name, lat: Number(s.stop_lat), lon: Number(s.stop_lon),
      noWheelchair: s.wheelchair_boarding === "2" }, "stop");
  }
  const routes = new Map();
  for (const r of table(feed, "routes.txt", true)) {
    add(routes, r.route_id, { id: r.route_id, shortName: r.route_short_name, type: Number(r.route_type) }, "route");
  }
  const trips = new Map();
  for (const t of table(feed, "trips.txt", true)) {
    if (!routes.has(t.route_id)) throw new Error(`trip ${t.trip_id} has unknown route ${t.route_id}`);
    add(trips, t.trip_id, { id: t.trip_id, route: t.route_id, service: t.service_id, block: t.block_id ?? "",
      noWheelchair: t.wheelchair_accessible === "2", rows: [] }, "trip");
  }
  for (const r of table(feed, "stop_times.txt", true)) {
    const trip = trips.get(r.trip_id);
    if (!trip) throw new Error(`stop_times.txt names unknown trip ${r.trip_id}`);
    const stop = stops.get(r.stop_id);
    if (!stop) throw new Error(`stop_times.txt names unknown stop ${r.stop_id}`);
    trip.rows.push({ seq: Number(r.stop_sequence), stop: stop.id, arr: parseTime(r.arrival_time),
      dep: parseTime(r.departure_time), noBoard: r.pickup_type === "1", noAlight: r.drop_off_type === "1" });
  }
  for (const t of trips.values()) t.rows.sort((a, b) => a.seq - b.seq);

  const calendar = new Map();
  const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  for (const c of table(feed, "calendar.txt")) {
    add(calendar, c.service_id, { days: days.map((d) => c[d] === "1"), start: c.start_date, end: c.end_date }, "service");
  }
  const exceptions = new Map();
  for (const e of table(feed, "calendar_dates.txt")) exceptions.set(`${e.service_id}|${e.date}`, e.exception_type);

  const active = (service, date) => {
    const exception = exceptions.get(`${service}|${date}`);
    if (exception) return exception === "1";
    const c = calendar.get(service);
    return !!c && date >= c.start && date <= c.end && c.days[new Date(toUtc(date)).getUTCDay()];
  };
  return { stops, routes, trips, zone, active };
}

/** Read a PTFT walking table: `Map<stopId, {to, secs}[]>`. */
export function loadTransfers(bytes) {
  if (bytes.toString("latin1", 0, 4) !== "PTFT" || bytes[4] !== 1) throw new Error("not a PTFT version 1 table");
  let at = 5;
  const varint = () => {
    let value = 0;
    let scale = 1;
    for (;;) {
      const b = bytes[at++];
      if (b === undefined) throw new Error("truncated PTFT table");
      value += (b & 0x7f) * scale;
      if (b < 0x80) return value;
      scale *= 128;
    }
  };
  const count = varint();
  const ids = [];
  const raw = [];
  for (let s = 0; s < count; s++) {
    const length = varint();
    ids.push(bytes.toString("utf8", at, at += length));
    const edges = [];
    for (let e = varint(); e > 0; e--) edges.push([varint(), varint()]);
    raw.push(edges);
  }
  if (at !== bytes.length) throw new Error("trailing bytes after the PTFT table");
  return new Map(ids.map((id, i) => [id, raw[i].map(([to, secs]) => ({ to: ids[to], secs }))]));
}
