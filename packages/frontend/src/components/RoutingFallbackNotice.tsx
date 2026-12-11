import { useTranslation } from "../i18n/index.ts";

/** Reason a provider-first search switched to on-device routing. */
export type RoutingFallbackSignal = "fallback-offline" | "fallback-server" | "fallback-validation";

const COPY: Record<RoutingFallbackSignal, { key: string; fallback: string }> = {
  "fallback-offline": { key: "routing.fallback_offline", fallback: "Offline — showing on-device routes" },
  "fallback-validation": { key: "routing.fallback_validation", fallback: "Server routes could not be verified. Showing on-device routes." },
  "fallback-server": { key: "routing.fallback_server", fallback: "Server unavailable — showing on-device routes" },
};

export function RoutingFallbackNotice({ signal }: { signal: RoutingFallbackSignal | null }) {
  const { t } = useTranslation();
  if (signal == null) return null;
  const copy = COPY[signal];
  return (
    <div
      data-testid="routing-fallback-notice"
      role="status"
      className="rounded-lg bg-warning/10 text-warning px-3 py-1.5 text-xs"
    >
      {t(copy.key, copy.fallback)}
    </div>
  );
}
