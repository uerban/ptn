# One-city native host

This reference setup serves Vilnius with the PWA, local transit planning,
walking transfers, addresses, managed POIs, and GTFS realtime updates.
Use the matching binaries and web assets from one archive. See
[release platforms](../../docs/release-platforms.md) in the source repository
for the Linux and macOS matrix, and [validation](../VALIDATION.md) for checks
and limitations. `v0.1.0` provides Linux x86_64 only.

Runtime requirements: Python 3.9+, timezone data, a system CA bundle, Java 21+
for feed validation, and Caddy 2.11.7.
Building your own OSM catalog additionally needs Node 22.22+ and osmium-tool.
Rust, pnpm, node_modules, and a source checkout are not needed on a release host.
The third-party MOTIS/OTP adapter and other cities are outside this example.

## Obtain the installation

Choose an explicit release tag and an archive platform listed on that release
(replace `vX.Y.Z`). The example below uses Linux x86_64. Other platform names
are `linux-armv6-rpi1`, `linux-aarch64-rpi3`, `darwin-arm64`, and
`darwin-x86_64`:

```sh
VERSION=vX.Y.Z
PLATFORM=linux-x86_64
curl --fail --location --remote-name "https://github.com/uerban/ptn/releases/download/$VERSION/ptn-$PLATFORM.tar.gz"
curl --fail --location --remote-name "https://github.com/uerban/ptn/releases/download/$VERSION/ptn-$PLATFORM.tar.gz.sha256"
sha256sum --check "ptn-$PLATFORM.tar.gz.sha256"
tar -xzf "ptn-$PLATFORM.tar.gz"
cd "ptn-$PLATFORM"
sha256sum --check SHA256SUMS
```

On macOS, use `shasum -a 256 --check` in place of `sha256sum --check`.
To build an archive yourself, use the
[source build instructions](https://github.com/uerban/ptn#build).
The extracted archive has the same layout. Checksums
detect corruption; obtain the archive and checksum from the intended release.

## Prepare OSM data locally

On ARMv6 boards, prepare OSM data on a larger host, then copy the signed
repository and public trust configuration to the board. Node 22 is not an
ARMv6 runtime option. A small board may also lack enough memory for a full
city build; the archive's CPU compatibility does not establish a memory budget.

From the extracted archive, choose a separate private working directory:

```sh
node examples/native/prepare-osm.mjs "$PWD/../osm-build"
PT_ADDRESS_EXTRACT_SCRIPT="$PWD/builder/packages/backend/scripts/extract-addr-fixture.mjs" \
  node builder/packages/backend/src/poi/buildArtifacts.mjs "$PWD/../osm-build/builder.json"
```

The builder downloads the Lithuania extract over HTTPS, creates the city
walking graph, addresses and POIs, validates and signs a catalog, and writes
`../osm-build/repository`. It needs space for the extract and intermediate
files. A missing or failed required component prevents host initialization.

To also regenerate Minimal Map from the same OSM extract, add
`"micromapOut": "/absolute/path/to/archive/web/micromap"` to `builder.json`
before running the builder. It writes `<city>.micromap.br` as a static web
asset, which the app loads from `/micromap/`. On a separate build host,
use a staging directory and copy the generated files to `web/micromap/`
on the web host.

Preserve `osm-build/signing-key.pem` privately for future updates. The host
needs only the repository and the public key from `artifact-source.json`.
Never copy the signing key into a web root or a runtime container.

## Initialize a fresh host

Copy `examples/native/config.example.json` to a working `config.json` outside
the archive. Replace its `artifactSource` and `trustedKeys` with the values in
`osm-build/artifact-source.json`. Keep the local repository directory absolute.
Set `stateDirectory` to an absolute writable directory such as `/var/lib/ptn`.
Set `dataRootId` to a unique identity for this deployment and city, such as
`release-3:vilnius`. Keep it unchanged across restarts and restores of this
deployment; use a different identity for an isolated candidate deployment.
For a downloaded signed catalog, use `{"kind":"https","url":"https://your-data-host"}`
and its public signing key instead. No private staging source is used.

```sh
python3 examples/native/host.py --config /absolute/path/config.json refresh
python3 examples/native/host.py --config /absolute/path/config.json serve
```

The first command installs and verifies OSM artifacts, downloads the current
GTFS feed, validates its canonical GTFS and upcoming service coverage, obtains the reader-version sentinel from the matching server, then
publishes a complete generation. It explicitly selects the Rust color and
schedule-tile builders, so generation publishing needs no Node helper.

### Existing state and mount identity

New configurations bind the transit directory to `dataRootId`. The host passes
that identity to both native binaries as `PT_DATA_ROOT_ID`. They verify the
stored `.data-root-identity.json` against configuration, independently of Linux
device numbers and directory inodes, which can change after reboot or restore.
An already bound reader starts without running or locking the producer.

For an existing unbound root, stop its producer and reader, verify its mount and
the accepted generation against your deployment record, then explicitly bind it
using the matching new producer binary:

```sh
bin/pt-producer bind-data-root --data-root /var/lib/ptn/transit \
  --identity release-3:vilnius --expected-generation ACCEPTED_64_HEX_GENERATION
```

Set `dataRootId` to the same identity in the private host configuration and
restart the reader. Binding checks the pinned current generation and changes
only the identity marker, without fetching feeds or rebuilding generations.
It refuses to overwrite another identity. Normal startup cannot migrate a
populated unbound root. Keep the legacy `.producer-data-root-id` file intact;
the new verifier ignores its device/inode comparison for a valid bound root.

When invoking binaries directly, set `PT_DATA_ROOT_ID` consistently on every
reader and producer command. Missing configuration, missing/corrupt identity,
and mismatched identity fail closed for configured roots. Configurations that
omit the identity retain the legacy guard and need migration to gain remount
recovery. Older binaries still use the legacy guard, so use a matching new
release for both processes. A cloned root with the same identity is the same
logical dataset; the marker does not prove producer liveness or freshness.
Monitor generation adoption and freshness separately.

Leave the second command running. It binds transit and auxiliary listeners to
loopback. In another terminal, start the web server from the extracted archive:

```sh
PTN_SITE=http://localhost:8080 \
PTN_WEB_ROOT="$PWD/web" \
PTN_ARTIFACT_PUBLIC=/absolute/state/directory/artifacts/public \
  caddy run --config /var/lib/ptn/public-config/Caddyfile --adapter caddyfile
```

Open <http://localhost:8080> in a fresh browser profile. Allow the initial city
sync to finish, then search between two stops. A missing asset or API returns
an error rather than the SPA document. Metrics and the internal departure
listener are not exposed by this proxy. The base map may use its configured
external tile service; transit queries run on the device.

See [GTFS sources and recipes](../../docs/gtfs-sources.md) for direct publisher
URLs, pinned community preparation, evidence, cadence and retention. The
preparation command supports additional cities; this PWA/proxy example remains
Vilnius-specific.

## Public HTTPS

Use the same Caddyfile and paths, setting `PTN_SITE=transit.example.org` to your
own DNS name. Point its A record (and any AAAA record) at this host, allow
inbound TCP 80/443, and keep Caddy's data directory persistent and writable.
Caddy obtains and renews a public certificate and redirects HTTP to HTTPS.
Do not expose ports 9000–9002 on the host firewall.

[Caddy's HTTPS prerequisites](https://caddyserver.com/docs/automatic-https)
apply. A local-CA TLS test does not prove that your public DNS, firewall, or
ACME issuance works; check the final public URL with a normal browser and
`curl --fail https://transit.example.org/api/vilnius/ready` without bypassing TLS.

The Caddyfile sends `Referrer-Policy: strict-origin`, because page addresses
can name stops, lines and coordinates. If you serve the web archive through a
different proxy, set the same header there so those addresses are never
forwarded to other sites.

## Live departures and service alerts

`tripUpdatesURL` enables live departure times from a GTFS-RT TripUpdates feed.
`serviceAlertsURL` (optional) enables service alerts from a GTFS-RT
ServiceAlerts feed; the server polls it once a minute. Without it the alerts
endpoint answers 404 and the app does not offer alerts for the city. Both
accept a comma-separated list of URLs and are not supported with multi-feed
recipes. The app asks the server for live times or alerts only after the
rider turns that service on.

`realtimeClientName` (optional) is sent as the `ET-Client-Name` header on
every realtime fetch. Entur (Norway) asks clients to identify themselves this
way, in the form `<organisation>-<application>`; other publishers ignore it.

## Updates and restart

Run `refresh` hourly using the same configuration. For a foreground process:

```sh
python3 examples/native/host.py --config /absolute/path/config.json refresh-loop
```

A failed artifact sync, download, or generation publish exits nonzero and
preserves the serving generation. The loop logs the failure and retries in an
hour. The server adopts published generations itself. Re-run the OSM builder
with the original `builder.json` when refreshing the local OSM catalog; the
host updater does not rebuild OSM. Retain the state directory across restarts.

Run the server, updater, and Caddy under your host's process supervisor for a
persistent deployment. `examples/native/systemd/` has two systemd units:
`ptn-serve.service` runs the server and `ptn-refresh.service` runs the
refresh loop. They expect the archive at `/opt/ptn`, the configuration at
`/etc/ptn/config.json`, `stateDirectory` set to `/var/lib/ptn`, and a `ptn`
system user that owns the state directory. Edit the paths if yours differ:

```sh
useradd --system --home-dir /var/lib/ptn --shell /usr/sbin/nologin ptn
install -d -o ptn -g ptn /var/lib/ptn
cp examples/native/systemd/ptn-*.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now ptn-serve.service ptn-refresh.service
journalctl -u ptn-refresh.service -f
```

Run the first `refresh` by hand as that user before enabling the units, so a
configuration error shows up directly. Caddy has its own unit in most
distributions; point it at the generated Caddyfile. The units are templates:
check them against your distribution and paths before relying on them.

### Checking a new timetable before publishing it

This check is optional and off unless you ask for it. It compares the search
engine with a second, independent planner before a refresh publishes a new
timetable. Set it in `config.json`:

| `searchCheck` | What happens |
| --- | --- |
| absent or `false` | No check. Use this on small hosts such as a Raspberry Pi. |
| `"auto"` | Checks where it can. Where it cannot, or with less than 4 GB of memory, the refresh logs why and publishes. |
| `true` | A check that cannot run stops the refresh. |

The refresh first builds the timetable in a scratch directory and runs 1,000
door-to-door searches on it, and 200 more with invented delays and
cancellations. If any answer differs, the refresh exits nonzero, the serving
generation stays, and `search-check-report.json` in the state directory lists
the differences. A timetable that already passed is not searched again.

It needs Node.js 22 or newer and `unzip` on `PATH`; the container image has
both. Arrive-by searches are not checked. Some `transfers.txt` rules and very
large feeds are not supported, see
[the search oracle](../../tools/search-oracle/README.md).

Each new timetable is built twice. `"auto"` makes one search at a time, takes
about 1 GB of memory on top of the server, and stops after 30 minutes with the
searches it has made. On a desktop, Vilnius takes one to two minutes and Oslo
eleven. `true` runs up to four searches at once, each with that much
memory, and has no time limit. `{"searches": 300}` is like `true` with fewer
searches, and `"engine"` in it names another `pkg-web` directory.

### Holding feeds still

Feeds refresh on their own. To keep the published data unchanged for a while,
for example while you compare this host with another one or during an upgrade,
set a pin:

```sh
python3 examples/native/host.py --config /absolute/path/config.json pin --reason "comparing with candidate" --hours 6
python3 examples/native/host.py --config /absolute/path/config.json pin-status
python3 examples/native/host.py --config /absolute/path/config.json unpin
```

A pin lasts 24 hours unless `--hours` says otherwise, and at most 168. While
it is active, `refresh` still downloads and validates, but does not publish.
The pin expires by itself, so a forgotten pin cannot let the timetable run
out. A damaged pin file counts as pinned; remove it with `unpin`.

## City discovery and custom cities

The host publishes its configured city descriptor at `/api/cities`; the web
archive discovers it before starting transit services. There is no default
city: first launch offers a city list and optional location lookup.

`refresh` and `serve` write the catalog and city-specific proxy configuration
to `<stateDirectory>/public-config/`. To generate them without downloading or
starting transit, run `host.py --config /absolute/path/config.json web-config`.
Use the generated Caddyfile with the same `PTN_WEB_ROOT`, `PTN_ARTIFACT_PUBLIC`,
`PTN_MAIN` and `PTN_AUX` environment as above. Replace `/var/lib/ptn` in the
command with your configured state directory when necessary.

For a custom city, set `city`, `timezone`, and `cityMetadata` with `name`,
`center` and `bbox`. Known entries in `city-presets.json` are optional
onboarding presets, not a restriction on supported cities. Optional
`countryCode` (ISO 3166-1 alpha-2, used to group and label cities in the
setup list), credits, route groups, excluded modes, POI mode and shared
mobility can be supplied explicitly in the metadata. Feed and signed OSM data still need to be prepared
for the configured city; this does not make the reference Vilnius OSM builder
a generic city builder.

Only public city metadata is emitted. Feed URLs, signing configuration and
internal addresses are not part of the catalog. Multi-city deployments can
use `catalog.publish_catalog(configs, output_directory)` with their accepted
city configurations and expose the resulting `cities.json` at `/api/cities`.
Catalog membership describes configured cities, independently of readiness.
