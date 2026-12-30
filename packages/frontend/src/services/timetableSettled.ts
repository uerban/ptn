import { useGtfsDataStore } from "../stores/gtfsDataStore.ts";

const WAIT_MS = 8_000;
/** The first journey is planned and drawn right after the timetable is ready. */
const FIRST_JOURNEY_MS = 2_000;

/**
 * Resolves at once when the timetable is in use or has failed. Otherwise waits
 * for that, plus the time a first journey takes, but never long.
 * Work the rider does not see yet waits for it, so the first stops, departures
 * and journeys get the connection and the processor to themselves.
 */
export function timetableSettled(cityId: string): Promise<void> {
  const settled = () => {
    const { raptorIndex, loadedCityId, error } = useGtfsDataStore.getState();
    return error !== null || (raptorIndex !== null && (loadedCityId === null || loadedCityId === cityId));
  };
  if (settled()) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => { unsubscribe(); resolve(); }, WAIT_MS);
    const unsubscribe = useGtfsDataStore.subscribe(() => {
      if (!settled()) return;
      clearTimeout(timer);
      unsubscribe();
      setTimeout(resolve, FIRST_JOURNEY_MS);
    });
  });
}
