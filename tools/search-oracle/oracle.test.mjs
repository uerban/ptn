// Compare both browser engines with the oracle on the committed scenario city,
// and prove the comparison notices when an engine is wrong.
//
//   node --test tools/search-oracle/oracle.test.mjs
//
// Needs crates/pt-wasm/pkg-web. The arrive-by cases also need
// crates/pt-wasm/pkg-web-arrive-by and installed frontend dependencies.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { STOPS, TIMEZONE, transferTable, writeGtfs } from "../../packages/frontend/e2e/fixtures/scenario-city.mjs";
import { arriveByEngine, DEFAULT_ARRIVE_BY, forwardEngine, liveOverlay, liveStore } from "./engines.mjs";
import { compareUpdates, readTripUpdates, resolveTimes } from "./feed.mjs";
import { CsvReader, loadGtfs, loadTransfers, serviceOrigin } from "./gtfs.mjs";
import { arrival, Oracle } from "./oracle.mjs";
import { FRESH_MS, liveJourney, randomUpdates } from "./live.mjs";
import { compareArriveBy, compareForward, compareLive } from "./run.mjs";

const bundle = readFileSync(new URL("../../packages/frontend/e2e/fixtures/scenario-city.ptb", import.meta.url));
const at = (hours, minutes = 0) => (hours * 60 + minutes) * 60;
const trip = (from, to, date, departureSecs, extra = {}) => ({ entryStops: [{ stopId: from, walkSecs: 0 }],
  exitStops: [{ stopId: to, walkSecs: 0 }], date, departureSecs, ...extra });

let dir;
let oracle;
let plan;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), "search-oracle-"));
  writeGtfs(dir);
  oracle = new Oracle(await loadGtfs(dir, TIMEZONE), loadTransfers(transferTable()));
  plan = await forwardEngine(bundle, transferTable());
});
after(() => rmSync(dir, { recursive: true, force: true }));

describe("oracle inputs", () => {
  test("reads quoted fields, blank lines and a byte order mark", () => {
    const text = '\ufeffa,b\r\n"x, ""y""",2\n\n"",""\n3,4';
    // In one piece, and cut at every place.
    for (let cut = 0; cut <= text.length; cut++) {
      const csv = new CsvReader();
      const rows = [text.slice(0, cut), text.slice(cut)].flatMap((piece) => [...csv.read(piece)]);
      assert.deepEqual([...rows, ...csv.end()], [["a", "b"], ['x, "y"', "2"], ["", ""], ["3", "4"]], `cut at ${cut}`);
    }
  });

  test("reads the transfer rules it models and refuses the others", async () => {
    const feed = mkdtempSync(join(tmpdir(), "search-oracle-"));
    const header = "from_stop_id,to_stop_id,from_route_id,to_route_id,from_trip_id,to_trip_id,transfer_type,min_transfer_time\n";
    const load = (row) => {
      writeFileSync(join(feed, "transfers.txt"), header + row + "\n");
      return loadGtfs(feed, TIMEZONE);
    };
    try {
      writeGtfs(feed);
      await load("bridge,gate,,,,,0,");
      await load("bridge,gate,,,,,,");
      assert.equal((await load("bridge,gate,,,,,2,300")).rules.stops.get("bridge|gate").secs, 300);
      await load("bridge,gate,,,no-such-trip,nor-this,1,");
      for (const row of ["bridge,gate,,,,,1,", "bridge,gate,,,,,2,", "bridge,gate,r,,,,2,300", "bridge,gate,,,a,b,1,60", "bridge,gate,,,,,3,", "bridge,gate,,,a,b,4,",
        "bridge,gate,,,,,0,300", "bridge,gate,r,,,,0,", "bridge,gate,,,,t,0,"]) {
        await assert.rejects(load(row), /does not model transfers.txt rules/, row);
      }
    } finally {
      rmSync(feed, { recursive: true, force: true });
    }
  });

  test("reads several feeds as one city and refuses a shared ID", async () => {
    const other = mkdtempSync(join(tmpdir(), "search-oracle-"));
    const write = (prefix) => {
      const p = (id) => prefix + id;
      const files = {
        "stops.txt": `stop_id,stop_name,stop_lat,stop_lon\n${p("a")},A,54.7,25.2\n${p("b")},B,54.71,25.21\n`,
        "routes.txt": `route_id,route_short_name,route_type\n${p("r")},1,3\n`,
        "trips.txt": `route_id,service_id,trip_id\n${p("r")},${p("s")},${p("t")}\n`,
        "stop_times.txt": `trip_id,arrival_time,departure_time,stop_id,stop_sequence\n${p("t")},08:00:00,08:00:00,${p("a")},1\n${p("t")},08:05:00,08:05:00,${p("b")},2\n`,
        "calendar_dates.txt": `service_id,date,exception_type\n${p("s")},20261222,1\n`,
      };
      for (const [name, text] of Object.entries(files)) writeFileSync(join(other, name), text);
    };
    try {
      write("metro:");
      const alone = await loadGtfs(dir, TIMEZONE);
      const both = await loadGtfs([dir, other], TIMEZONE);
      assert.equal(both.stops.size, alone.stops.size + 2);
      assert.equal(both.trips.size, alone.trips.size + 1);
      assert.equal(both.trips.get("metro:t").rows.length, 2);
      assert.equal(both.active("metro:s", "20261222"), true);
      await assert.rejects(loadGtfs([other, other], TIMEZONE), /stop metro:a is listed twice/);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  test("counts service time from noon minus 12 hours across clock changes", () => {
    assert.equal(serviceOrigin("20261222", TIMEZONE), Date.UTC(2026, 11, 21, 22) / 1000);
    // 23-hour and 25-hour days: the origin is not local midnight.
    assert.equal(serviceOrigin("20270328", TIMEZONE), Date.UTC(2027, 2, 27, 21) / 1000);
    assert.equal(serviceOrigin("20271031", TIMEZONE), Date.UTC(2027, 9, 30, 22) / 1000);
  });
});

describe("what the oracle expects of a rider's day", () => {
  const cases = [
    ["gets off before the loop and walks", trip("bridge", "gate", "20261222", at(8)), [[at(8, 10), 0]]],
    ["stays on when the loop's far stop is the destination", trip("bridge", "station", "20261222", at(8)), [[at(8, 9), 0]]],
    ["keeps the direct ride beside the quicker change", trip("university", "outlet", "20261222", at(8)), [[at(8, 16), 1], [at(8, 32), 0]]],
    ["refuses a one-minute change", trip("university", "lake", "20261222", at(8)), [[at(8, 25), 1]]],
    ["takes the one-minute change when the rider allows it", trip("university", "lake", "20261222", at(8), { minTransferSecs: 60 }), [[at(8, 15), 1]]],
    ["counts no transfer when the vehicle continues as another line", trip("fort", "airport", "20261222", at(8)), [[at(8, 40), 0]]],
    ["does not board where only alighting is allowed", trip("station", "university", "20261222", at(8, 40)), [[at(9, 10), 0]]],
    ["finds last night's service after midnight", trip("station", "lake", "20261226", at(0, 5)), [[at(0, 35), 0]]],
    ["runs the holiday timetable on Christmas Day", trip("fort", "airport", "20261225", at(8)), []],
  ];
  for (const [name, query, expected] of cases) {
    test(name, () => {
      assert.deepEqual(oracle.search(query), expected);
      assert.deepEqual(compareForward(oracle, plan, query).problems, []);
    });
  }
});

describe("repeating trips and transfer rules", () => {
  /** `in` reaches b at 8:10. Beside it stop c, a walk away, and stop d, with no known walk. */
  const city = async (files, walk = 90, dates = null) => {
    const feed = mkdtempSync(join(tmpdir(), "search-oracle-"));
    const rides = { in: ["a 08:00", "b 08:10"], same: ["b 08:11", "z 08:20"], near: ["c 08:12", "z 08:21"], far: ["d 08:13", "z 08:22"] };
    const time = (t) => `${t}:00,${t}:00`;
    const all = {
      "stops.txt": `stop_id,stop_name,stop_lat,stop_lon\n${[..."abcdz"].map((id, i) => `${id},${id},54.7${i},25.2`).join("\n")}\n`,
      "routes.txt": "route_id,route_short_name,route_type\nr,1,3\n",
      "trips.txt": `route_id,service_id,trip_id\n${Object.keys(rides).map((id) => `r,s,${id}`).join("\n")}\n`,
      "stop_times.txt": `trip_id,stop_id,arrival_time,departure_time,stop_sequence\n${Object.entries(rides)
        .flatMap(([id, rows]) => rows.map((row, i) => `${id},${row.split(" ")[0]},${time(row.split(" ")[1])},${i}`)).join("\n")}\n`,
      "calendar_dates.txt": "service_id,date,exception_type\ns,20261222,1\n",
      ...files,
    };
    try {
      for (const [name, text] of Object.entries(all)) writeFileSync(join(feed, name), text);
      return new Oracle(await loadGtfs(feed, TIMEZONE, dates), new Map([["b", [{ to: "c", secs: walk }]]]));
    } finally {
      rmSync(feed, { recursive: true, force: true });
    }
  };
  const rules = (...rows) => ({ "transfers.txt": `from_stop_id,to_stop_id,from_trip_id,to_trip_id,transfer_type,min_transfer_time\n${rows.join("\n")}\n` });
  const windows = (...rows) => ({ "frequencies.txt": `trip_id,start_time,end_time,headway_secs,exact_times\n${rows.join("\n")}\n` });
  const toZ = (extra) => trip("a", "z", "20261222", at(8), extra);
  const ride = (tripId, fromStopId, toStopId, departSecs, arriveSecs, extra) =>
    ({ type: "transit", tripId, routeId: "r", fromStopId, toStopId, departSecs, arriveSecs, ...extra });
  const first = ride("in", "a", "b", at(8), at(8, 10));

  test("reads the rows of a trip in any order, and leaves out trips of other dates", async () => {
    const files = { "stop_times.txt": "trip_id,stop_id,arrival_time,departure_time,stop_sequence\n"
      + "in,z,08:20:00,08:20:00,20\nsame,b,09:00:00,09:00:00,1\nin,a,08:00:00,08:00:00,3\nsame,z,09:10:00,09:10:00,2\nin,b,08:10:00,08:11:00,10\n" };
    const { feed } = await city(files);
    assert.deepEqual(feed.trips.get("in").rows.map((r) => [r.stop, r.arr, r.dep]),
      [["a", at(8), at(8)], ["b", at(8, 10), at(8, 11)], ["z", at(8, 20), at(8, 20)]]);
    assert.equal(feed.trips.get("near").count, 0);
    const other = { ...files, "calendar_dates.txt": "service_id,date,exception_type\ns,20261222,1\nlater,20270222,1\n",
      "trips.txt": "route_id,service_id,trip_id\nr,s,in\nr,later,same\n" };
    assert.deepEqual([...(await city(other, 90, ["20261222"])).feed.trips.keys()], ["in"]);
    await assert.rejects(city({ ...other, "trips.txt": "route_id,service_id,trip_id\nr,s,in\n" }, 90, ["20261222"]), /unknown trip same/);
  });

  test("a trip waits for the one before it, but not for the walk", async () => {
    assert.deepEqual((await city({})).search(toZ()), [[at(8, 21), 1]]);
    const waiting = await city(rules("b,b,in,same,1,"));
    assert.deepEqual(waiting.search(toZ({ minTransferSecs: 300 })), [[at(8, 20), 1]]);
    const change = { transfers: 1, legs: [first, ride("same", "b", "z", at(8, 11), at(8, 20))] };
    assert.deepEqual(waiting.check(toZ(), change), []);
    assert.match((await city({})).check(toZ(), change).join(), /change needs 120 s, has 60 s/);
    assert.deepEqual((await city(rules("b,c,in,near,1,"))).search(toZ({ minTransferSecs: 300 })), [[at(8, 21), 1]]);
    assert.deepEqual((await city(rules("b,c,in,near,1,"), 150)).search(toZ({ minTransferSecs: 300 })), []);
    assert.deepEqual(waiting.arriveBy(toZ({ minTransferSecs: 300 }), at(7), at(9)),
      { latestDeparture: at(8), fastest: at(0, 20), transfers: 1, transfersDeparture: at(8), walking: 0, closest: at(8, 20) });
  });

  test("a vehicle that leaves in the second another arrives can be caught when it waits", async () => {
    const files = rules("b,b,in,same,1,");
    // `same` sorts first and leaves at 8:10, the second `in` arrives after a hop without duration.
    const oracle = await city({ ...files, "stop_times.txt": "trip_id,stop_id,arrival_time,departure_time,stop_sequence\n"
      + "same,b,08:10:00,08:10:00,0\nsame,z,08:20:00,08:20:00,1\n"
      + "in,a,08:00:00,08:00:00,0\nin,d,08:10:00,08:10:00,1\nin,b,08:10:00,08:10:00,2\n",
      "trips.txt": "route_id,service_id,trip_id\nr,s,same\nr,s,in\n" });
    assert.deepEqual(oracle.search(toZ()), [[at(8, 20), 1]]);
    assert.equal(oracle.arriveBy(toZ(), at(7), at(9)).closest, at(8, 20));
  });

  test("a late ride does not break a change to a trip that waits", async () => {
    const change = { transfers: 1, legs: [first, ride("same", "b", "z", at(8, 11), at(8, 20))] };
    const late = new Map([["in", { delaySeconds: 60, cancelled: false }]]);
    const missed = (oracle) => liveJourney(toZ(), change, late, 0, (from, to, walk) => oracle.need(from, to, walk)).missed;
    assert.deepEqual([missed(await city({})), missed(await city(rules("b,b,in,same,1,")))], [true, false]);
  });

  test("a rider is not aboard before the stop where they got on", async () => {
    // Everything but the ends happens at 8:10: `same` passes d before the rider can board it at b.
    const oracle = await city({ ...rules("b,b,in,same,1,"), "stop_times.txt": "trip_id,stop_id,arrival_time,departure_time,stop_sequence\n"
      + "same,z,08:10:00,08:10:00,0\nsame,d,08:10:00,08:10:00,1\nsame,b,08:10:00,08:10:00,2\nsame,c,08:20:00,08:20:00,3\n"
      + "in,a,08:00:00,08:00:00,0\nin,z,08:10:00,08:10:00,1\nin,b,08:10:00,08:10:00,2\n",
      "trips.txt": "route_id,service_id,trip_id\nr,s,in\nr,s,same\n" });
    const toD = trip("a", "d", "20261222", at(8));
    assert.deepEqual(oracle.search(toD), []);
    assert.equal(oracle.arriveBy(toD, at(7), at(9)), null);
    assert.equal(oracle.scanWindow(toD, at(7), at(9)).closest, -Infinity);
  });

  test("a stop pair's own minimum replaces the rider's", async () => {
    assert.deepEqual((await city(rules("b,b,,,2,60"))).search(toZ()), [[at(8, 20), 1]]);
    assert.deepEqual((await city(rules("b,c,,,2,180"))).search(toZ()), []);
    // The walk still has to fit: 90 s at 1.25 m/s.
    assert.deepEqual((await city(rules("b,c,,,2,30"))).search(toZ({ minTransferSecs: 600 })), [[at(8, 21), 1]]);
    assert.deepEqual((await city(rules("b,c,,,2,30"), 150)).search(toZ()), []);
    // Without a walk in the table the rule makes the change possible, but is no way to the destination.
    const far = await city(rules("b,d,,,2,180"), 150);
    assert.deepEqual(far.search(toZ()), [[at(8, 22), 1]]);
    assert.deepEqual(far.search(trip("a", "d", "20261222", at(8))), []);
    const walk = (secs) => ({ transfers: 1, legs: [first, { type: "walk", fromStopId: "b", toStopId: "d", departSecs: at(8, 10), arriveSecs: at(8, 10) + secs },
      ride("far", "d", "z", at(8, 13), at(8, 22))] });
    assert.deepEqual(far.check(toZ(), walk(180)), []);
    assert.match(far.check(toZ(), walk(60)).join(), /the change takes 180 s, shown 60 s/);
  });

  test("a repeating trip runs at every start of its windows, not at its own stop times", async () => {
    const oracle = await city(windows("in,09:00:00,09:20:00,600,0", "in,10:00:00,10:05:00,300,1"));
    const leave = (hour, minute) => oracle.search(trip("a", "b", "20261222", at(hour, minute)));
    assert.deepEqual([leave(8, 0), leave(9, 1), leave(9, 11), leave(10, 1)],
      [[[at(9, 10), 0]], [[at(9, 20), 0]], [[at(10, 10), 0]], []]);
    const seen = (from, approximate) => oracle.check(trip("a", "b", "20261222", at(8)),
      { transfers: 0, legs: [ride("in", "a", "b", from, from + 600, approximate ? { approximate } : {})] }).join();
    assert.deepEqual([seen(at(9, 10), true), seen(at(10), false)], ["", ""]);
    assert.match(seen(at(9, 10), false), /does not say that the times are approximate/);
    assert.match(seen(at(10), true), /wrongly says that the times are approximate/);
    assert.match(seen(at(9, 20), true), /does not run/);
  });

  test("a stop without wheelchair boarding can be passed on foot, not used", async () => {
    const stops = (closed) => ({ "stops.txt": `stop_id,stop_name,stop_lat,stop_lon,wheelchair_boarding\n${[..."abcdz"].map((id) => `${id},${id},54.7,25.2,${id === closed ? 2 : 1}`).join("\n")}\n` });
    const toC = trip("a", "c", "20261222", at(8), { wheelchair: true });
    assert.deepEqual((await city(stops("c"))).search(toC), [[at(8, 11) + 30, 0]]);
    assert.deepEqual((await city(stops("b"))).search(toC), []);
    assert.match((await city(stops("b"))).check(trip("a", "b", "20261222", at(8), { wheelchair: true }), { transfers: 0, legs: [first] }).join(), /no wheelchair boarding at b/);
  });
});

/** Service days that differ: ordinary, eve and day of a holiday, weekend, both clock changes. */
const DATES = ["20261222", "20261225", "20261226", "20261227", "20270327", "20270328", "20271030", "20271031"];
const RIDERS = [{}, { walkSpeedMps: 0.8, minTransferSecs: 300 }, { minTransferSecs: 0 }, { maxRounds: 1 }, { maxRounds: 2, walkSpeedMps: 1.6 }];

test("the leave-now engine matches for every pair of stops, all day", (t) => {
  const stops = Object.keys(STOPS);
  let compared = 0;
  let journeys = 0;
  for (const [d, date] of DATES.entries()) {
    for (const from of stops) for (const to of stops) {
      if (from === to) continue;
      // An odd step lands on, just before and just after departures.
      for (let secs = 0; secs < 86_400; secs += 4_337) {
        const query = trip(from, to, date, secs, RIDERS[(compared + d) % RIDERS.length]);
        const result = compareForward(oracle, plan, query);
        assert.deepEqual(result.problems, [], JSON.stringify(query));
        compared++;
        journeys += result.answers;
      }
    }
  }
  t.diagnostic(`${compared} searches, ${journeys} journeys`);
  assert.ok(journeys > compared / 3, "many searches should find a journey");
});

describe("the comparison notices a wrong engine", () => {
  const query = trip("university", "lake", "20261222", at(8));
  const broken = (change) => compareForward(oracle, (q) => change(plan(q), q), query).problems;
  test("an impossible change", () => {
    assert.match(broken((_, q) => plan({ ...q, minTransferSecs: 60 })).join(), /change needs 120 s, has 60 s/);
  });
  test("a missing journey", () => assert.match(broken(() => []).join(), /found \[\], expected/));
  test("a later journey than the best one", () => {
    assert.match(broken((_, q) => plan({ ...q, departureSecs: at(8, 1) })).join(), /expected/);
  });
  test("a shifted departure", () => {
    assert.match(broken((js) => { js[0].legs[0].departSecs -= 60; return js; }).join(), /does not run/);
  });
  test("a wrong transfer count", () => {
    assert.match(broken((js) => { js[0].transfers = 0; return js; }).join(), /says 0 transfers, takes 1/);
  });
  test("boarding where only alighting is allowed", () => {
    const query = trip("station", "university", "20261222", at(8, 40));
    const wrong = [{ transfers: 0, legs: [{ type: "transit", tripId: "88-weekday-510", routeId: "88", fromStopId: "station",
      toStopId: "university", departSecs: at(8, 45), arriveSecs: at(8, 54) }] }];
    assert.match(compareForward(oracle, () => wrong, query).problems.join(), /no boarding at station/);
    assert.equal(arrival(query, wrong[0]), at(8, 54));
  });
});

/** The frontend's build tool loads the app's overlay. */
const installed = existsSync(new URL("../../packages/frontend/node_modules/vite", import.meta.url));
describe("live times", { skip: !installed && "install the frontend dependencies" }, () => {
  let overlay;
  before(async () => { overlay = await liveOverlay(bundle); });

  test("matches for every pair of stops", (t) => {
    const stops = Object.keys(STOPS);
    const seen = { offered: 0, withdrawn: 0, missed: 0, cancelled: 0 };
    let n = 0;
    for (const date of DATES) for (const from of stops) for (const to of stops) {
      if (from === to) continue;
      for (let secs = 0; secs < 86_400; secs += 8_674) {
        const query = trip(from, to, date, secs, RIDERS[n % RIDERS.length]);
        const counting = (...args) => {
          const live = overlay(...args);
          seen[!live ? "withdrawn" : live.timingUnreliable ? "missed" : live.cancelled ? "cancelled" : "offered"]++;
          return live;
        };
        const { problems } = compareLive(oracle, plan, counting, query, (js, now) => randomUpdates(js, n, now));
        assert.deepEqual(problems, [], JSON.stringify({ query, n }));
        n++;
      }
    }
    t.diagnostic(`${n} searches, ${JSON.stringify(seen)}`);
    for (const [kind, count] of Object.entries(seen)) assert.ok(count > 20, `too few ${kind} journeys`);
  });

  test("an outdated delay is ignored, an outdated withdrawal is not", () => {
    const query = trip("bridge", "gate", "20261222", at(8));
    const [journey] = plan(query);
    const update = { delaySeconds: 60, cancelled: false, receivedAt: 0 };
    const live = (u, now) => liveJourney(query, journey, new Map([[journey.legs[0].tripId, u]]), now)?.arrival;
    assert.deepEqual([live(update, FRESH_MS - 1), live(update, FRESH_MS), live({ ...update, deleted: true }, FRESH_MS)],
      [at(8, 11), at(8, 10), undefined]);
  });

  test("notices a walk that does not move with the late ride before it", () => {
    const query = trip("bridge", "gate", "20261222", at(8));
    const late = (js) => new Map([[js[0].legs[0].tripId, { delaySeconds: 60, cancelled: false }]]);
    const wrong = (q, journey, ...rest) => {
      const live = overlay(q, journey, ...rest);
      return { ...live, legs: live.legs.map((l, i) => (l.type === "walk" ? journey.legs[i] : l)) };
    };
    assert.deepEqual(compareLive(oracle, plan, overlay, query, late).problems, []);
    assert.match(compareLive(oracle, plan, wrong, query, late).problems.join(), /shows .* expected/);
  });
});

describe("a published live feed", () => {
  const varint = (n) => { const out = []; let v = BigInt.asUintN(64, BigInt(n)); do { out.push(Number(v & 127n) | (v > 127n ? 128 : 0)); v >>= 7n; } while (v); return out; };
  const num = (field, n) => [...varint(field * 8), ...varint(n)];
  const bytes = (field, body) => { const b = typeof body === "string" ? [...Buffer.from(body)] : body; return [...varint(field * 8 + 2), ...varint(b.length), ...b]; };
  /** One stop: what it does (1 skipped, 2 no data), and its departure's delay or time. */
  const stop = ({ kind = 0, delay, time, id }) => bytes(2, [...(id ? bytes(4, id) : []), ...bytes(3, [...(delay === undefined ? [] : num(1, delay)), ...(time === undefined ? [] : num(2, time))]), ...num(5, kind)]);
  const entity = (id, { kind = 0, stops = [], own }) => bytes(2, [...bytes(1, id), ...bytes(3, [
    ...bytes(1, [...bytes(1, id), ...num(4, kind)]), ...stops.flatMap(stop), ...(own === undefined ? [] : num(5, own))])]);
  const feed = Uint8Array.from([...bytes(1, [...bytes(1, "2.0"), ...num(3, 1_800_000_000)]),
    ...entity("late", { stops: [{ delay: 60 }, { delay: 2692 }, { kind: 2 }] }), ...entity("early", { stops: [{ delay: -90 }] }),
    ...entity("own", { own: 45, stops: [{ kind: 2 }] }), ...entity("cancelled", { kind: 3 }), ...entity("skipped", { stops: [{ kind: 1 }, { kind: 1 }] }),
    ...entity("withdrawn", { kind: 7 }), ...entity("timed", { stops: [{ time: 1_800_000_060, id: "gate" }] })]);

  test("reads delays, cancellations and withdrawals", () => {
    const { timestamp, updates, times } = readTripUpdates(feed);
    assert.equal(timestamp, 1_800_000_000);
    assert.deepEqual([...updates].map(([id, u]) => [id, u.delaySeconds, u.cancelled, u.deleted]), [
      ["late", 2692, false, false], ["early", -90, false, false], ["own", 45, false, false], ["cancelled", 0, true, false],
      ["skipped", 0, true, false], ["withdrawn", 0, false, true], ["timed", 0, false, false]]);
    assert.deepEqual([...times], [["timed", { stop: "gate", time: 1_800_000_060, date: "" }]]);
    assert.throws(() => readTripUpdates(feed.subarray(0, -1)), /truncated feed/);
  });

  test("turns clock times into delays from the published timetable", () => {
    const late = (rows, { date = "", time, active = () => true }) => {
      const published = { updates: new Map([["t", { delaySeconds: 7 }]]), times: new Map([["t", { stop: "gate", time, date }]]) };
      const unresolved = resolveTimes(published, { zone: "Europe/Vilnius", active: (_, d) => active(d),
        trips: new Map([["t", { service: "s", rows: rows.map(([stop, dep]) => ({ stop, dep })) }]]) });
      return unresolved.length ? "unresolved" : published.updates.get("t").delaySeconds;
    };
    const noon = serviceOrigin("20261222", "Europe/Vilnius") + at(12);
    assert.equal(late([["market", at(11)], ["gate", at(11, 58)]], { time: noon }), 120);
    // A loop passes the stop twice: the nearer visit counts.
    assert.equal(late([["gate", at(11)], ["gate", at(12, 1)]], { time: noon }), -60);
    // Yesterday's service day, still running after midnight.
    assert.equal(late([["gate", at(24, 10)]], { time: noon - at(11, 48), active: (d) => d === "20261221" }), 120);
    assert.equal(late([["gate", at(10, 59)]], { time: noon }), "unresolved");
    assert.equal(late([["gate", at(12)]], { time: noon, active: () => false }), "unresolved");
    assert.equal(late([["gate", at(12)]], { time: noon, date: "20261221" }), "unresolved");
  });

  test("notices an update that is changed, lost or made up on the way", () => {
    const published = readTripUpdates(feed);
    const trips = new Map([...published.updates.keys()].filter((id) => id !== "own").map((id) => [id, {}]));
    const held = new Map(published.updates);
    held.delete("own");
    assert.deepEqual(compareUpdates(published, held, trips), { problems: [], unknown: ["own"] });
    held.set("late", { ...held.get("late"), delaySeconds: 1800 });
    held.delete("cancelled");
    held.set("ghost", { delaySeconds: 5, cancelled: false });
    assert.deepEqual(compareUpdates(published, held, trips).problems, ["late: published 2692 s, app has 1800 s",
      "cancelled: published 0 s cancelled, app has nothing", "ghost: not published, app has 5 s"]);
  });

  test("the app keeps what a host serves", { skip: !installed && "install the frontend dependencies" }, async () => {
    const store = await liveStore(1_800_000_000_000);
    // delaySeconds is a zigzag sint32 on this wire.
    store.receive(Uint8Array.from([...bytes(1, "3G"), ...bytes(2, [...bytes(1, "late"), ...num(2, 2692 * 2)]),
      ...bytes(2, [...bytes(1, "withdrawn"), ...num(4, 1)]), ...num(3, 1_800_000_000_000)]));
    const held = store.updates();
    assert.equal(held.get("late").delaySeconds, 2692);
    assert.equal(held.get("late").receivedAt, 1_800_000_000_000);
    assert.equal(held.get("withdrawn").deleted, true);
  });
});

describe("arrive by", { skip: !existsSync(DEFAULT_ARRIVE_BY) && "build it with scripts/build-pt-wasm-arrive-by.mjs" }, () => {
  let arriveBy;
  before(async () => { arriveBy = await arriveByEngine(bundle, transferTable()); });

  test("leaves as late as possible, and offers the direct ride", () => {
    const query = trip("university", "outlet", "20261222", 0);
    const best = oracle.arriveBy(query, at(5), at(9));
    assert.deepEqual(best, { latestDeparture: at(8, 40), fastest: at(0, 16), transfers: 0, transfersDeparture: at(8, 10), walking: 0, closest: at(8, 58) });
    assert.deepEqual(compareArriveBy(oracle, arriveBy, query, at(9)).problems, []);
  });

  test("matches for every pair of stops", (t) => {
    const stops = Object.keys(STOPS);
    let compared = 0;
    let found = 0;
    for (const date of DATES) for (const from of stops) for (const to of stops) {
      if (from === to) continue;
      const query = trip(from, to, date, 0, RIDERS[compared % RIDERS.length]);
      const result = compareArriveBy(oracle, arriveBy, query, (compared * 4_337) % at(26));
      assert.equal(result.failure, undefined, JSON.stringify({ query, failure: result.failure }));
      assert.deepEqual(result.problems, [], JSON.stringify(query));
      compared++;
      found += result.answers;
    }
    t.diagnostic(`${compared} searches, ${found} with journeys`);
    assert.ok(found > compared / 4);
  });

  test("a deadline just after midnight reaches back into the evening before", () => {
    // The last line 7 leaves at 23:50 on Tuesday; the deadline is on Wednesday.
    const query = trip("bridge", "station", "20261223", 0);
    assert.equal(oracle.arriveBy(query, at(-3), at(1)).latestDeparture, -at(0, 10));
    assert.deepEqual(compareArriveBy(oracle, arriveBy, query, at(1)).problems, []);
  });

  test("notices a ride that does not run", () => {
    const query = trip("university", "outlet", "20261222", 0);
    const wrong = (...args) => {
      const winners = structuredClone(arriveBy(...args));
      winners.fastest.rides[0].witness.boardSecs += 60;
      return winners;
    };
    assert.match(compareArriveBy(oracle, wrong, query, at(9)).problems.join(), /fastest: leg 0: .* does not run/);
  });

  test("notices a winner that leaves too early", () => {
    const query = trip("university", "outlet", "20261222", 0);
    const early = (q, start, deadline) => arriveBy(q, start - 1800, deadline - 1800);
    assert.match(compareArriveBy(oracle, early, query, at(9)).problems.join(), /latest departure/);
  });
});
