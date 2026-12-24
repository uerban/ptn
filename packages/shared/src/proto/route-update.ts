// The `/rt` wire is protobuf, but only two small messages of it, so they are
// read and written here instead of shipping a protobuf library to every rider.
//
//   message TripUpdate  { string tripId = 1; sint32 delaySeconds = 2;
//                         bool cancelled = 3; bool deleted = 4; }
//   message RouteUpdate { string routeId = 1; repeated TripUpdate trips = 2;
//                         int64 generatedAt = 3; }
//
// pt-serve emits `deleted` only when true; absent means "not deleted".

// ── TypeScript interfaces (source of truth for consumers) ───────────────────

/** Real-time update for a single trip within a route */
export interface RtTripUpdate {
  tripId: string;
  delaySeconds: number;
  cancelled: boolean;
  /**
   * The trip is removed — GTFS-RT `DELETED`, which "must not be shown to
   * users … so the trip is not shown as cancelled to riders", e.g. replaced
   * by substitute service. Never offered, never listed; not `cancelled`.
   * Protobuf field 4, sent only when true: absent reads as not deleted.
   */
  deleted?: boolean;
  /**
   * GTFS-RT `trip.start_date` (YYYYMMDD), when the feed sets it. Added to the
   * TS interface ONLY — NOT the protobuf `TripUpdate` schema above (fields
   * 1-3). the encoder writes only the fields above (exactly like
   * `receivedAt`), so the binary `RouteUpdate`/`/rt` wire is unaffected; the
   * rt-tile JSON route carries it so a client can rebuild the backend
   * snapshot's date-scoped (`${tripId}|${startDate}`) keys. Do NOT add a
   * protobuf field for this — it would silently change the binary wire.
   */
  startDate?: string;
  /**
   * Wall-clock millisecond timestamp set when the update is stored in
   * `rtStore`. Used by the 120s freshness guard in `rtOverlay`. Not
   * present in the wire protobuf (the decoder leaves it undefined and
   * each `rtStore` writer populates it on insertion). Optional for
   * backwards-compat: missing `receivedAt` is treated as fresh, so
   * pre-existing seeded data and any forgotten writer site doesn't
   * silently drop RT corrections.
   */
  receivedAt?: number;
}

/** Real-time update for all trips on a route */
export interface RtRouteUpdate {
  routeId: string;
  trips: RtTripUpdate[];
  /** Unix timestamp (ms) when this update was generated */
  generatedAt: number;
}

// ── Wire primitives ─────────────────────────────────────────────────────────

const VARINT = 0, FIXED64 = 1, BYTES = 2, GROUP_START = 3, GROUP_END = 4, FIXED32 = 5;
const MAX_GROUP_DEPTH = 100;

class Reader {
  private pos = 0;
  constructor(private readonly buf: Uint8Array) {}

  get done(): boolean { return this.pos >= this.buf.length; }

  varint(): bigint {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const byte = this.take(1)[0]!;
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return BigInt.asUintN(64, value);
    }
    throw new Error("invalid varint");
  }

  bytes(): Uint8Array { return this.take(Number(this.varint())); }
  string(): string { return new TextDecoder("utf-8", { ignoreBOM: true }).decode(this.bytes()); }
  bool(): boolean { return this.varint() !== 0n; }

  /** The next field's number, once its wire type is the one `expected` gives it. */
  field(expected: (field: number) => number | undefined): number | undefined {
    const tag = Number(BigInt.asUintN(32, this.varint()));
    const field = tag >>> 3, wire = tag & 7;
    if (field === 0) throw new Error("invalid field number 0");
    if (expected(field) === wire) return field;
    this.skip(wire, field, 0);
    return undefined;
  }

  private skip(wire: number, field: number, depth: number): void {
    if (wire === VARINT) this.varint();
    else if (wire === FIXED64) this.take(8);
    else if (wire === BYTES) this.bytes();
    else if (wire === FIXED32) this.take(4);
    else if (wire === GROUP_START && depth < MAX_GROUP_DEPTH) {
      for (;;) {
        const tag = Number(BigInt.asUintN(32, this.varint()));
        if ((tag & 7) === GROUP_END) {
          if (tag >>> 3 !== field) throw new Error("mismatched group end");
          return;
        }
        this.skip(tag & 7, tag >>> 3, depth + 1);
      }
    } else throw new Error(`invalid wire type ${wire}`);
  }

  private take(length: number): Uint8Array {
    if (length > this.buf.length - this.pos) throw new RangeError("message is truncated");
    this.pos += length;
    return this.buf.subarray(this.pos - length, this.pos);
  }
}

function pushVarint(out: number[], value: bigint): void {
  let rest = BigInt.asUintN(64, value);
  for (; rest > 0x7fn; rest >>= 7n) out.push(Number(rest & 0x7fn) | 0x80);
  out.push(Number(rest));
}

function pushBytes(out: number[], field: number, bytes: ArrayLike<number>): void {
  out.push(field << 3 | BYTES);
  pushVarint(out, BigInt(bytes.length));
  for (let i = 0; i < bytes.length; i++) out.push(bytes[i]!);
}

// ── Encode / Decode ─────────────────────────────────────────────────────────

function check(ok: boolean, message: string): void {
  if (!ok) throw new Error(`RouteUpdate verification failed: ${message}`);
}

function encodeTrip(trip: RtTripUpdate): number[] {
  const { tripId, delaySeconds, cancelled, deleted } = trip;
  const out: number[] = [];
  if (tripId != null) {
    check(typeof tripId === "string", "trips.tripId: string expected");
    pushBytes(out, 1, new TextEncoder().encode(tripId));
  }
  if (delaySeconds != null) {
    check(Number.isInteger(delaySeconds), "trips.delaySeconds: integer expected");
    const delay = delaySeconds | 0;
    out.push(2 << 3 | VARINT);
    pushVarint(out, BigInt((delay << 1 ^ delay >> 31) >>> 0));
  }
  for (const [field, name, value] of [[3, "cancelled", cancelled], [4, "deleted", deleted]] as const) {
    if (value == null) continue;
    check(typeof value === "boolean", `trips.${name}: boolean expected`);
    out.push(field << 3 | VARINT, value ? 1 : 0);
  }
  return out;
}

/** Encode a route update to a protobuf binary buffer */
export function encodeRouteUpdate(update: RtRouteUpdate): Uint8Array {
  const { routeId, trips, generatedAt } = update;
  const out: number[] = [];
  if (routeId != null) {
    check(typeof routeId === "string", "routeId: string expected");
    pushBytes(out, 1, new TextEncoder().encode(routeId));
  }
  if (trips != null) {
    check(Array.isArray(trips), "trips: array expected");
    for (const trip of trips) pushBytes(out, 2, encodeTrip(trip));
  }
  if (generatedAt != null) {
    check(Number.isInteger(generatedAt), "generatedAt: integer expected");
    out.push(3 << 3 | VARINT);
    pushVarint(out, BigInt(generatedAt));
  }
  return Uint8Array.from(out);
}

function decodeTrip(buffer: Uint8Array): RtTripUpdate {
  const reader = new Reader(buffer);
  const trip: Partial<RtTripUpdate> = {};
  while (!reader.done) {
    const field = reader.field((n) => (n === 1 ? BYTES : n <= 4 ? VARINT : undefined));
    if (field === 1) trip.tripId = reader.string();
    else if (field === 2) {
      const zigzag = Number(BigInt.asUintN(32, reader.varint()));
      trip.delaySeconds = zigzag >>> 1 ^ -(zigzag & 1);
    } else if (field === 3) trip.cancelled = reader.bool();
    else if (field === 4) trip.deleted = reader.bool();
  }
  return trip as RtTripUpdate;
}

/**
 * Decode a protobuf binary buffer into a route update. Fields missing from the
 * message stay absent, except `trips`, which is always an array.
 */
export function decodeRouteUpdate(buffer: Uint8Array): RtRouteUpdate {
  const reader = new Reader(buffer);
  const update: Partial<RtRouteUpdate> & { trips: RtTripUpdate[] } = { trips: [] };
  while (!reader.done) {
    const field = reader.field((n) => (n <= 2 ? BYTES : n === 3 ? VARINT : undefined));
    if (field === 1) update.routeId = reader.string();
    else if (field === 2) update.trips.push(decodeTrip(reader.bytes()));
    else if (field === 3) update.generatedAt = Number(BigInt.asIntN(64, reader.varint()));
  }
  return update as RtRouteUpdate;
}
