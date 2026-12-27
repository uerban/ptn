# Search oracle

Checks the browser search engines against a second, deliberately simple planner
that reads the published GTFS files itself. The two share no code, so a
difference is a bug in one of them.

The production engine is a round-based label search with dominance rules, target
cutoffs and merged boardings. The oracle (`oracle.mjs`) walks every departure of
the next 48 hours once, in time order. It is much slower, and short enough to
check by eye.

## What is compared

| Search | Compared with the oracle |
| --- | --- |
| Leave now | Every best (arrival, transfers) pair, no more and no fewer |
| Arrive by | Latest departure, shortest journey, fewest transfers and its latest departure, least walking, and closest arrival when the engine has it |
| Live times | What the app shows for a leave-now journey once its trips run late, early, are cancelled or are withdrawn |

Every leg of every journey is also replayed against the published rows: the trip
runs that service day, boarding and alighting are allowed, each change leaves
enough time, each walk is in the walking table, and the vehicle really does
continue as the next trip when the rider is told to stay seated.

Arrive by runs through the app's own `ArriveByWorkerOwner` with the stages the
app requests. Not covered: address and stop search, and walking directions on the
street graph.

Feeds may also use these two files:

- `frequencies.txt`: a listed trip leaves at every start time of its windows, and
  its times must be shown as approximate unless `exact_times` is 1.
- `transfers.txt`: a type 2 rule between two stops replaces the rider's minimum
  transfer time there. A type 1 rule between two trips means the later one
  waits, so only the walk counts. Rows that only recommend a transfer point
  (type 0, no minimum time, no trip or route) are ignored.

The loader refuses every other transfer rule, rules for a whole station, stop
times left blank, and a `stop_times.txt` over 512 MB. Paris has both of the last two.

A stop without wheelchair boarding is no place to get on or off, but a
wheelchair rider may pass it on foot. The arrive-by engine does not pass such a
stop, so its closest arrival can differ there.

For live times the tool invents updates for the trips of each journey and
applies these rules (`live.mjs`):

- A ride moves by its delay. A walk starts when the ride before it arrives.
- A change needs the minimum transfer time, or the walk if longer. The feed's
  own rules replace that minimum as above. Staying seated needs none. A missed change is flagged and shows the timetable.
- A journey is not offered when its first vehicle leaves before the rider can
  reach the stop, or when one of its trips was withdrawn.
- A cancelled trip is flagged.
- An update 120 seconds old or older is ignored, except a withdrawal.

This checks the journeys the timetable search found. It does not look for a
journey that exists only because of a delay; the app does not search for those.
The feed's own decoding and matching of trips are covered by the next check.

## Run it

The committed scenario city takes a few seconds:

```sh
node --test tools/search-oracle/oracle.test.mjs
```

It needs `crates/pt-wasm/pkg-web`. The live-time cases need
installed frontend dependencies (or `live-app.mjs`, which a release brings and
`build-live-app.mjs` makes), the arrive-by cases also
`crates/pt-wasm/pkg-web-arrive-by`; each is skipped without them. The same tests
break the engine's answers on purpose and require the comparison to notice.

For a real city, give the feed, the bundle built from exactly that feed, and the
walking table served with it. Repeat `--gtfs` for a city with several feeds, as
`gtfs.py` prepares them: every ID starts with its source, so none is shared.

```sh
node tools/search-oracle/run.mjs --gtfs feed.zip --bundle bundle.ptb \
  --transfers transfers.bin --timezone Europe/Vilnius --first-day 20261116 \
  --day christmas=20261225 --forward 2000 --arrive-by 200 --realtime 2000 --out report.json
```

`run.mjs --gtfs feed.zip --can-read` only answers whether the oracle can read a
feed, without a bundle; it exits 1 and names the reason when it cannot.

Searches run door to door between random street positions, cycling through five
riders (default, hurried, slow, wheelchair, short walks), six times of day and
every named service day. `--seed` repeats a run, and each difference is printed
with its number. The command exits 1 when any answer differs. A search that the
engine gives up on at its work limit is listed and counted as refused, not as a
difference; so far only closest arrival does this, on some cross-city trips.

`--minutes 30` stops starting searches after that time and reports how many it
made. One job takes about 0.7 GB for Warsaw and 1.1 GB for Oslo, much of it the engine
itself; every further job (`--jobs`) takes as much again.

Times in the report are for a loaded machine running many searches at once. Do
not quote them as search latency. Keep feeds and reports out of the repository
unless their licence allows it.

## Check a real live feed

`feed.mjs` follows real live times from the operator to the screen. It decodes a
recorded GTFS-Realtime feed itself, asks a running PTN host for every route,
passes the answers through the app's own decoder and store, and requires the
same delay, cancellation or withdrawal for every trip. Then it plans journeys
leaving within half an hour of the recording and judges what the app shows by
the operator's own numbers.

Record the feed, serve that file from any local web server, and set it as the
host's `tripUpdatesURL`; a moving feed would differ between the two readings.

```sh
node tools/search-oracle/feed.mjs --gtfs feed.zip --bundle bundle.ptb \
  --transfers transfers.bin --timezone Europe/Vilnius \
  --trip-updates trip_updates.pb --api http://127.0.0.1:9000/api/vilnius
```

Some feeds give a clock time instead of a delay. The check turns it into a delay
with the published timetable, as the host has to; a time more than an hour from
the trip's own is counted as unresolved and must be ignored. Trips missing from
the timetable are listed. Service alerts are not covered.

## The scenario city

`packages/frontend/e2e/fixtures/scenario-city.mjs` writes the small invented
timetable that both this test and `e2e/core/search-scenarios.spec.ts` use. After
changing it, run `packages/frontend/e2e/fixtures/regen-scenario-city.sh` and
commit the new `scenario-city.ptb`.
