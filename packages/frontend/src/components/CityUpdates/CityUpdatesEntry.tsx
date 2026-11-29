import { Link } from "react-router-dom";
import { usePresentationText } from "../../i18n/presentationStrings.ts";
import { useCityUpdates } from "../../services/useCityUpdates.ts";
import { Icon } from "../Icon.tsx";

/**
 * The way into City updates, at the top of Settings: "City updates ·
 * Vilnius", with how many are ongoing and upcoming. Shown only when the city
 * has notices, an alerts source, or updates this device has shown.
 */
export function CityUpdatesEntry() {
  const text = usePresentationText();
  const { cityName, groups, offered } = useCityUpdates();
  if (!offered) return null;
  const counts = [
    groups.now.length ? text("updates.countNow", { count: String(groups.now.length) }) : "",
    groups.upcoming.length ? text("updates.countUpcoming", { count: String(groups.upcoming.length) }) : "",
  ].filter(Boolean);
  return (
    <Link
      to="/updates"
      data-testid="city-updates-entry"
      className="flex items-center gap-3 px-4 py-3 rounded-xl border border-divider bg-surface-raised text-fg"
    >
      <span className="flex-1 min-w-0">
        <span className="block text-sm font-semibold">{text("updates.titleCity", { city: cityName })}</span>
        <span data-testid="city-updates-counts" className="block text-xs text-fg-secondary">
          {counts.length ? counts.join(" · ") : text("updates.countNone")}
        </span>
      </span>
      <Icon name="chevron-right" className="shrink-0 text-fg-muted" />
    </Link>
  );
}
