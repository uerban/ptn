import type { BaseEndpoint } from "@pt/shared";
import { useCityDataQuery } from "../../hooks/useCityDataQuery.ts";
import { useTranslation } from "../../i18n/index.ts";
import { resolveDirections } from "../../services/directionResolver.ts";
import { useGtfsDataStore } from "../../stores/gtfsDataStore.ts";

export type StopArea = Extract<BaseEndpoint, { kind: "stopGroup" }>;

const NO_NAMES = new Map<string, string>();

/**
 * Lets the rider name one platform of a stop with several. Without a choice
 * every platform counts as already reached; with one, reaching another
 * platform costs its walk. Nearby stops stay usable either way.
 */
export function PlatformChoice({ area, stopId, field, onSelect }: {
  area: StopArea;
  /** The chosen platform; absent while any of them will do. */
  stopId?: string;
  field: "from" | "to";
  onSelect: (endpoint: BaseEndpoint, area: StopArea) => void;
}) {
  const { t } = useTranslation();
  const index = useGtfsDataStore((state) => state.raptorIndex);
  const stopNames = useGtfsDataStore((state) => state.stopNames) ?? NO_NAMES;
  const stops = useCityDataQuery((data) => data.gtfsStops.bulkGet(area.stopIds), [area]);

  if (!index || !stops) return null;
  const platforms = stops.flatMap((stop) => {
    if (!stop) return [];
    const lines = resolveDirections(stop.id, index, stopNames)
      .map(({ label, routeLabels }) => `${[...new Set(routeLabels)].join(", ")} → ${label}`);
    // Nothing calls there, so it cannot start or end a ride.
    return lines.length > 0 ? [{ stop, text: `${stop.name} · ${lines.join(" · ")}` }] : [];
  });
  if (platforms.length < 2) return null;

  return (
    <label className="block min-w-0 flex-1 basis-36 text-xs text-fg-muted">
      {field === "from" ? t("search.origin_platform", "Starting platform") : t("search.destination_platform", "Arrival platform")}
      <select
        value={stopId ?? ""}
        data-testid={`platform-choice-${field}`}
        className="mt-1 block w-full min-h-11 rounded-lg border border-divider bg-surface px-2 text-base text-fg"
        onChange={(event) => {
          const chosen = platforms.find(({ stop }) => stop.id === event.target.value)?.stop;
          onSelect(chosen
            ? { kind: "stop", stopId: chosen.id, name: chosen.name, lat: chosen.lat, lon: chosen.lon }
            : area, area);
        }}
      >
        <option value="">{t("search.any_platform", "Any platform")}</option>
        {platforms.map(({ stop, text }) => (
          <option key={stop.id} value={stop.id}>
            {platforms.some((other) => other.stop !== stop && other.text === text) ? `${text} (${stop.id})` : text}
          </option>
        ))}
      </select>
    </label>
  );
}
