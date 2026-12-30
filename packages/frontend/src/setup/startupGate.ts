/**
 * Startup gate: runs after the installation is classified and the city
 * catalog is known, and before `appMain` (and with it every optional startup
 * task) is imported. A completed setup with an openable city enters the app
 * directly; otherwise the setup shell runs first.
 */
import { installCityCatalog, type CityConfig } from "../config/cities.ts";
import { readOnboardingRecord } from "../services/onboardingRecord.ts";
import { safeLocalStorage } from "../services/tolerantLocalStorage.ts";
import { readStoredCityId } from "../utils/cityId.ts";
import type { OfflineCityMetadata } from "../db/index.ts";
import type { CatalogStatus } from "./cityList.ts";
import { deviceTimeZone, planStartup } from "./startupPlan.ts";

export interface StartupGateInput {
  /** The host's catalog; empty when discovery failed without a cached copy. */
  readonly cities: readonly CityConfig[];
  readonly catalogWasCached: boolean;
}

/** `city` is absent on downloads from before download details were listed
 * separately. */
type DeviceCityRecord = Readonly<Pick<OfflineCityMetadata, "cityId" | "city" | "sizeBytes">>;

interface DeviceCities {
  readonly records: readonly DeviceCityRecord[];
  readonly installed: ReadonlySet<string>;
  /** False when probing stopped at the first city. */
  readonly complete: boolean;
}

async function prepareDb(): Promise<void> {
  try {
    const { ensureDbReady } = await import("../db/migrationRunner.ts");
    await ensureDbReady();
    const { ensureDataSchemaUpToDate } = await import("../db/dataSchemaVersion.ts");
    await ensureDataSchemaUpToDate();
  } catch {
    // IndexedDB unavailable: reading device cities below finds none.
  }
}

/**
 * Cities with data on this device. `firstCityId` is probed before the others,
 * and when its data is present (`stopAtFirst`) the remaining cities are not
 * probed at all.
 */
async function readDeviceCities(
  cities: readonly CityConfig[],
  firstCityId: string | null = null,
  stopAtFirst = false,
): Promise<DeviceCities> {
  try {
    const { listDeviceCities, hasLiveDeviceCity } = await import("../services/deviceCities.ts");
    const records = await listDeviceCities();
    const installed = new Set(records.map((record) => record.cityId));
    if (firstCityId && (installed.has(firstCityId) || await hasLiveDeviceCity(firstCityId))) {
      installed.add(firstCityId);
      if (stopAtFirst) return { records, installed, complete: false };
    }
    for (const city of cities) {
      if (city.id !== firstCityId && await hasLiveDeviceCity(city.id)) installed.add(city.id);
    }
    return { records, installed, complete: true };
  } catch {
    // IndexedDB unavailable: no city data on this device.
    return { records: [], installed: new Set(), complete: true };
  }
}

/**
 * City configurations of downloaded cities. Older downloads list only their
 * id; their configuration is read from the download itself.
 */
async function deviceCityConfigs(records: readonly DeviceCityRecord[]): Promise<CityConfig[]> {
  const out: CityConfig[] = [];
  for (const record of records) {
    if (record.city) {
      out.push(record.city);
      continue;
    }
    try {
      const { db } = await import("../db/index.ts");
      const legacy = await db.offlineCities.get(record.cityId);
      if (legacy?.city) out.push(legacy.city);
    } catch {
      // Unreadable download: it cannot be opened without the catalog.
    }
  }
  return out;
}

/** The stored city choice, when it names a catalog city. */
export function restoredCityId(
  cities: readonly CityConfig[],
  storage: Pick<Storage, "getItem"> | undefined = safeLocalStorage(),
): string | null {
  const id = readStoredCityId(storage);
  return id !== null && cities.some((city) => city.id === id) ? id : null;
}

/** A deep link the user opened, or `null` for the home screen. */
export function pendingDeepLink(loc: Pick<Location, "pathname" | "search">): string | null {
  return loc.pathname === "/" && !loc.search ? null : `${loc.pathname}${loc.search}`;
}

async function enterCity(cities: readonly CityConfig[], cityId: string, walkGraphStarted = false): Promise<void> {
  const { useCityStore } = await import("../stores/cityStore.ts");
  useCityStore.getState().setActiveCity(cities.find((city) => city.id === cityId)!);
  // Search needs the timetable first: load it while the app's code still loads.
  // Search's own request joins this one. Other pages paint before they load it.
  if (globalThis.location.pathname === "/search") {
    void import("../stores/gtfsDataStore.ts")
      .then(({ useGtfsDataStore }) => useGtfsDataStore.getState().init(cityId))
      .catch(() => { /* Search loads it again and shows the error. */ });
    if (!walkGraphStarted) loadWalkGraph(cityId);
  }
}

/** Walks are measured on the walking graph, unless a server plans the trip. */
function loadWalkGraph(cityId: string): void {
  void Promise.all([import("../services/walkGraphClient.ts"), import("../stores/settingsStore.ts")])
    .then(([{ walkGraphClient }, { useSettingsStore }]) =>
      useSettingsStore.getState().routingMode === "on-device" ? walkGraphClient.ensureCity(cityId) : undefined)
    .catch(() => { /* Search asks again, and estimates walks without it. */ });
}

export async function runStartupGate(input: StartupGateInput): Promise<void> {
  const read = readOnboardingRecord();
  const offline = navigator.onLine === false;
  const record = read.status === "ok" ? read.record : null;

  // A returning rider with a usable city enters without enumerating downloads
  // or cloning live city data: online, any available catalog city opens;
  // offline, only the stored city is checked.
  const prepared = prepareDb();
  const savedCityId = input.cities.length ? restoredCityId(input.cities) : null;
  let quick: DeviceCities | null = null;
  if (savedCityId) {
    if (offline) {
      await prepared;
      quick = await readDeviceCities(input.cities, savedCityId, true);
    }
    const plan = planStartup({
      cities: input.cities,
      record,
      savedCityId,
      installedCityIds: quick?.installed ?? new Set<string>(),
      offline,
    });
    if (plan.kind === "enter") {
      // The largest download of a search, in a store of its own: it need not wait for the database.
      const early = globalThis.location.pathname === "/search";
      if (early) loadWalkGraph(plan.cityId);
      await prepared;
      return enterCity(input.cities, plan.cityId, early);
    }
  }
  await prepared;

  const device = quick?.complete ? quick : await readDeviceCities(input.cities, savedCityId);
  let cities = input.cities;
  let catalogStatus: CatalogStatus = input.catalogWasCached ? "cached" : "fresh";
  if (!cities.length) {
    // Discovery failed with nothing cached: cities with data on this device
    // can still be opened.
    cities = await deviceCityConfigs(device.records);
    catalogStatus = cities.length ? "device-only" : "failed";
    if (cities.length) installCityCatalog(cities);
  }

  const plan = planStartup({
    cities,
    record,
    savedCityId: restoredCityId(cities),
    installedCityIds: device.installed,
    offline,
    timeZone: deviceTimeZone(),
  });

  if (plan.kind === "enter") return enterCity(cities, plan.cityId);

  const { showSetupShell } = await import("../components/Onboarding/mountSetupShell.tsx");
  await showSetupShell({
    mode: plan.mode,
    initialStep: plan.initialStep,
    preselectedCityId: plan.preselectedCityId,
    suggestedCityId: plan.suggestedCityId ?? null,
    cities,
    downloadedSizes: new Map(
      device.records.flatMap((r) => (r.sizeBytes === undefined ? [] : [[r.cityId, r.sizeBytes] as const])),
    ),
    installedCityIds: device.installed,
    offline,
    catalogStatus,
    storageAvailable: read.status !== "unavailable",
    deepLink: pendingDeepLink(globalThis.location),
  });
}
