import type { RoutingBundleData, RoutingBundleRoute, RoutingBundleTrip } from "@pt/shared";

/**
 * A decoded timetable as it travels from its worker to the page. Copying one
 * object per trip kept an old phone's page busy for 0.4 s, so trips travel as
 * columns, and the page builds the objects from them.
 */
export interface CatalogMessage {
  data: Omit<RoutingBundleData, "routes"> & { routes: Array<Omit<RoutingBundleRoute, "trips">> };
  /** Trips of each route; all columns below run over the trips of all routes. */
  tripCounts: Uint32Array;
  /** Every trip id in one string, cut by `idEnds`. */
  ids: string;
  idEnds: Uint32Array;
  times: Int32Array;
  timeEnds: Uint32Array;
  /** Repeated texts once; the text columns hold positions here, `NONE` when absent. */
  texts: string[];
  text: Record<TextKey, Uint32Array>;
  small: Record<SmallKey, Int32Array>;
  /** The same for fields that are lists: most trips of a line share theirs. */
  lists: number[][];
  list: Record<ListKey, Uint32Array>;
}

const TEXT_KEYS = ["serviceId", "headsign", "shapeId"] as const;
const SMALL_KEYS = ["directionId", "ptbTripIdx", "wheelchairAccessible", "bikesAllowed"] as const;
const LIST_KEYS = ["dwellSecs", "pickupTypes", "dropOffTypes"] as const;
type TextKey = typeof TEXT_KEYS[number];
type SmallKey = typeof SMALL_KEYS[number];
type ListKey = typeof LIST_KEYS[number];
// A new trip field must be added to one of the lists above, or it would be lost.
type Forgotten = Exclude<keyof RoutingBundleTrip, TextKey | SmallKey | ListKey | "tripId" | "departureSecs">;
const NOTHING_FORGOTTEN: Forgotten extends never ? true : never = true;
void NOTHING_FORGOTTEN;

const NONE = 0xffffffff;
const NO_NUMBER = -0x80000000;

export function packCatalog(data: RoutingBundleData): { message: CatalogMessage; transfer: ArrayBuffer[] } {
  const trips = data.routes.flatMap((route) => route.trips);
  const count = trips.length;
  const column = () => new Uint32Array(count);
  const numbers = () => new Int32Array(count).fill(NO_NUMBER);
  const text = { serviceId: column(), headsign: column(), shapeId: column() };
  const small = { directionId: numbers(), ptbTripIdx: numbers(), wheelchairAccessible: numbers(), bikesAllowed: numbers() };
  const idEnds = column();
  const timeEnds = column();
  const times = new Int32Array(trips.reduce((sum, trip) => sum + trip.departureSecs.length, 0));
  const texts: string[] = [];
  const positions = new Map<string, number>();
  const position = (value: string | undefined): number => {
    if (value === undefined) return NONE;
    let at = positions.get(value);
    if (at === undefined) positions.set(value, at = texts.push(value) - 1);
    return at;
  };
  const lists: number[][] = [];
  const list = { dwellSecs: column(), pickupTypes: column(), dropOffTypes: column() };
  const listPositions = new Map<string, number>();
  const listPosition = (value: number[] | undefined, previous: number | undefined): number => {
    if (!value) return NONE;
    const last = previous === undefined || previous === NONE ? undefined : lists[previous];
    if (last?.length === value.length && last.every((entry, i) => entry === value[i])) return previous!;
    const key = value.join();
    let at = listPositions.get(key);
    if (at === undefined) listPositions.set(key, at = lists.push(value) - 1);
    return at;
  };
  let idEnd = 0;
  let timeEnd = 0;
  trips.forEach((trip, i) => {
    idEnds[i] = idEnd += trip.tripId.length;
    times.set(trip.departureSecs, timeEnd);
    timeEnds[i] = timeEnd += trip.departureSecs.length;
    for (const key of TEXT_KEYS) text[key][i] = position(trip[key]);
    for (const key of SMALL_KEYS) small[key][i] = trip[key] ?? NO_NUMBER;
    for (const key of LIST_KEYS) list[key][i] = listPosition(trip[key], list[key][i - 1]);
  });
  const message: CatalogMessage = {
    data: { ...data, routes: data.routes.map(({ trips: _, ...route }) => route) },
    tripCounts: Uint32Array.from(data.routes, (route) => route.trips.length),
    ids: trips.map((trip) => trip.tripId).join(""),
    idEnds, times, timeEnds, texts, text, small, lists, list,
  };
  const columns = [message.tripCounts, idEnds, times, timeEnds, ...Object.values(text), ...Object.values(small), ...Object.values(list)];
  return { message, transfer: columns.map((values) => values.buffer as ArrayBuffer) };
}

export function unpackCatalog(message: CatalogMessage): RoutingBundleData {
  const { tripCounts, ids, idEnds, times, timeEnds, texts, text, small, lists, list } = message;
  const trips = Array.from(idEnds, (idEnd, i): RoutingBundleTrip => {
    const trip: RoutingBundleTrip = {
      tripId: ids.slice(i ? idEnds[i - 1] : 0, idEnd),
      serviceId: texts[text.serviceId[i]!]!,
      headsign: texts[text.headsign[i]!]!,
      departureSecs: times.subarray(i ? timeEnds[i - 1] : 0, timeEnds[i]),
    };
    if (small.directionId[i] !== NO_NUMBER) trip.directionId = small.directionId[i] as 0 | 1;
    if (small.ptbTripIdx[i] !== NO_NUMBER) trip.ptbTripIdx = small.ptbTripIdx[i]!;
    if (small.wheelchairAccessible[i] !== NO_NUMBER) trip.wheelchairAccessible = small.wheelchairAccessible[i]!;
    if (small.bikesAllowed[i] !== NO_NUMBER) trip.bikesAllowed = small.bikesAllowed[i]!;
    if (text.shapeId[i] !== NONE) trip.shapeId = texts[text.shapeId[i]!]!;
    if (list.dwellSecs[i] !== NONE) trip.dwellSecs = lists[list.dwellSecs[i]!]!;
    if (list.pickupTypes[i] !== NONE) trip.pickupTypes = lists[list.pickupTypes[i]!]!;
    if (list.dropOffTypes[i] !== NONE) trip.dropOffTypes = lists[list.dropOffTypes[i]!]!;
    return trip;
  });
  let first = 0;
  const routes = message.data.routes.map((route, i): RoutingBundleRoute =>
    ({ ...route, trips: trips.slice(first, first += tripCounts[i]!) }));
  return { ...message.data, routes };
}
