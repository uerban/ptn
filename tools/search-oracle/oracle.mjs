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

import { addDays, serviceOrigin } from "./gtfs.mjs";

export const HORIZON_SECS = 48 * 3600;
const MAX_RIDES = 4;
/** An in-seat continuation is inferred for a layover up to this long. */
const MAX_IN_SEAT_LAYOVER_SECS = 120;
const TABLE_WALK_MPS = 1.25;
/** An arrive-by window can open on the evening before its service date. */
const EARLIEST_START_SECS = -24 * 3600;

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

export class Oracle {
  constructor(feed, transfers) {
    this.feed = feed;
    this.stopIds = [...feed.stops.keys()];
    this.stopIndex = new Map(this.stopIds.map((id, i) => [id, i]));
    this.edges = this.stopIds.map((id) => (transfers.get(id) ?? [])
      .filter((e) => this.stopIndex.has(e.to))
      .map((e) => ({ to: this.stopIndex.get(e.to), secs: e.secs })));
    this.timetables = new Map();
  }

  /** Every ride between consecutive stops that can matter to a query on `date`. */
  timetable(date) {
    const cached = this.timetables.get(date);
    if (cached) return cached;
    const { feed } = this;
    const zero = serviceOrigin(date, feed.zone);
    const runs = [];
    const hops = [];
    for (let day = -2; day <= 3; day++) {
      const serviceDate = addDays(date, day);
      const shift = serviceOrigin(serviceDate, feed.zone) - zero;
      const blocks = new Map();
      for (const trip of feed.trips.values()) {
        if (trip.rows.length < 2 || !feed.active(trip.service, serviceDate)) continue;
        const last = trip.rows[trip.rows.length - 1];
        if (last.arr + shift < EARLIEST_START_SECS) continue;
        const run = { trip, shift, serviceDate, before: -1, depth: 0, index: runs.length };
        runs.push(run);
        if (trip.block) {
          if (!blocks.has(trip.block)) blocks.set(trip.block, []);
          blocks.get(trip.block).push(run);
        }
      }
      for (const members of blocks.values()) {
        members.sort((a, b) => a.trip.rows[0].dep - b.trip.rows[0].dep || a.index - b.index);
        for (let i = 1; i < members.length; i++) {
          const from = members[i - 1].trip.rows.at(-1);
          const to = members[i].trip.rows[0];
          const layover = to.dep - from.arr;
          if (from.stop === to.stop && layover >= 0 && layover <= MAX_IN_SEAT_LAYOVER_SECS) {
            members[i].before = members[i - 1].index;
            members[i].depth = members[i - 1].depth + 1;
          }
        }
      }
    }
    for (const run of runs) {
      const { rows } = run.trip;
      for (let i = 0; i + 1 < rows.length; i++) {
        hops.push({ run: run.index, depth: run.depth, i, first: i === 0,
          from: this.stopIndex.get(rows[i].stop), to: this.stopIndex.get(rows[i + 1].stop),
          dep: rows[i].dep + run.shift, arr: rows[i + 1].arr + run.shift,
          board: !rows[i].noBoard, alight: !rows[i + 1].noAlight });
      }
    }
    hops.sort((a, b) => a.dep - b.dep || a.depth - b.depth || a.run - b.run || a.i - b.i);
    const built = { runs, hops };
    // A few dates at a time keeps memory flat over a long campaign.
    if (this.timetables.size >= 3) this.timetables.delete(this.timetables.keys().next().value);
    this.timetables.set(date, built);
    return built;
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

    let lo = 0;
    for (let hi = hops.length; lo < hi;) {
      const mid = (lo + hi) >> 1;
      if (hops[mid].dep < start) lo = mid + 1; else hi = mid;
    }
    for (let h = lo; h < hops.length; h++) {
      const hop = hops[h];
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
      }
      for (let s = 0; s < N; s++) if (STATES[s].rides > maxRides) states &= ~(1 << s);
      if (states === 0) continue;
      aboard[hop.run] = states;
      if (!hop.alight || !stopUsable(hop.to) || hop.arr > end) continue;
      const base = hop.to * N;
      for (let s = 0; s < N; s++) {
        if (!(states & (1 << s)) || alighted[base + s] <= hop.arr) continue;
        alighted[base + s] = hop.arr;
        const t = STATES[s].transfers;
        best[t] = Math.min(best[t], hop.arr + exit[hop.to]);
        ready[base + s] = Math.min(ready[base + s], hop.arr + minTransferSecs);
        for (const edge of this.edges[hop.to]) {
          if (!stopUsable(edge.to)) continue;
          const walk = scaleWalk(edge.secs, walkSpeedMps);
          const at = edge.to * N + s;
          ready[at] = Math.min(ready[at], hop.arr + Math.max(minTransferSecs, walk));
          best[t] = Math.min(best[t], hop.arr + walk + exit[edge.to]);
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
      waiting.get(key).push([ready, walked]);
    };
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
    for (const hop of hops) {
      if (hop.dep < windowStart) continue;
      if (hop.dep > deadline) break;
      const run = runs[hop.run];
      if (!usable(run.trip)) continue;
      const walked = aboard.get(hop.run) ?? new Array(R).fill(Infinity);
      const previous = hop.first && run.before >= 0 ? aboard.get(run.before) : undefined;
      for (let rides = 1; rides < R; rides++) {
        if (previous) walked[rides] = Math.min(walked[rides], previous[rides - 1]);
        if (hop.board && stopUsable(hop.from)) walked[rides] = Math.min(walked[rides], least(hop.from, rides - 1, hop.dep));
      }
      if (walked.every((w) => w === Infinity)) continue;
      aboard.set(hop.run, walked);
      if (!hop.alight || !stopUsable(hop.to) || hop.arr > deadline) continue;
      for (let rides = 1; rides < R; rides++) {
        const w = walked[rides];
        if (w === Infinity) continue;
        for (const [stop, secs] of exits) if (stop === hop.to) arrive(hop.arr + secs, w + secs);
        wait(hop.to, rides, hop.arr + minTransferSecs, w);
        for (const edge of this.edges[hop.to]) {
          if (!stopUsable(edge.to)) continue;
          const walk = scaleWalk(edge.secs, walkSpeedMps);
          wait(edge.to, rides, hop.arr + Math.max(minTransferSecs, walk), w + walk);
          for (const [stop, secs] of exits) {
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
        else if (scaleWalk(edge.secs, walkSpeedMps) !== leg.arriveSecs - leg.departSecs) {
          problems.push(`${where}: walk takes ${scaleWalk(edge.secs, walkSpeedMps)} s, shown ${leg.arriveSecs - leg.departSecs} s`);
        }
        if (at === null || at.stop !== leg.fromStopId || at.time !== leg.departSecs) problems.push(`${where}: does not follow the ride before it`);
        if (walked) problems.push(`${where}: two walks in a row`);
        walked = { stop: leg.toStopId, secs: leg.arriveSecs - leg.departSecs };
        continue;
      }
      const trip = this.feed.trips.get(leg.tripId);
      if (!trip) { problems.push(`${where}: unknown trip ${leg.tripId}`); break; }
      if (trip.route !== leg.routeId) problems.push(`${where}: trip ${trip.id} is not on route ${leg.routeId}`);
      if (wheelchair && trip.noWheelchair) problems.push(`${where}: the vehicle takes no wheelchair`);
      // Repeated stops are normal on loops, so match a row pair by its times.
      let found = null;
      for (let offset = -2; offset <= 3 && !found; offset++) {
        const serviceDate = addDays(query.date, offset);
        const shift = serviceOrigin(serviceDate, this.feed.zone) - zero;
        if (!this.feed.active(trip.service, serviceDate)) continue;
        const i = trip.rows.findIndex((r) => r.stop === leg.fromStopId && r.dep + shift === leg.departSecs);
        const j = trip.rows.findIndex((r, k) => k > i && r.stop === leg.toStopId && r.arr + shift === leg.arriveSecs);
        if (i >= 0 && j >= 0) found = { i, j, serviceDate };
      }
      if (!found) { problems.push(`${where}: ${trip.id} does not run ${leg.fromStopId} ${leg.departSecs} to ${leg.toStopId} ${leg.arriveSecs}`); break; }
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
        if (trip.rows[found.i].noBoard) problems.push(`${where}: no boarding at ${leg.fromStopId}`);
        if (at === null) {
          const entry = query.entryStops.filter((e) => e.stopId === leg.fromStopId);
          if (!entry.some((e) => query.departureSecs + e.walkSecs <= leg.departSecs)) problems.push(`${where}: boards before the rider can reach the stop`);
        } else {
          const stop = walked?.stop ?? at.stop;
          const need = Math.max(minTransferSecs, walked?.secs ?? 0);
          if (stop !== leg.fromStopId) problems.push(`${where}: boards at ${leg.fromStopId}, rider is at ${stop}`);
          if (at.time + need > leg.departSecs) problems.push(`${where}: change needs ${need} s, has ${leg.departSecs - at.time} s`);
        }
      }
      if (trip.rows[found.j].noAlight && !next?.inSeat) problems.push(`${where}: no alighting at ${leg.toStopId}`);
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
