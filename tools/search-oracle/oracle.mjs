// An independent earliest-arrival search over a published GTFS timetable.
//
// The production planner is a round-based label search with dominance classes,
// target cutoffs and merged boardings. This one has none of that: it walks
// every departure of the next 48 hours once, in time order, and records which
// vehicles a rider could be on. It is slow, short and easy to check by eye,
// which is the point. Any difference in the best (arrival, transfers) pairs is
// a bug in one of the two.
//
// Rules it applies, from https://gtfs.org/documentation/schedule/reference/:
//   - service days, including times past 24:00:00 and clock changes
//   - pickup_type / drop_off_type 1
//   - a change of vehicle needs the minimum transfer time, or the walk if longer
//   - one walk between two rides, taken from the PTFT table
//   - staying seated when the vehicle continues as the next trip of its block
//   - frequencies.txt: a listed trip runs at every start time of its windows
//   - transfers.txt type 2 between two stops: that minimum replaces the rider's
//   - transfers.txt type 1 between two trips: the later one waits, so only the walk counts

import { addDays, serviceOrigin } from "./gtfs.mjs";

export const HORIZON_SECS = 48 * 3600;
const MAX_RIDES = 4;
/** An in-seat continuation is inferred for a layover up to this long. */
const MAX_IN_SEAT_LAYOVER_SECS = 120;
const TABLE_WALK_MPS = 1.25;
/** An arrive-by window can open on the evening before its service date. */
const EARLIEST_START_SECS = -24 * 3600;
/** Service days with a trip that can matter to a query on `date`. */
export const datesAround = (date) => [-2, -1, 0, 1, 2, 3].map((n) => addDays(date, n));

/** Table walks are stored for 1.25 m/s; other paces scale them, rounded half up. */
export function scaleWalk(secs, mps) {
  const speed = Math.round(mps * 1000);
  return Math.floor((2 * secs * TABLE_WALK_MPS * 1000 + speed) / (2 * speed));
}

// A rider state is (rides taken, passenger transfers). Staying seated adds a
// ride but no transfer, so transfers < rides. Each state has one bit.
const STATES = [];
const stateAt = Array.from({ length: MAX_RIDES + 1 }, () => []);
for (let rides = 1; rides <= MAX_RIDES; rides++) {
  for (let transfers = 0; transfers < rides; transfers++) {
    stateAt[rides][transfers] = STATES.length;
    STATES.push({ rides, transfers });
  }
}
const N = STATES.length;
const afterTransfer = STATES.map((s) => stateAt[s.rides + 1]?.[s.transfers + 1] ?? -1);
const afterInSeat = STATES.map((s) => stateAt[s.rides + 1]?.[s.transfers] ?? -1);

/**
 * Rides between consecutive stops, in time order. A large city has millions for
 * one date, so only the vehicle and the number of its row are kept, and the
 * rest is looked up one ride at a time.
 *
 * Rides that leave in the same second are ordered by `depth`, so a vehicle that
 * continues as another trip is met before that trip, then by run and row.
 */
class Hops {
  constructor(runs) {
    this.runs = runs;
    this.length = 0;
    let first = Infinity;
    let last = -Infinity;
    const each = (visit) => {
      for (const run of byDepth) {
        const { start, count, times } = run.trip;
        for (let i = 0; i + 1 < count; i++) visit(times.dep[start + i] + run.shift, run.index, i);
      }
    };
    const byDepth = [...runs].sort((a, b) => a.depth - b.depth || a.index - b.index);
    each((dep) => { this.length++; first = Math.min(first, dep); last = Math.max(last, dep); });
    this.dep = new Int32Array(this.length);
    this.run = new Uint32Array(this.length);
    this.row = new Uint16Array(this.length);
    if (this.length === 0) return;
    // Count the rides of every second, then put each one in its place.
    const next = new Uint32Array(last - first + 2);
    each((dep) => { next[dep - first + 1]++; });
    for (let n = 1; n < next.length; n++) next[n] += next[n - 1];
    each((dep, run, i) => {
      const n = next[dep - first]++;
      this.dep[n] = dep;
      this.run[n] = run;
      this.row[n] = i;
    });
  }

  departure(n) {
    return this.dep[n];
  }

  at(n) {
    const run = this.run[n];
    const i = this.row[n];
    const { trip: { start, times }, shift } = this.runs[run];
    const row = start + i;
    return { run, i, first: i === 0, from: times.stop[row], to: times.stop[row + 1], dep: this.dep[n],
      arr: times.arr[row + 1] + shift, board: times.noBoard[row] === 0, alight: times.noAlight[row + 1] === 0 };
  }
}

export class Oracle {
  constructor(feed, transfers) {
    this.feed = feed;
    this.stopIds = [...feed.stops.keys()];
    this.stopIndex = new Map(this.stopIds.map((id, i) => [id, i]));
    this.edges = this.stopIds.map((id) => (transfers.get(id) ?? [])
      .filter((e) => this.stopIndex.has(e.to))
      .map((e) => ({ to: this.stopIndex.get(e.to), secs: e.secs })));
    /** Per stop: the minimum of its own rule, if it has one. */
    this.ownMinimum = this.stopIds.map((id) => feed.rules.stops.get(`${id}|${id}`)?.secs);
    for (const { from, to, secs } of feed.rules.stops.values()) {
      if (from === to) continue;
      const edges = this.edges[this.stopIndex.get(from)];
      const known = edges.find((e) => this.stopIds[e.to] === to);
      // Without a walk in the table the rule's time is the change itself. It
      // leads to another vehicle, never to the rider's destination.
      if (known) known.minimum = secs; else edges.push({ to: this.stopIndex.get(to), secs: null, minimum: secs });
    }
    this.built = null;
  }

  /** Seconds between leaving one vehicle and boarding the next one after walking `edge`. */
  change(edge, minTransferSecs, walk) {
    return Math.max(edge.minimum ?? minTransferSecs, walk);
  }

  /** The walk from one stop to another in seconds, 0 at the same stop, or undefined without a link. */
  walkBetween(from, to, mps) {
    if (from === to) return 0;
    const edge = this.edges[this.stopIndex.get(from)].find((e) => e.secs !== null && this.stopIds[e.to] === to);
    return edge && scaleWalk(edge.secs, mps);
  }

  /** Seconds between leaving ride `from` and boarding ride `to` of a journey, with `walk` seconds on foot. */
  need(from, to, walk, minTransferSecs = 120) {
    if (this.waits(from.tripId, from.toStopId, to.tripId, to.fromStopId)) return walk;
    return Math.max(this.feed.rules.stops.get(`${from.toStopId}|${to.fromStopId}`)?.secs ?? minTransferSecs, walk);
  }

  /** Every ride between consecutive stops that can matter to a query on `date`. */
  timetable(date) {
    if (this.built?.date === date) return this.built;
    // One date at a time: a large city's rides take hundreds of megabytes, and
    // a run asks for its dates in turn.
    this.built = null;
    const { feed } = this;
    const zero = serviceOrigin(date, feed.zone);
    const runs = [];
    for (const serviceDate of datesAround(date)) {
      const shift = serviceOrigin(serviceDate, feed.zone) - zero;
      const blocks = new Map();
      const active = new Map();
      for (const trip of feed.trips.values()) {
        if (!active.has(trip.service)) active.set(trip.service, feed.active(trip.service, serviceDate));
        if (trip.count < 2 || !active.get(trip.service)) continue;
        const leaves = trip.times.dep[trip.start];
        const arrives = trip.times.arr[trip.start + trip.count - 1];
        for (const start of trip.starts?.keys() ?? [leaves]) {
          const moved = shift + start - leaves;
          if (arrives + moved < EARLIEST_START_SECS) continue;
          runs.push({ trip, shift: moved, serviceDate, before: -1, depth: 0, index: runs.length });
        }
        // Which of its repeated vehicles would continue is not published. Such
        // a trip still stands between its neighbours in the block.
        if (trip.block && arrives + shift >= EARLIEST_START_SECS) {
          const run = trip.starts ? { trip, index: -1 } : runs.at(-1);
          if (!blocks.has(trip.block)) blocks.set(trip.block, []);
          blocks.get(trip.block).push(run);
        }
      }
      for (const members of blocks.values()) {
        const leaves = ({ trip }) => trip.times.dep[trip.start];
        members.sort((a, b) => leaves(a) - leaves(b) || a.index - b.index);
        for (let i = 1; i < members.length; i++) {
          const from = members[i - 1].trip.rows.at(-1);
          const to = members[i].trip.rows[0];
          const layover = to.dep - from.arr;
          if (members[i - 1].trip.starts || members[i].trip.starts) continue;
          // A rule for exactly this pair says it is a change, not one vehicle.
          if (this.waits(members[i - 1].trip.id, from.stop, members[i].trip.id, to.stop)) continue;
          if (from.stop === to.stop && layover >= 0 && layover <= MAX_IN_SEAT_LAYOVER_SECS) {
            members[i].before = members[i - 1].index;
            members[i].depth = members[i - 1].depth + 1;
          }
        }
      }
    }
    const hops = new Hops(runs);
    this.built = { date, runs, hops };
    return this.built;
  }

  /** Whether the later trip waits for riders of the earlier one between these stops. */
  waits(fromTrip, from, toTrip, to) {
    return !!this.feed.rules.waits.get(toTrip)?.some((r) => r.fromTrip === fromTrip && r.from === from && r.to === to);
  }

  /**
   * The best (arrival, transfers) pairs of a query, soonest first. Every
   * returned arrival includes the final walk. `until` stops the walk through
   * the timetable once nothing sooner than that instant is left to find.
   */
  search(query, until = Infinity) {
    const { runs, hops } = this.timetable(query.date);
    const { departureSecs: start, minTransferSecs = 120, walkSpeedMps = 1.25, wheelchair = false } = query;
    const maxRides = query.maxRounds ?? MAX_RIDES;
    const end = start + HORIZON_SECS;
    const usable = (trip) => !(wheelchair && trip.noWheelchair);
    // A stop without wheelchair boarding is no place to get on or off. Its
    // pavement can still be passed on foot.
    const stopUsable = (i) => !(wheelchair && this.feed.stops.get(this.stopIds[i]).noWheelchair);

    const S = this.stopIds.length;
    const firstBoard = new Float64Array(S).fill(Infinity);
    for (const e of query.entryStops) {
      const i = this.stopIndex.get(e.stopId);
      firstBoard[i] = Math.min(firstBoard[i], start + e.walkSecs);
    }
    const exit = new Float64Array(S).fill(Infinity);
    for (const e of query.exitStops) {
      const i = this.stopIndex.get(e.stopId);
      exit[i] = Math.min(exit[i], e.walkSecs);
    }
    /** Soonest a rider in each state can board another vehicle at each stop. */
    const ready = new Float64Array(S * N).fill(Infinity);
    const alighted = new Float64Array(S * N).fill(Infinity);
    /** States in which a rider can be aboard each run, as a bit set. */
    const aboard = new Uint16Array(runs.length);
    const best = new Array(MAX_RIDES).fill(Infinity);
    const { waits, waitsAfter } = this.feed.rules;
    /** Arrivals on trips that a later one waits for: `trip|stop` to [instant, states]. */
    const awaited = new Map();

    let lo = 0;
    for (let hi = hops.length; lo < hi;) {
      const mid = (lo + hi) >> 1;
      if (hops.departure(mid) < start) lo = mid + 1; else hi = mid;
    }
    // A rider who arrives at the very second another vehicle leaves can only be
    // in time once that arrival is known, so such a second is read again.
    let second = lo;
    /** Who was aboard each run when this second began. */
    const before = new Map();
    let again = false;
    for (let h = lo; h < hops.length || again; h++) {
      if (h === hops.length || hops.departure(h) !== hops.departure(second)) {
        if (again) {
          h = second;
          // Nobody is aboard before the stop where they got on.
          for (const [run, states] of before) aboard[run] = states;
        }
        before.clear();
        again = false;
        second = h;
      }
      const hop = hops.at(h);
      if (hop.dep > end || hop.dep > until) break;
      // A direct ride that has arrived beats everything still to come.
      if (best[0] <= hop.dep) break;
      const run = runs[hop.run];
      if (!usable(run.trip)) continue;
      let states = aboard[hop.run];
      if (hop.first && run.before >= 0) {
        const previous = aboard[run.before];
        for (let s = 0; s < N; s++) {
          if (previous & (1 << s) && afterInSeat[s] >= 0) states |= 1 << afterInSeat[s];
        }
      }
      if (hop.board && stopUsable(hop.from)) {
        if (firstBoard[hop.from] <= hop.dep) states |= 1;
        const base = hop.from * N;
        for (let s = 0; s < N; s++) {
          if (afterTransfer[s] >= 0 && ready[base + s] <= hop.dep) states |= 1 << afterTransfer[s];
        }
        for (const rule of waits.get(run.trip.id) ?? []) {
          if (rule.to !== this.stopIds[hop.from]) continue;
          const walk = this.walkBetween(rule.from, rule.to, walkSpeedMps);
          for (const [at, on] of awaited.get(`${rule.fromTrip}|${rule.from}`)?.values() ?? []) {
            if (!(at + walk <= hop.dep)) continue;
            for (let s = 0; s < N; s++) if (on & (1 << s) && afterTransfer[s] >= 0) states |= 1 << afterTransfer[s];
          }
        }
      }
      for (let s = 0; s < N; s++) if (STATES[s].rides > maxRides) states &= ~(1 << s);
      if (states === 0) continue;
      if (!before.has(hop.run)) before.set(hop.run, aboard[hop.run]);
      aboard[hop.run] = states;
      if (!hop.alight || !stopUsable(hop.to) || hop.arr > end) continue;
      const base = hop.to * N;
      if (waitsAfter.has(run.trip.id)) {
        const key = `${run.trip.id}|${this.stopIds[hop.to]}`;
        if (!awaited.has(key)) awaited.set(key, new Map());
        const visits = awaited.get(key);
        const visit = `${hop.run}|${hop.i}`;
        if (visits.get(visit)?.[1] !== states) {
          visits.set(visit, [hop.arr, states]);
          again ||= hop.arr === hop.dep;
        }
      }
      const own = this.ownMinimum[hop.to] ?? minTransferSecs;
      for (let s = 0; s < N; s++) {
        if (!(states & (1 << s)) || alighted[base + s] <= hop.arr) continue;
        alighted[base + s] = hop.arr;
        const t = STATES[s].transfers;
        best[t] = Math.min(best[t], hop.arr + exit[hop.to]);
        const board = (stop, time) => {
          const at = stop * N + s;
          if (time >= ready[at]) return;
          ready[at] = time;
          again ||= time === hop.dep;
        };
        board(hop.to, hop.arr + own);
        for (const edge of this.edges[hop.to]) {
          const walk = edge.secs === null ? 0 : scaleWalk(edge.secs, walkSpeedMps);
          board(edge.to, hop.arr + this.change(edge, minTransferSecs, walk));
          // The search ends 48 hours after the start, on foot as well.
          if (edge.secs !== null && hop.arr + walk <= end) best[t] = Math.min(best[t], hop.arr + walk + exit[edge.to]);
        }
      }
    }
    const pairs = [];
    let bound = Infinity;
    for (let t = 0; t < best.length; t++) {
      if (best[t] < bound) { pairs.push([best[t], t]); bound = best[t]; }
    }
    return pairs.reverse();
  }

  /**
   * The best values an arrive-by search can reach between `windowStart` and
   * `deadline`, or null when no journey arrives in time. `query.departureSecs`
   * is ignored.
   *
   * It asks the forward search the same question at many start times: the
   * soonest arrival never gets earlier by leaving later, so the last start
   * that still arrives in time is found by halving.
   */
  arriveBy(query, windowStart, deadline) {
    const from = (start) => this.search({ ...query, departureSecs: start }, deadline);
    const soonest = (start, maxTransfers) => Math.min(Infinity,
      ...from(start).filter(([, t]) => t <= maxTransfers).map(([a]) => a));
    /** Last start in [start, limit] from which `reaches` still holds. */
    const last = (start, limit, reaches) => {
      let lo = start;
      let hi = limit;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (reaches(mid)) lo = mid; else hi = mid - 1;
      }
      return lo;
    };
    const inTime = from(windowStart).filter(([a]) => a <= deadline);
    if (inTime.length === 0) return null;
    const transfers = Math.min(...inTime.map(([, t]) => t));
    let fastest = Infinity;
    for (let start = windowStart; start <= deadline;) {
      const arrive = soonest(start, Infinity);
      if (arrive > deadline) break;
      const leave = last(start, arrive, (t) => this.search({ ...query, departureSecs: t }, arrive).some(([a]) => a <= arrive));
      fastest = Math.min(fastest, arrive - leave);
      start = leave + 1;
    }
    return {
      latestDeparture: last(windowStart, deadline, (t) => soonest(t, Infinity) <= deadline),
      fastest,
      transfers,
      transfersDeparture: last(windowStart, deadline, (t) => soonest(t, transfers) <= deadline),
      ...this.scanWindow(query, windowStart, deadline),
    };
  }

  /**
   * Over every journey inside the window: the least total walking in seconds,
   * and the latest arrival that still meets the deadline.
   */
  scanWindow(query, windowStart, deadline) {
    const { runs, hops } = this.timetable(query.date);
    const { minTransferSecs = 120, walkSpeedMps = 1.25, wheelchair = false, maxRounds = MAX_RIDES } = query;
    const usable = (trip) => !(wheelchair && trip.noWheelchair);
    const stopUsable = (i) => !(wheelchair && this.feed.stops.get(this.stopIds[i]).noWheelchair);
    const R = maxRounds + 1;
    /** Per stop and rides taken: [instant the rider can board, walking so far]. */
    const waiting = new Map();
    const wait = (stop, rides, ready, walked) => {
      const key = stop * R + rides;
      if (!waiting.has(key)) waiting.set(key, []);
      const known = waiting.get(key);
      if (known.some(([r, w]) => r <= ready && w <= walked)) return false;
      known.push([ready, walked]);
      return true;
    };
    const { waits, waitsAfter } = this.feed.rules;
    /** As in `search`: `trip|stop` to [instant, least walking per rides taken]. */
    const awaited = new Map();
    const least = (stop, rides, dep) => {
      let min = Infinity;
      for (const [ready, walked] of waiting.get(stop * R + rides) ?? []) if (ready <= dep && walked < min) min = walked;
      return min;
    };
    for (const e of query.entryStops) wait(this.stopIndex.get(e.stopId), 0, windowStart + e.walkSecs, e.walkSecs);
    const exits = query.exitStops.map((e) => [this.stopIndex.get(e.stopId), e.walkSecs]);
    /** Least walking of a rider aboard each run, per rides taken. */
    const aboard = new Map();
    let walking = Infinity;
    let closest = -Infinity;
    const arrive = (at, walk) => {
      if (at > deadline) return;
      walking = Math.min(walking, walk);
      closest = Math.max(closest, at);
    };
    let second = 0;
    const before = new Map();
    let again = false;
    for (let h = 0; h < hops.length || again; h++) {
      if (h === hops.length || hops.departure(h) !== hops.departure(second)) {
        if (again) {
          h = second;
          // Nobody is aboard before the stop where they got on.
          for (const [run, walked] of before) aboard.set(run, walked);
        }
        before.clear();
        again = false;
        second = h;
      }
      const hop = hops.at(h);
      if (hop.dep < windowStart) continue;
      if (hop.dep > deadline) break;
      const run = runs[hop.run];
      if (!usable(run.trip)) continue;
      const walked = [...aboard.get(hop.run) ?? new Array(R).fill(Infinity)];
      const previous = hop.first && run.before >= 0 ? aboard.get(run.before) : undefined;
      for (let rides = 1; rides < R; rides++) {
        if (previous) walked[rides] = Math.min(walked[rides], previous[rides - 1]);
        if (hop.board && stopUsable(hop.from)) walked[rides] = Math.min(walked[rides], least(hop.from, rides - 1, hop.dep));
      }
      for (const rule of (hop.board && stopUsable(hop.from) && waits.get(run.trip.id)) || []) {
        if (rule.to !== this.stopIds[hop.from]) continue;
        const walk = this.walkBetween(rule.from, rule.to, walkSpeedMps);
        for (const [at, on] of awaited.get(`${rule.fromTrip}|${rule.from}`)?.values() ?? []) {
          if (!(at + walk <= hop.dep)) continue;
          for (let rides = 2; rides < R; rides++) walked[rides] = Math.min(walked[rides], on[rides - 1] + walk);
        }
      }
      if (walked.every((w) => w === Infinity)) continue;
      if (!before.has(hop.run)) before.set(hop.run, aboard.get(hop.run) ?? new Array(R).fill(Infinity));
      aboard.set(hop.run, walked);
      if (!hop.alight || !stopUsable(hop.to) || hop.arr > deadline) continue;
      if (waitsAfter.has(run.trip.id)) {
        const key = `${run.trip.id}|${this.stopIds[hop.to]}`;
        if (!awaited.has(key)) awaited.set(key, new Map());
        const visits = awaited.get(key);
        const visit = `${hop.run}|${hop.i}`;
        if (visits.get(visit)?.[1].join() !== walked.join()) {
          visits.set(visit, [hop.arr, [...walked]]);
          again ||= hop.arr === hop.dep;
        }
      }
      for (let rides = 1; rides < R; rides++) {
        const w = walked[rides];
        if (w === Infinity) continue;
        for (const [stop, secs] of exits) if (stop === hop.to) arrive(hop.arr + secs, w + secs);
        const board = (stop, time, least) => { if (wait(stop, rides, time, least) && time === hop.dep) again = true; };
        board(hop.to, hop.arr + (this.ownMinimum[hop.to] ?? minTransferSecs), w);
        for (const edge of this.edges[hop.to]) {
          const walk = edge.secs === null ? 0 : scaleWalk(edge.secs, walkSpeedMps);
          board(edge.to, hop.arr + this.change(edge, minTransferSecs, walk), w + walk);
          if (edge.secs !== null) for (const [stop, secs] of exits) {
            if (stop === edge.to) arrive(hop.arr + walk + secs, w + walk + secs);
          }
        }
      }
    }
    return { walking, closest };
  }

  /**
   * Check one planned journey against the published rows. Returns a list of
   * problems, empty when a rider could make the journey exactly as described.
   */
  check(query, journey) {
    const { minTransferSecs = 120, walkSpeedMps = 1.25, wheelchair = false } = query;
    const zero = serviceOrigin(query.date, this.feed.zone);
    const problems = [];
    let at = null;
    let walked = null;
    let transfers = -1;
    let day = null;
    for (const [n, leg] of journey.legs.entries()) {
      const where = `leg ${n}`;
      if (leg.type === "walk") {
        const edge = this.edges[this.stopIndex.get(leg.fromStopId)]
          ?.find((e) => this.stopIds[e.to] === leg.toStopId);
        if (!edge) problems.push(`${where}: no walking link ${leg.fromStopId} to ${leg.toStopId}`);
        else if (edge.secs === null) {
          if (leg.arriveSecs - leg.departSecs !== edge.minimum) problems.push(`${where}: the change takes ${edge.minimum} s, shown ${leg.arriveSecs - leg.departSecs} s`);
          if (n === journey.legs.length - 1) problems.push(`${where}: no walk to the destination is known`);
        } else if (scaleWalk(edge.secs, walkSpeedMps) !== leg.arriveSecs - leg.departSecs) {
          problems.push(`${where}: walk takes ${scaleWalk(edge.secs, walkSpeedMps)} s, shown ${leg.arriveSecs - leg.departSecs} s`);
        }
        if (at === null || at.stop !== leg.fromStopId || at.time !== leg.departSecs) problems.push(`${where}: does not follow the ride before it`);
        if (walked) problems.push(`${where}: two walks in a row`);
        walked = { stop: leg.toStopId, secs: leg.arriveSecs - leg.departSecs };
        continue;
      }
      const trip = this.feed.trips.get(leg.tripId);
      if (!trip) { problems.push(`${where}: unknown trip ${leg.tripId}`); break; }
      const { rows } = trip;
      if (trip.route !== leg.routeId) problems.push(`${where}: trip ${trip.id} is not on route ${leg.routeId}`);
      if (wheelchair && trip.noWheelchair) problems.push(`${where}: the vehicle takes no wheelchair`);
      for (const id of [...(leg.inSeat ? [] : [leg.fromStopId]), ...(journey.legs[n + 1]?.inSeat ? [] : [leg.toStopId])]) {
        if (wheelchair && this.feed.stops.get(id)?.noWheelchair) problems.push(`${where}: no wheelchair boarding at ${id}`);
      }
      // Repeated stops are normal on loops, so match a row pair by its times.
      let found = null;
      for (const serviceDate of datesAround(query.date)) {
        if (found) break;
        const shift = serviceOrigin(serviceDate, this.feed.zone) - zero;
        if (!this.feed.active(trip.service, serviceDate)) continue;
        for (const start of trip.starts?.keys() ?? [rows[0].dep]) {
          const moved = shift + start - rows[0].dep;
          const i = rows.findIndex((r) => r.stop === leg.fromStopId && r.dep + moved === leg.departSecs);
          const j = rows.findIndex((r, k) => k > i && r.stop === leg.toStopId && r.arr + moved === leg.arriveSecs);
          if (i >= 0 && j >= 0) { found = { i, j, serviceDate, approximate: trip.starts?.get(start) === true }; break; }
        }
      }
      if (!found) { problems.push(`${where}: ${trip.id} does not run ${leg.fromStopId} ${leg.departSecs} to ${leg.toStopId} ${leg.arriveSecs}`); break; }
      if (leg.approximate !== null && !!leg.approximate !== found.approximate) problems.push(`${where}: ${found.approximate ? "does not say" : "wrongly says"} that the times are approximate`);
      const next = journey.legs[n + 1];
      if (leg.inSeat) {
        const before = this.feed.trips.get(journey.legs[n - 1]?.tripId);
        const layover = leg.departSecs - (at?.time ?? NaN);
        if (!before || before.block === "" || before.block !== trip.block || found.i !== 0 || found.serviceDate !== day
          || at.stop !== leg.fromStopId || !(layover >= 0 && layover <= MAX_IN_SEAT_LAYOVER_SECS)) {
          problems.push(`${where}: the vehicle does not continue as ${trip.id}`);
        }
      } else {
        transfers++;
        if (rows[found.i].noBoard) problems.push(`${where}: no boarding at ${leg.fromStopId}`);
        if (at === null) {
          const entry = query.entryStops.filter((e) => e.stopId === leg.fromStopId);
          if (!entry.some((e) => query.departureSecs + e.walkSecs <= leg.departSecs)) problems.push(`${where}: boards before the rider can reach the stop`);
        } else {
          const stop = walked?.stop ?? at.stop;
          const from = journey.legs[walked ? n - 2 : n - 1];
          const need = this.need(from, leg, walked?.secs ?? 0, minTransferSecs);
          if (stop !== leg.fromStopId) problems.push(`${where}: boards at ${leg.fromStopId}, rider is at ${stop}`);
          if (at.time + need > leg.departSecs) problems.push(`${where}: change needs ${need} s, has ${leg.departSecs - at.time} s`);
        }
      }
      if (rows[found.j].noAlight && !next?.inSeat) problems.push(`${where}: no alighting at ${leg.toStopId}`);
      at = { stop: leg.toStopId, time: leg.arriveSecs };
      day = found.serviceDate;
      walked = null;
    }
    if (journey.transfers !== transfers) problems.push(`says ${journey.transfers} transfers, takes ${transfers}`);
    if (!Number.isFinite(arrival(query, journey))) problems.push("does not end at a destination stop");
    return problems;
  }
}

/** When the rider reaches the destination, including the final walk. */
export function arrival(query, journey) {
  const last = journey.legs.at(-1);
  const exits = query.exitStops.filter((e) => e.stopId === last.toStopId).map((e) => e.walkSecs);
  return last.arriveSecs + Math.min(...exits);
}
