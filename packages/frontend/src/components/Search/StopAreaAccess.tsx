import type { BaseEndpoint } from "@pt/shared";
import { useCityDataQuery } from "../../hooks/useCityDataQuery.ts";
import { useTranslation } from "../../i18n/index.ts";
import { useGtfsDataStore } from "../../stores/gtfsDataStore.ts";
import { resolveDirections } from "../../services/directionResolver.ts";

type StopArea = Extract<BaseEndpoint, {kind: "stopGroup"}>;

export function StopAreaPlatform({ area, field, onSelect }: {
  area: StopArea;
  field: "from" | "to";
  onSelect: (endpoint: BaseEndpoint) => void;
}) {
  const { t } = useTranslation();
  const index = useGtfsDataStore(state => state.raptorIndex);
  const stops = useCityDataQuery(data => data.gtfsStops.bulkGet([...area.stopIds]), [area])
    ?.filter(stop => stop && area.stopIds.includes(stop.id));
  const label = field === "from" ? t("search.origin_platform", "Choose origin platform") : t("search.destination_platform", "Choose destination platform");
  return <label className="block mt-2">
    {label}
    <select value="" className="block w-full min-h-11 rounded border border-divider bg-bg p-2" disabled={!stops?.some(Boolean)} onChange={event => {
      const stop = stops?.find(candidate => candidate?.id === event.target.value);
      if (stop) onSelect({kind: "stop", stopId: stop.id, name: stop.name, lat: stop.lat, lon: stop.lon});
    }}>
      <option value="">{t("search.any_platform", "Any platform in this stop area")}</option>
      {stops?.map(stop => {
        if (!stop) return null;
        const directions = index ? resolveDirections(stop.id, index, new Map()) : [];
        const lines = directions.map(direction => `${direction.routeLabels.join(", ")} ${direction.label}`).join(" · ");
        return <option key={stop.id} value={stop.id}>{stop.name} ({stop.id}){lines && ` · ${lines}`}</option>;
      })}
    </select>
  </label>;
}
