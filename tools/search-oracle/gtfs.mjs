// Read a GTFS timetable for the search oracle.
//
// This deliberately shares no code with pt-producer or pt-core: the oracle is
// only useful while a bug in the compiled timetable or the engine cannot be
// repeated here. It reads the published text files directly.
//
// GTFS reference: https://gtfs.org/documentation/schedule/reference/

import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createReadStream, existsSync, statSync } from "node:fs";
import { join } from "node:path";

/** The text of one file of a feed directory or zip in pieces, or null when the feed omits it. */
function openFeedFile(feed, name) {
  if (statSync(feed).isDirectory()) {
    const path = join(feed, name);
    return existsSync(path) ? createReadStream(path, "utf8") : null;
  }
  const listed = execFileSync("unzip", ["-Z1", feed], { encoding: "utf8" }).split("\n");
  if (!listed.includes(name)) return null;
  return unzipped(feed, name);
}

async function* unzipped(feed, name) {
  const child = spawn("unzip", ["-p", feed, name], { stdio: ["ignore", "pipe", "inherit"] });
  const closed = once(child, "close");
  yield* child.stdout.setEncoding("utf8");
  const [code] = await closed;
  if (code !== 0) throw new Error(`unzip could not read ${name}`);
}

/**
 * RFC 4180 rows as arrays. Give it the text in pieces of any size, so that a
 * large table is never in memory as a whole. It may start with a byte order mark.
 */
export class CsvReader {
  #row = [];
  #field = "";
  #quoted = false;
  /** A quote inside a quoted field: the end of it, or the first of two. */
  #quote = false;
  #started = false;

  /** The rows this piece completes. */
  * read(text) {
    let i = 0;
    if (!this.#started && text !== "") {
      this.#started = true;
      if (text.charCodeAt(0) === 0xfeff) i = 1;
    }
    for (; i < text.length; i++) {
      const c = text[i];
      if (this.#quoted) {
        if (!this.#quote) {
          if (c === '"') this.#quote = true;
          else this.#field += c;
          continue;
        }
        this.#quote = false;
        if (c === '"') { this.#field += c; continue; }
        this.#quoted = false;
      }
      if (c === '"') this.#quoted = true;
      else if (c === ",") { this.#row.push(this.#field); this.#field = ""; }
      else if (c === "\n") yield* this.end();
      else if (c !== "\r") this.#field += c;
    }
  }

  /** The last row, when no line break follows it. */
  * end() {
    const row = [...this.#row, this.#field];
    this.#row = [];
    this.#field = "";
    if (row.length > 1 || row[0] !== "") yield row;
  }
}

/** Call `visit` with every row of one table of a feed, or of every feed of a city together. */
async function eachRow(feeds, name, visit, required = false) {
  for (const feed of [feeds].flat()) {
    const file = openFeedFile(feed, name);
    if (file === null) {
      if (required) throw new Error(`the feed has no ${name}`);
      continue;
    }
    const csv = new CsvReader();
    let names = null;
    const take = (rows) => {
      for (const values of rows) {
        if (names === null) { names = values.map((h) => h.trim()); continue; }
        const row = {};
        for (let i = 0; i < names.length; i++) row[names[i]] = values[i] ?? "";
        visit(row);
      }
    };
    for await (const text of file) take(csv.read(text));
    take(csv.end());
  }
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

/**
 * What one `transfers.txt` row changes, or null when it changes nothing.
 * Throws on rules the oracle does not model.
 */
function transferRule(t) {
  const type = t.transfer_type || "0";
  const trips = t.from_trip_id && t.to_trip_id;
  const scoped = t.from_trip_id || t.to_trip_id || t.from_route_id || t.to_route_id;
  // Type 0 between two stops only recommends a place to change. Without a
  // minimum time, and naming no trip or route, it leaves every journey as it was.
  if (type === "0" && !t.min_transfer_time && !scoped) return null;
  // The later trip waits for the earlier one: only the walk itself is needed.
  if (type === "1" && trips && !t.from_route_id && !t.to_route_id && !t.min_transfer_time) {
    return { from: t.from_stop_id, to: t.to_stop_id, fromTrip: t.from_trip_id, toTrip: t.to_trip_id, secs: 0 };
  }
  // Every change between the two stops needs this long, whatever the rider's own minimum.
  if (type === "2" && !scoped && /^\d+$/.test(t.min_transfer_time)) {
    return { from: t.from_stop_id, to: t.to_stop_id, secs: Number(t.min_transfer_time) };
  }
  throw new Error(`the oracle does not model transfers.txt rules like ${JSON.stringify(t)}`);
}

/** The check of a larger feed would need several gigabytes, most of it outside this file. */
const MAX_STOP_TIMES_BYTES = 512 * 1024 * 1024;

function fileSize(feed, name) {
  if (statSync(feed).isDirectory()) return existsSync(join(feed, name)) ? statSync(join(feed, name)).size : 0;
  const listed = execFileSync("unzip", ["-l", feed], { encoding: "utf8" }).split("\n").map((line) => line.trim().split(/\s+/));
  return Number(listed.find((fields) => fields.length === 4 && fields[3] === name)?.[0] ?? 0);
}

/** Reject on features the oracle does not model. Reads only the table that decides it. */
export async function requireSupported(feed) {
  for (const one of [feed].flat()) {
    if (fileSize(one, "stop_times.txt") > MAX_STOP_TIMES_BYTES) throw new Error("stop_times.txt is too large for the oracle");
  }
  await eachRow(feed, "transfers.txt", transferRule);
}

/**
 * The stop times of all trips as plain numbers, each trip's rows together and
 * in order. A large city has millions of rows; as objects they would take
 * more than half a gigabyte.
 */
class StopTimes {
  #size = 0;
  #columns = { trip: new Int32Array(1024), seq: new Int32Array(1024), stop: new Int32Array(1024),
    arr: new Int32Array(1024), dep: new Int32Array(1024), noBoard: new Uint8Array(1024), noAlight: new Uint8Array(1024) };

  add(row) {
    for (const name in row) {
      let column = this.#columns[name];
      if (this.#size === column.length) {
        column = new column.constructor(this.#size * 2);
        column.set(this.#columns[name]);
        this.#columns[name] = column;
      }
      column[this.#size] = row[name];
    }
    this.#size++;
  }

  /** Group the rows by trip number and give every trip its place. */
  assign(trips) {
    const { trip, seq, ...columns } = this.#columns;
    for (const t of trips) t.count = 0;
    for (let n = 0; n < this.#size; n++) trips[trip[n]].count++;
    let next = 0;
    for (const t of trips) { t.start = next; next += t.count; t.times = this; }
    const filled = new Int32Array(trips.length);
    const order = new Uint32Array(this.#size);
    for (let n = 0; n < this.#size; n++) order[trips[trip[n]].start + filled[trip[n]]++] = n;
    for (const t of trips) {
      const own = order.subarray(t.start, t.start + t.count);
      if (own.some((n, i) => i > 0 && seq[own[i - 1]] > seq[n])) own.set([...own].sort((a, b) => seq[a] - seq[b]));
    }
    this.#columns = null;
    for (const name in columns) {
      this[name] = new columns[name].constructor(this.#size);
      for (let n = 0; n < this.#size; n++) this[name][n] = columns[name][order[n]];
      delete columns[name];
    }
  }
}

/** One row of `trips.txt`. Its stop times are rows `start` to `start + count` of `times`. */
class Trip {
  constructor(stops, fields) {
    Object.assign(this, fields);
    this.stops = stops;
  }

  /** Its stop times as objects, for the few trips that are looked at one by one. */
  get rows() {
    const { stop, arr, dep, noBoard, noAlight } = this.times;
    return Array.from({ length: this.count }, (_, i) => this.start + i).map((n) => ({ stop: this.stops[stop[n]],
      arr: arr[n], dep: dep[n], noBoard: noBoard[n] === 1, noAlight: noAlight[n] === 1 }));
  }
}

/**
 * Load a feed, or the feeds of one city together. Rejects on features the
 * oracle does not model. With `dates`, trips that run on none of them are left out.
 */
export async function loadGtfs(feed, zone, dates = null) {
  await requireSupported(feed);

  const stops = new Map();
  await eachRow(feed, "stops.txt", (s) => {
    add(stops, s.stop_id, { id: s.stop_id, index: stops.size, name: s.stop_name, lat: Number(s.stop_lat), lon: Number(s.stop_lon),
      station: s.location_type === "1", noWheelchair: s.wheelchair_boarding === "2" }, "stop");
  }, true);
  const routes = new Map();
  await eachRow(feed, "routes.txt", (r) => {
    add(routes, r.route_id, { id: r.route_id, shortName: r.route_short_name, type: Number(r.route_type) }, "route");
  }, true);

  const calendar = new Map();
  const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  await eachRow(feed, "calendar.txt", (c) => {
    add(calendar, c.service_id, { days: days.map((d) => c[d] === "1"), start: c.start_date, end: c.end_date }, "service");
  });
  const exceptions = new Map();
  await eachRow(feed, "calendar_dates.txt", (e) => exceptions.set(`${e.service_id}|${e.date}`, e.exception_type));
  const active = (service, date) => {
    const exception = exceptions.get(`${service}|${date}`);
    if (exception) return exception === "1";
    const c = calendar.get(service);
    return !!c && date >= c.start && date <= c.end && c.days[new Date(toUtc(date)).getUTCDay()];
  };

  const stopIds = [...stops.keys()];
  const trips = new Map();
  /** Trips left out, or their stop times would look like a mistake in the feed. */
  const unused = new Set();
  const runs = new Map();
  await eachRow(feed, "trips.txt", (t) => {
    if (!routes.has(t.route_id)) throw new Error(`trip ${t.trip_id} has unknown route ${t.route_id}`);
    if (!runs.has(t.service_id)) runs.set(t.service_id, dates === null || dates.some((d) => active(t.service_id, d)));
    if (unused.has(t.trip_id)) throw new Error(`trip ${t.trip_id} is listed twice`);
    if (!runs.get(t.service_id) && !trips.has(t.trip_id)) { unused.add(t.trip_id); return; }
    add(trips, t.trip_id, new Trip(stopIds, { id: t.trip_id, index: trips.size, route: t.route_id, service: t.service_id, block: t.block_id ?? "",
      noWheelchair: t.wheelchair_accessible === "2" }), "trip");
  }, true);
  const times = new StopTimes();
  await eachRow(feed, "stop_times.txt", (r) => {
    const trip = trips.get(r.trip_id);
    if (!trip && unused.has(r.trip_id)) return;
    if (!trip) throw new Error(`stop_times.txt names unknown trip ${r.trip_id}`);
    const stop = stops.get(r.stop_id);
    if (!stop) throw new Error(`stop_times.txt names unknown stop ${r.stop_id}`);
    times.add({ trip: trip.index, seq: Number(r.stop_sequence), stop: stop.index, arr: parseTime(r.arrival_time),
      dep: parseTime(r.departure_time), noBoard: Number(r.pickup_type === "1"), noAlight: Number(r.drop_off_type === "1") });
  }, true);
  times.assign([...trips.values()]);
  // A trip listed here runs only at these times; its stop times give the gaps
  // between stops. The end of a window is not a departure.
  await eachRow(feed, "frequencies.txt", (f) => {
    const trip = trips.get(f.trip_id);
    if (!trip && unused.has(f.trip_id)) return;
    if (!trip) throw new Error(`frequencies.txt names unknown trip ${f.trip_id}`);
    const headway = Number(f.headway_secs);
    if (!(headway > 0)) throw new Error(`frequencies.txt: trip ${f.trip_id} has headway ${f.headway_secs}`);
    trip.starts ??= new Map();
    for (let at = parseTime(f.start_time); at < parseTime(f.end_time); at += headway) {
      trip.starts.set(at, (trip.starts.get(at) ?? true) && f.exact_times !== "1");
    }
  });

  /** Minimum change times between two stops, and pairs of trips where the later one waits. */
  const rules = { stops: new Map(), waits: new Map(), waitsAfter: new Set() };
  await eachRow(feed, "transfers.txt", (row) => {
    const rule = transferRule(row);
    if (!rule) return;
    const ends = [stops.get(rule.from), stops.get(rule.to)];
    if (ends.some((stop) => stop?.station)) throw new Error("the oracle does not model transfers.txt rules for a whole station");
    // A rule for a stop or trip the feed does not have applies to nothing.
    if (ends.includes(undefined)) return;
    if (rule.toTrip === undefined) {
      add(rules.stops, `${rule.from}|${rule.to}`, rule, "transfer rule");
      return;
    }
    if (!trips.has(rule.fromTrip) || !trips.has(rule.toTrip)) return;
    if (!rules.waits.has(rule.toTrip)) rules.waits.set(rule.toTrip, []);
    rules.waits.get(rule.toTrip).push(rule);
    rules.waitsAfter.add(rule.fromTrip);
  });

  return { stops, routes, trips, rules, zone, active };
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
