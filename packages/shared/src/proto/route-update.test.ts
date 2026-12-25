import protobuf from "protobufjs/light.js";
import { describe, it, expect } from "vitest";
import { encodeRouteUpdate, decodeRouteUpdate, type RtRouteUpdate } from "./route-update.js";

describe("RtTripUpdate.startDate (TS interface only, not protobuf)", () => {
  it("encode/decode of a RouteUpdate IGNORES startDate (it is not a protobuf field)", () => {
    const update: RtRouteUpdate = {
      routeId: "R1",
      generatedAt: 1,
      trips: [{ tripId: "T1", delaySeconds: 60, cancelled: false, startDate: "20260611" }],
    };
    const decoded = decodeRouteUpdate(encodeRouteUpdate(update));
    expect(decoded.trips[0]!.tripId).toBe("T1");
    expect(decoded.trips[0]!.delaySeconds).toBe(60);
    expect((decoded.trips[0] as { startDate?: string }).startDate).toBeUndefined();
  });
});

describe("RtTripUpdate.deleted (protobuf field 4)", () => {
  // pt-serve's bytes for { routeId: "r", trips: [{ tripId: "t", delaySeconds: 0,
  // cancelled: false, deleted: true }], generatedAt: 0 } — field 4 is emitted
  // only when true (crates/pt-serve/src/rt/encode.rs).
  const DELETED_TRIP = new Uint8Array([
    0x0a, 0x01, 0x72, // routeId = "r"
    0x12, 0x09, // trips, 9-byte sub-message
    0x0a, 0x01, 0x74, //   tripId = "t"
    0x10, 0x00, //   delaySeconds = 0
    0x18, 0x00, //   cancelled = false
    0x20, 0x01, //   deleted = true
    0x18, 0x00, // generatedAt = 0
  ]);
  const RUNNING_TRIP = new Uint8Array([
    0x0a, 0x01, 0x72, 0x12, 0x07, 0x0a, 0x01, 0x74, 0x10, 0x00, 0x18, 0x00, 0x18, 0x00,
  ]);

  it("reads a deleted trip as deleted", () => {
    expect(decodeRouteUpdate(DELETED_TRIP).trips[0]).toMatchObject({ tripId: "t", deleted: true });
  });

  it("leaves it absent on a trip without the field — every body before it", () => {
    expect(decodeRouteUpdate(RUNNING_TRIP).trips[0]!.deleted).toBeUndefined();
  });
});

describe("the codec against protobufjs", () => {
  const TripUpdate = new protobuf.Type("TripUpdate")
    .add(new protobuf.Field("tripId", 1, "string"))
    .add(new protobuf.Field("delaySeconds", 2, "sint32"))
    .add(new protobuf.Field("cancelled", 3, "bool"))
    .add(new protobuf.Field("deleted", 4, "bool"));
  const RouteUpdate = new protobuf.Type("RouteUpdate")
    .add(TripUpdate)
    .add(new protobuf.Field("routeId", 1, "string"))
    .add(new protobuf.Field("trips", 2, "TripUpdate", "repeated"))
    .add(new protobuf.Field("generatedAt", 3, "int64"));
  new protobuf.Root().add(RouteUpdate);
  const reference = {
    encode: (update: object) => new Uint8Array(RouteUpdate.encode(RouteUpdate.create(update)).finish()),
    decode: (bytes: Uint8Array) => RouteUpdate.toObject(RouteUpdate.decode(bytes), { longs: Number, arrays: true }),
  };

  let seed = 1;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const pick = <T,>(values: readonly T[]): T => values[random(values.length)]!;
  const text = () => pick(["", "R1", "3G", "Žaliasis tiltas", "\ufeffbom", "🚋", "x".repeat(300)]);
  const update = () => ({
    routeId: text(),
    generatedAt: pick([0, 1, -1, 127, 128, 1_798_000_000_000, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER]),
    trips: Array.from({ length: random(4) }, () => ({
      tripId: text(),
      delaySeconds: pick([0, 1, -1, 63, 64, -64, -65, 7200, 2147483647, -2147483648]),
      cancelled: random(2) === 1,
      ...(random(2) ? { deleted: random(2) === 1 } : {}),
    })),
  });

  it("writes the same bytes and reads the same values", () => {
    for (let i = 0; i < 2000; i++) {
      const value = update();
      const bytes = encodeRouteUpdate(value);
      expect(bytes).toEqual(reference.encode(value));
      expect(decodeRouteUpdate(bytes)).toEqual(reference.decode(bytes));
    }
  });

  it("agrees on messages with missing and unknown fields", () => {
    const cases = [
      [],
      [0x12, 0x00], // a trip with nothing in it
      [0x2a, 0x02, 0x01, 0x02, 0x0a, 0x01, 0x72], // unknown bytes, then routeId
      [0x28, 0x96, 0x01, 0x31, 1, 2, 3, 4, 5, 6, 7, 8, 0x3d, 1, 2, 3, 4], // unknown varint, fixed64, fixed32
      [0x2b, 0x08, 0x01, 0x33, 0x34, 0x2c, 0x18, 0x07], // unknown nested groups, then generatedAt
      [0x0a, 0x01, 0x61, 0x0a, 0x01, 0x62], // routeId twice: the last wins
    ];
    for (const bytes of cases) {
      expect(decodeRouteUpdate(Uint8Array.from(bytes))).toEqual(reference.decode(Uint8Array.from(bytes)));
    }
  });

  it("refuses every truncated message that protobufjs refuses", () => {
    const bytes = encodeRouteUpdate({ routeId: "R1", generatedAt: 1_798_000_000_000,
      trips: [{ tripId: "T1", delaySeconds: 300, cancelled: true }] });
    for (let end = 0; end < bytes.length; end++) {
      const cut = bytes.slice(0, end);
      let want: unknown;
      try { want = reference.decode(cut); } catch { want = "refused"; }
      let got: unknown;
      try { got = decodeRouteUpdate(cut); } catch { got = "refused"; }
      expect(got).toEqual(want);
    }
  });

  it("refuses to encode values of the wrong type", () => {
    expect(() => encodeRouteUpdate({ routeId: "R", trips: [], generatedAt: 1.5 })).toThrow("generatedAt");
    expect(() => encodeRouteUpdate({ routeId: "R", generatedAt: 1,
      trips: [{ tripId: "T", delaySeconds: "60" as unknown as number, cancelled: false }] })).toThrow("delaySeconds");
  });
});
