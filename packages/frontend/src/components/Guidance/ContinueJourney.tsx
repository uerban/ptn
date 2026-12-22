import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useCityStore } from "../../stores/cityStore.ts";
import { useGuidanceStore } from "../../stores/guidanceStore.ts";
import { clearGuidanceRecovery, readGuidanceRecovery, subscribeGuidanceRecoveryCleared } from "../../services/guidanceRecovery.ts";
import { beginTrip, pendingTripStartPrompts, type TripStartPrompts } from "../../services/tripStart.ts";
import { TripStartExplainer } from "./TripStartExplainer.tsx";
import { useTranslation } from "../../i18n/index.ts";

export default function ContinueJourney() {
  const city = useCityStore(state => state.activeCity.id);
  const phase = useGuidanceStore(state => state.phase);
  const [recovery, setRecovery] = useState(() => readGuidanceRecovery(city));
  const [prompts, setPrompts] = useState<TripStartPrompts | null>(null);
  const [legIndex, setLegIndex] = useState(recovery?.legIndex ?? 0);
  const navigate = useNavigate();
  const { t } = useTranslation();
  useEffect(() => subscribeGuidanceRecoveryCleared(() => setRecovery(null)), []);
  useEffect(() => {
    if (recovery && (recovery.cityId !== city || phase !== "idle")) setRecovery(null);
  }, [recovery, city, phase]);
  if (!recovery || recovery.cityId !== city || phase !== "idle") return null;

  const discard = () => {
    clearGuidanceRecovery();
    setRecovery(null);
  };
  const start = () => {
    const current = readGuidanceRecovery(useCityStore.getState().activeCity.id);
    if (!current || useGuidanceStore.getState().phase !== "idle" || current.expiresAt !== recovery.expiresAt) {
      setRecovery(null);
      return;
    }
    beginTrip(current.itinerary, legIndex, true);
    setRecovery(null);
    navigate("/");
  };
  return (
    <section className="shrink-0 p-3 border-b border-divider bg-surface-raised text-sm">
      <h2 className="font-semibold">{t("guidance.continue_heading", "Continue journey")}</h2>
      <p>{t("guidance.recovery_unverified", "Saved journey. Times and connections may have changed. Confirm your current leg.")}</p>
      <label className="block mt-2">
        {t("guidance.current_leg", "Current leg")}
        <select className="block w-full bg-bg border border-divider rounded p-2" value={legIndex} onChange={event => setLegIndex(Number(event.target.value))}>
          {recovery.itinerary.legs.map((leg, index) => <option key={index} value={index}>{leg.routeShortName ?? leg.mode} · {leg.from.name} → {leg.to.name}</option>)}
        </select>
      </label>
      <div className="flex gap-2 mt-2">
        <button className="rounded bg-accent text-badge-text p-2" onClick={() => void pendingTripStartPrompts().then(next => {
          if (next.location || next.notifications) setPrompts(next);
          else start();
        })}>{t("guidance.continue", "Continue journey")}</button>
        <button className="rounded border border-divider p-2" onClick={discard}>{t("guidance.discard", "Discard saved journey")}</button>
      </div>
      {prompts && <TripStartExplainer prompts={prompts} onStart={start} onCancel={() => setPrompts(null)} />}
    </section>
  );
}
