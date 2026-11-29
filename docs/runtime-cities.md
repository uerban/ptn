# City discovery and device downloads

The backend deployment owns its configured city catalog. The same frontend
archive discovers it at `/api/cities`; new cities do not require a web rebuild.
Catalog membership is independent of temporary backend readiness or health.

## Host catalog

Serve JSON with `Content-Type: application/json` and `Cache-Control: no-cache`:

```json
{
  "schemaVersion": 2,
  "cities": [{
    "id": "riga",
    "name": "Riga",
    "tz": "Europe/Riga",
    "center": {"lat": 56.9496, "lon": 24.1052},
    "bbox": {"minLat": 56.8, "minLon": 23.9, "maxLat": 57.1, "maxLon": 24.4}
  }]
}
```

Every city needs a unique lowercase URL-safe ID, name, IANA timezone, center
and geographic bounds appropriate to its served data. The timezone must match
the feed. The host must route `/api/<id>/` and install transit and OSM data.
Declaring a city does not install data or prove a server is healthy.

The native host publishes `public-config/cities.json` and a city-specific
Caddyfile from its configuration. Its `cityMetadata` accepts explicit names,
center and bounds; `city-presets.json` is an optional onboarding input. The
same presets serve local development. They do not restrict production cities.
Multi-city deployment generators can call `catalog.publish_catalog` with all
accepted city configurations. Keep internal addresses, keys and feed
credentials outside the public descriptor.

Optional public metadata includes `countryCode` (ISO 3166-1 alpha-2, shown
next to the city name during setup), `transitSources`, `routeGroups`,
`routeNetworks`, `defaultExcludedModes`, `poiFetchMode`, `poiCityIds` and `sharedMobility`.
These are explicitly validated by the client. Schema-2 cities do not inherit
hidden behavior based on a compiled city ID. GBFS requests still require the
user's explicit opt-in. POI mode accepts `eager-bundle`, `lazy-tile` and
`server-side`; `poiCityIds` describes constituent artifact areas.

## Route filters

Search offers route filters from the GTFS networks in a city's feed. A transport
mode gets filter chips when its routes belong to at least two groups. Routes
without a network join a fallback chip named after the mode. Feeds publish
networks through `networks.txt` with `route_networks.txt`, or through
`routes.network_id`.

`routeNetworks` is optional and only changes how a network is presented:

```json
{
  "routeNetworks": [
    {
      "networkId": "minibus",
      "id": "minibus",
      "label": "Minibus",
      "labelKey": "settings.mode_minibus",
      "order": 2,
      "defaultExcluded": false
    }
  ]
}
```

Only `networkId` is required. `id` keeps stored rider choices stable, and
`defaultExcluded` starts the network switched off until a rider enables it. A
chip label uses `labelKey`, then `label`, then the feed's `network_name`, then
the network ID. `routeGroups` still applies to bundles without network data.
Plans with an active route filter run on the device.

## POI corpora

City discovery does not create POI data. A deployment must build, validate and
install each advertised corpus separately. Native validation accepts a corpus
whose ID matches its configured deployment city; Tricity retains its explicit
Gdańsk/Gdynia/Sopot mapping. Unknown cities do not inherit another city's data.

There is no corpus-count ceiling. Manifest and artifact byte limits still apply.
Decoded bytes for active tiled corpora, charged with a conservative memory
overhead factor, must fit the operator's configured budget
(`--poi-city-entries-cache-max-bytes`, or
`PT_SERVE_POI_CITY_ENTRIES_CACHE_MAX_BYTES` for the native server; the Node server
uses `POI_CITY_ENTRIES_CACHE_MAX_BYTES`). Whole-city eager corpora do not require
retained server-side decoded entries. The RSS guard reserves that budget plus
bounded metadata and in-flight decode/reference headroom. Namespace replacement
drops old cached ownership; invalid or over-budget updates retain the prior release.
New artifacts still require a compatible published native release and signed validation.

## Frontend exposure policy

The host's `/deployment-config.js` loads before the app. To show every city:

```js
globalThis.__PTN_DEPLOYMENT__ = {cities: "all"};
```

To expose a subset:

```js
globalThis.__PTN_DEPLOYMENT__ = {cities: ["riga", "tallinn"]};
```

Subset IDs must exist in the catalog. Empty, duplicate or unknown IDs fail
validation. This controls UI exposure; enforce API access restrictions in the
server/proxy separately. Serve this script with `Cache-Control: no-cache`.
There is no deployment-level default city.

## First launch

The frontend loads and validates discovery before starting transit services.
First launch opens a short setup: a keyboard-accessible city list (with a
filter for long catalogs and a suggestion from the device's time zone), then a
choice of privacy preset and start mode. Location lookup starts only after the
user presses **Use my location**; the fix stays on the device and only narrows
the list. One unambiguous covered city can be selected from it; overlapping or
uncovered regions leave the user in control. A previous valid user selection
is restored on return. No network service beyond discovery and the chosen
city's timetable is contacted until setup is complete.

## Offline use and device management

A cached catalog is metadata, not an offline city. It lets the app describe
known coverage during an outage. Unprepared cities are disabled offline and
labelled **Connect to download**; they are never presented as usable downloads. A discovery outage alone does not disable cities: the picker shows cached metadata
and allows connection attempts when the device is online. A complete current live cache
may also be opened offline and is labelled **Cached**, separately from explicit
**Downloaded** packages; only the latter survive a city switch.

While online, **Settings → Cities on this device** lets the user open and download or
update any exposed city and remove saved downloads. Each retained city also has an
**Open** action that restores its timetable without a network update, including
while offline. Opening a download does not change its download date. Downloading explicitly
requires a network-validated timetable, initializes the planner and requires declared walking
transfer bytes before saving a package. Failed updates retain the previous package and its date
and report the failure; offline fallback is not counted as a successful update. Packages retain PTB, canonical bundle
and display tables independently of the live city cache, so switching cities
does not remove explicit downloads. Only the chosen package is restored into
the active tables when offline or when the host is unreachable. Transfer bytes
are content-addressed and SHA-256 checked, including cache reads.

The manager shows the download date and an approximate package size. Downloads
can become stale or be evicted by the browser. These are timetable packages:
additional schedule tiles and policy-permitted places can be warmed using
**Prepare for offline**. That operation can be partial or budget-limited.
Live updates and server-only place search still need a connection. A package
does not promise every map, address or schedule detail is installed.

## Service notices

A generation may carry `service-notices.json`: editor-approved special
services such as a free Christmas bus, a choir singing on one vehicle or a
free-transport evening. The producer builds it from `--notices`
(`notices/<city>.json` in the feed catalog), converts local times to UTC
windows with the city zone, and adds the file's hash to the publication
inputs, so a notices-only change publishes a new generation. Nothing is
derived from the feed itself; a route never gets a notice unless an editor
approved one.

Notices are served by `pt-serve` only, at `GET /api/<city>/notices/fetch`
(strong ETag, `If-None-Match` answers `304`, optional gzip). The
`raptor-bundle` response advertises them with `X-PT-Notices-Artifact-Url`,
`-Hash` and `-Size`; the headers are absent when the generation has none.
Reverse proxies that allowlist API paths must include `notices/fetch` (see
`examples/native/Caddyfile`).

The app fetches the file only when the advertised hash changes, checks size
and SHA-256, and keeps it with the city so badges work offline. A missing
header clears the stored notices. Matching uses the scheduled boarding time
against half-open windows: a route notice marks legs and departures of its
routes, a city notice marks every transit leg, and a trip-level notice marks
only the trips whose first-stop departure matches a listed start. Active
notices also appear in a "Special lines this season" row on the home screen
that opens to the list with the trips to catch and ends with a link to City
updates. Its close button hides the notices shown at that moment on this
device (`ptn-hidden-notices`); the row returns when a notice starts that was
not hidden. Each entry says what it
covers against the loaded lines: "All lines" for a city notice, "All buses"
or "All buses except …" when that is shorter, else a button per line (six,
then "+N more") that opens the line on the map. A line with a running route
notice carries its label in the line view, on `/line/:id` and on its stop
popup card. The home row has in-app actions only; the operator's
page is linked from City updates. An optional reminder asks for notification
permission only when tapped, is hidden where notifications are unsupported,
and is scheduled on the device; there is no server push.

**City updates** (`/updates`, from the top of Settings) lists the active
city's notices and, when the rider has turned service alerts on, its live
alerts, in three groups: Now (disruptions first, then the rest, newest
first), Upcoming, and Earlier. Earlier holds only what this device has shown,
kept on the device for 30 days after it ended (`ptn-city-updates-seen`,
operator text only, cleared with downloaded data); a fresh install starts
empty and no server keeps a history. Each item says what it covers as above
(alerts too: an agency-wide or mode-wide alert reads "All lines" or "All
buses"), offers the line on the map or its `/line/:id` page, the stops an
alert names, the trips to catch, and then the operator's page. With alerts
off, one row offers to turn them on. Settings shows the entry only when the
city has notices, an alerts source or updates this device has shown.

A line's page (`/line/:id`) shows, for the direction shown, the first and last
departure of today's service day from its first stop and the next few, read
from the loaded timetable (live delays not applied). After the day's last
departure the next ones come from the next day the line runs, named by
weekday; it is not a full timetable.

## Deployment requirements

Production deployments must publish the backend catalog at `/api/cities` and a
separate frontend exposure policy. The frontend discovers city definitions from
the backend catalog. The catalog, readiness and routing-bundle endpoints bypass
service-worker response caching; their loaders own validation and offline
fallback. Development builds may use presets without a discovery endpoint.
