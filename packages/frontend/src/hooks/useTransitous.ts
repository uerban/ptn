import { useCallback, useEffect, useRef, useState } from "react";
import { isDeviceOnline } from "./useConnectivity.ts";
import { reportTelemetry } from "../services/errorReporter.ts";
import { planViaTransitous, type TransitousPlanArgs } from "../services/transitousClient.ts";
import { mapTripResult } from "../services/transitousResult.ts";
import { RoutingNotAllowedError } from "../services/routingSource.ts";
import {
  classifyTransitousResult,
  classifyTransitousError,
  type TransitousOutcome,
} from "../services/transitousOutcome.ts";

export type TransitousState =
  | { status: "idle" }
  | { status: "pending" }
  | { status: "done"; outcome: TransitousOutcome };

/** Standing-provider transitous state machine: idle → pending → done(outcome).
 * The panel dispatches `run` automatically after Settings has selected the
 * provider; the same function re-fires for failure/offline retry. */
export function useTransitous() {
  const [state, setState] = useState<TransitousState>({ status: "idle" });
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  const run = useCallback(async (args: TransitousPlanArgs) => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setState({ status: "pending" });
    let outcome: TransitousOutcome;
    try {
      const result = await planViaTransitous(args, undefined, controller.signal);
      if (controller.signal.aborted) return;
      outcome = classifyTransitousResult(mapTripResult(result));
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof RoutingNotAllowedError) {
        // The call-time double-gate backstop refused egress (render-time gating
        // went stale). This is NOT a transient reach failure — never present a
        // "try again". Reset to idle; Search re-renders with the gate now closed
        // and stops offering the action (the panel unmounts).
        setState({ status: "idle" });
        return;
      }
      outcome = classifyTransitousError(err, isDeviceOnline());
    } finally {
      if (active.current === controller) active.current = null;
    }
    // `reportTelemetry` self-gates on the `errorReporting` policy axis and never
    // throws (errorReporter.ts), and `setState` cannot throw — so the terminal
    // `done` always lands and `run` can never strand the panel on the spinner.
    // The payload carries only the outcome `kind` — no coordinates leave here.
    reportTelemetry("transitous_action", { outcome: outcome.kind });
    setState({ status: "done", outcome });
  }, []);

  return { state, run };
}
