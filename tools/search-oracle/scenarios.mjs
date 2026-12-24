// Realistic, repeatable door-to-door queries for a city.
//
// Both ends are street positions near real stops, reached on foot like the app
// does it: every stop within the rider's walking limit, at the rider's pace.

import { addDays } from "./gtfs.mjs";

/** Small seeded generator (mulberry32), so a failure can be replayed by its number. */
export function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const M_PER_DEG = 111_195;
export function meters(a, b) {
  const x = (b.lon - a.lon) * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180);
  return Math.hypot(x, b.lat - a.lat) * M_PER_DEG;
}
/** Streets are longer than the straight line between their ends. */
const DETOUR = 1.3;

/** Riders whose settings change the search. */
export const RIDERS = {
  default: { walkSpeedMps: 1.25, minTransferSecs: 120, limitSecs: 900 },
  hurried: { walkSpeedMps: 1.6, minTransferSecs: 60, limitSecs: 900 },
  slow: { walkSpeedMps: 0.8, minTransferSecs: 300, limitSecs: 1200 },
  wheelchair: { walkSpeedMps: 0.8, minTransferSecs: 180, limitSecs: 1200, wheelchair: true },
  "short-walk": { walkSpeedMps: 1.25, minTransferSecs: 120, limitSecs: 300 },
};

/** When people travel. Hours pass 24 for trips after midnight. */
export const TIMES = {
  "first-buses": [4, 6], "morning-peak": [7, 9], midday: [11, 14], "evening-peak": [16, 19], late: [21, 24], night: [0, 4],
};

/** Named service days: ordinary ones, plus the dates calendars get wrong. */
export function serviceDays(first) {
  const at = (n) => addDays(first, n);
  const weekday = (d) => new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T00:00:00Z`).getUTCDay();
  const next = (day) => at([...Array(7).keys()].find((n) => weekday(at(n)) === day));
  return { monday: next(1), wednesday: next(3), friday: next(5), saturday: next(6), sunday: next(0) };
}

export function scenarios(stops, days, seed) {
  const places = [...stops.values()].filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon));
  const near = (point, rider) => places.flatMap((s) => {
    const walkSecs = Math.round(meters(point, s) * DETOUR / rider.walkSpeedMps);
    return walkSecs <= rider.limitSecs ? [{ stopId: s.id, walkSecs }] : [];
  });
  const riders = Object.keys(RIDERS);
  const times = Object.keys(TIMES);
  const dates = Object.keys(days);
  return (n) => {
    const rnd = random(seed * 1_000_003 + n);
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    // Cycle the settings so every combination gets an equal share.
    const rider = riders[n % riders.length];
    const time = times[Math.floor(n / riders.length) % times.length];
    const day = dates[Math.floor(n / (riders.length * times.length)) % dates.length];
    const settings = RIDERS[rider];
    const door = () => {
      const stop = pick(places);
      return { lat: stop.lat + (rnd() - 0.5) * 0.006, lon: stop.lon + (rnd() - 0.5) * 0.01 };
    };
    const from = door();
    const to = door();
    const [open, close] = TIMES[time];
    const departureSecs = Math.floor((open + rnd() * (close - open)) * 3600);
    const { limitSecs, ...pace } = settings;
    return { n, rider, time, day, km: meters(from, to) / 1000,
      query: { ...pace, date: days[day], departureSecs, entryStops: near(from, settings), exitStops: near(to, settings) } };
  };
}
