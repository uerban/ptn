import { useEffect, useId, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "../../i18n/index.ts";
import { clearGuidanceRecovery, readGuidanceRecovery } from "../../services/guidanceRecovery.ts";
import { beginTrip, pendingTripStartPrompts, type TripStartPrompts } from "../../services/tripStart.ts";
import { useCityStore } from "../../stores/cityStore.ts";
import { useGuidanceStore } from "../../stores/guidanceStore.ts";
import { TripStartExplainer } from "./TripStartExplainer.tsx";

/** After a reload, offers to continue the journey that was being followed. */
export function ContinueJourney() {
  const cityId = useCityStore((state) => state.activeCity.id);
  const phase = useGuidanceStore((state) => state.phase);
  // Read once: a journey that ends in this page is not offered again.
  const [recovery, setRecovery] = useState(() => phase === "idle" ? readGuidanceRecovery(cityId) : null);
  const [legIndex, setLegIndex] = useState(recovery?.legIndex ?? 0);
  const [prompts, setPrompts] = useState<TripStartPrompts | null>(null);
  const headingId = useId();
  const navigate = useNavigate();
  const { t } = useTranslation();

  useEffect(() => {
    if (!recovery) return;
    if (phase !== "idle") {
      setRecovery(null);
      return;
    }
    const timer = setInterval(() => { if (Date.now() >= recovery.expiresAt) discard(); }, 60_000);
    return () => clearInterval(timer);
  }, [recovery, phase]);

  if (!recovery || recovery.cityId !== cityId || phase !== "idle") return null;

  function discard() {
    clearGuidanceRecovery();
    setPrompts(null);
    setRecovery(null);
  }
  const start = () => {
    beginTrip(recovery.itinerary, legIndex, true);
    setRecovery(null);
    navigate("/");
  };
  const request = () => void pendingTripStartPrompts().then((next) => {
    if (next.location || next.notifications) setPrompts(next);
    else start();
  });

  return (
    <section aria-labelledby={headingId} className="shrink-0 p-3 border-b border-divider bg-surface-raised text-sm">
      <h2 id={headingId} className="font-semibold">{t("guidance.continue", "Continue journey")}</h2>
      <p>{t("guidance.recovery_unverified", "Saved journey. Times and connections may have changed. Confirm your current leg.")}</p>
      <label className="block mt-2">
        {t("guidance.current_leg", "Current leg")}
        <select
          className="block w-full min-h-11 bg-bg border border-divider rounded p-2"
          value={legIndex}
          onChange={(event) => setLegIndex(Number(event.target.value))}
        >
          {recovery.itinerary.legs.map((leg, index) => (
            <option key={index} value={index}>{leg.mode === "WALK" ? t("guidance.walk_direction", "Walk") : leg.routeShortName ?? leg.mode} · {leg.from.name} → {leg.to.name}</option>
          ))}
        </select>
      </label>
      <div className="flex flex-wrap gap-2 mt-2">
        <button type="button" className="min-h-11 rounded bg-accent text-badge-text px-4" onClick={request}>
          {t("guidance.continue", "Continue journey")}
        </button>
        <button type="button" className="min-h-11 rounded border border-divider px-4" onClick={discard}>
          {t("guidance.discard", "Discard saved journey")}
        </button>
      </div>
      {prompts && <TripStartExplainer prompts={prompts} onStart={start} onCancel={() => setPrompts(null)} />}
    </section>
  );
}
