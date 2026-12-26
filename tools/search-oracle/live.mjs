// What a rider should see once live times change a planned journey.
//
// Follows the rules in README.md and shares no code with the app's overlay, so
// the two can be compared. An update names a trip and holds
// `{ delaySeconds, cancelled, deleted?, receivedAt? }`.

/** An update older than this is ignored. */
export const FRESH_MS = 120_000;

/** Seconds of the walk to the first stop and from the last one. */
export function doorWalks(query, journey) {
  const least = (stops, stopId) => Math.min(...stops.filter((s) => s.stopId === stopId).map((s) => s.walkSecs));
  return { access: least(query.entryStops, journey.legs[0].fromStopId), exit: least(query.exitStops, journey.legs.at(-1).toStopId) };
}

/**
 * The journey with live times: null when it should no longer be offered, else
 * `{ cancelled, missed, times, arrival }`. A missed change keeps the timetable.
 *
 * `need(from, to, walk)` gives the seconds a change between two rides takes,
 * where the feed has rules of its own.
 */
export function liveJourney(query, journey, updates, now, need = (_from, _to, walk) => Math.max(query.minTransferSecs ?? 120, walk)) {
  const { access, exit } = doorWalks(query, journey);
  const times = [];
  let cancelled = false;
  let missed = false;
  let here = query.departureSecs + access; // when the rider is off the last vehicle, or at the first stop
  let onFoot = 0;
  let rides = 0;
  let before = null;
  let early = false;
  for (const leg of journey.legs) {
    if (leg.type === "walk") {
      const secs = leg.arriveSecs - leg.departSecs;
      times.push([here + onFoot, here + onFoot + secs]);
      onFoot += secs;
      continue;
    }
    const update = updates.get(leg.tripId);
    const usable = update && !(update.receivedAt !== undefined && now - update.receivedAt >= FRESH_MS);
    if (update?.deleted) return null;
    const late = usable ? update.delaySeconds : 0;
    if (usable && update.cancelled) cancelled = true;
    const board = leg.departSecs + late;
    if (rides === 0) early = board < here;
    else if (board < here + (leg.inSeat ? 0 : need(before, leg, onFoot))) missed = true;
    here = leg.arriveSecs + late;
    times.push([board, here]);
    onFoot = 0;
    before = leg;
    rides++;
  }
  if (early) return null;
  if (missed) return { cancelled, missed, times: journey.legs.map((l) => [l.departSecs, l.arriveSecs]), arrival: journey.legs.at(-1).arriveSecs + exit };
  return { cancelled, missed, times, arrival: here + onFoot + exit };
}

/** A repeatable mix of updates for the trips in `journeys`: late, early, cancelled, withdrawn, outdated or none. */
export function randomUpdates(journeys, seed, now) {
  let state = (seed * 2_654_435_761 + 1) >>> 0;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const updates = new Map();
  for (const leg of journeys.flatMap((j) => j.legs)) {
    if (leg.type !== "transit" || updates.has(leg.tripId)) continue;
    const kind = random();
    const secs = Math.floor(random() ** 2 * 900);
    if (kind < 0.25) continue;
    updates.set(leg.tripId, {
      delaySeconds: kind < 0.4 ? -Math.floor(secs / 4) : secs,
      cancelled: kind > 0.95,
      ...(kind > 0.92 && kind <= 0.95 ? { deleted: true } : {}),
      receivedAt: now - (kind > 0.85 && kind <= 0.92 ? FRESH_MS + Math.floor(random() * 2) * 60_000 : Math.floor(random() * FRESH_MS)),
    });
  }
  return updates;
}
