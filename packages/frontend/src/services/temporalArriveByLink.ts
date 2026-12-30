/**
 * Page side of the opt-in arrive-by owner worker (H74): starts the worker,
 * hands it a copy of the bundle, and gives the router handle an arrive-by
 * channel over it. Only an opt-in build bundles this module
 * (`ptRouterWorkerEntry.arriveBy.ts`).
 *
 * The owner worker is separate from the router worker, so a normal `plan` or
 * `resolveTime` never waits for an arrive-by request. Transfers keep the
 * order the shared worker gave them: the owner drops its transfers before the
 * router's update and gets the new ones only after that update succeeded.
 */
import type { ArriveByOwnerWorkerReply, ArriveByOwnerWorkerRequest } from "./ptArriveByOwnerHost.ts";
import { createArriveByChannel, type ArriveByChannel } from "./temporalArriveByClient.ts";

export interface ArriveByOwnerBundle {
  /** The caller keeps these bytes; the worker gets its own copy. */
  readonly bytes: Uint8Array;
  readonly mode: string;
  readonly city: string;
}

export interface ArriveByLink {
  readonly channel: ArriveByChannel;
  /** Before the normal router's transfer update. */
  invalidateTransfers(): void;
  /** After the normal router accepted `bytes`. Never rejects: a failure
   * leaves arrive-by unavailable, not the router. */
  replaceTransfers(bytes: Uint8Array): Promise<void>;
  /** Stops new calls; terminates the worker once the calls in flight answer. */
  free(): void;
}

export type ArriveByLinkFactory = (bundle: ArriveByOwnerBundle) => ArriveByLink;

type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;

// Match the normal router’s cancellation acknowledgement guard.
const OWNER_CANCEL_ACK_TIMEOUT_MS = 8_000;
const OWNER_REQUEST_TIMEOUT_MS = 30_000;

function message(err: unknown): string { return err instanceof Error ? err.message : String(err); }

/** `deferStart` waits for the first request; `startAfterMs` starts then or at that time, whichever is first. */
export function createArriveByLink(createWorker: () => Worker, bundle: ArriveByOwnerBundle, deferStart = false,
  startAfterMs?: number): ArriveByLink {
  const retainForRelease = import.meta.env.VITE_PTN_SEARCH_POWER_MODES === "1";
  const pending = new Map<number, { op: ArriveByOwnerWorkerRequest["op"]; resolve: (value: unknown) => void; reject: (err: Error) => void }>();
  let nextId = 0;
  let freed = false;
  let crashed: Error | null = null;
  let worker: Worker | null = null;
  let startTimer: ReturnType<typeof setTimeout> | undefined;
  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  let sourceBytes: ArrayBuffer | null = bundle.bytes.slice().buffer;
  const { mode, city } = bundle;
  // Undefined is the initial empty table. Null is an invalidated table with no
  // accepted replacement. A buffer is the latest accepted snapshot.
  let deferredTransfers: ArrayBuffer | null | undefined;
  let invalidateChannel = (): void => {};

  const crash = (text: string): void => {
    if (crashed) return;
    crashed = new Error(text);
    clearTimeout(drainTimer);
    invalidateChannel();
    sourceBytes = null;
    deferredTransfers = undefined;
    worker?.terminate();
    for (const entry of pending.values()) entry.reject(crashed);
    pending.clear();
  };
  const terminateIfDrained = (): void => {
    if (freed && !crashed && pending.size === 0) {
      clearTimeout(drainTimer);
      worker?.terminate();
    }
  };

  const send = (req: WithoutId<ArriveByOwnerWorkerRequest>, transfer: Transferable[] = [], signal?: AbortSignal): Promise<unknown> => {
    if (crashed) return Promise.reject(crashed);
    if (freed) return Promise.reject(new Error("arrive-by owner has been freed"));
    const target = worker as Worker;
    if (signal?.aborted) return Promise.reject(signal.reason);
    const id = nextId++;
    let cancelTimer: ReturnType<typeof setTimeout> | undefined;
    const guardCancellation = () => {
      cancelTimer = setTimeout(() => {
        if (pending.has(id)) crash("arrive-by owner did not acknowledge cancellation");
      }, OWNER_CANCEL_ACK_TIMEOUT_MS);
    };
    const cancel = () => {
      try { target.postMessage({ op: "cancel", id }); }
      catch (err) { crash(message(err)); return; }
      guardCancellation();
    };
    const reply = new Promise((resolve, reject) => {
      pending.set(id, { op: req.op, resolve, reject });
      try {
        target.postMessage({ ...req, id }, transfer);
      } catch (err) {
        pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
    if (req.op === "arriveByCancelWarm") guardCancellation();
    const requestTimer = setTimeout(() => {
      if (pending.has(id)) crash("arrive-by owner request timed out");
    }, OWNER_REQUEST_TIMEOUT_MS);
    signal?.addEventListener("abort", cancel, { once: true });
    return reply.finally(() => {
      clearTimeout(requestTimer);
      clearTimeout(cancelTimer);
      signal?.removeEventListener("abort", cancel);
    });
  };

  const sendTransfers = (bytes: ArrayBuffer): Promise<unknown> => {
    const payload = retainForRelease ? bytes.slice(0) : bytes;
    return send({ op: "replaceTransfers", bytes: payload }, [payload]);
  };

  const start = (): void => {
    clearTimeout(startTimer);
    if (worker || freed || crashed || !sourceBytes) return;
    try {
      worker = createWorker();
    } catch (err) {
      crashed = new Error(`arrive-by worker failed to start: ${message(err)}`);
      sourceBytes = null;
      deferredTransfers = undefined;
      return;
    }
    worker.onmessage = (event: MessageEvent<ArriveByOwnerWorkerReply>) => {
      const entry = pending.get(event.data.id);
      if (!entry) return;
      pending.delete(event.data.id);
      if (event.data.ok) {
        // A FIFO cancellation acknowledgement proves older speculative
        // queries have drained, even if an individual warm reply was lost.
        if (entry.op === "arriveByCancelWarm") {
          for (const [id, request] of pending) {
            if (id < event.data.id && request.op === "arriveByWarm") {
              pending.delete(id);
              request.reject(new Error("arrive-by warm-up retired"));
            }
          }
        }
        entry.resolve(event.data.value);
      } else entry.reject(new Error(event.data.error));
      terminateIfDrained();
    };
    worker.onerror = (event) => {
      event.preventDefault();
      crash(event.message || "arrive-by owner worker failed");
    };
    worker.onmessageerror = () => crash("arrive-by owner worker sent an unreadable reply");

    // The owner handles these in FIFO order before the first user request.
    const bytes = retainForRelease ? sourceBytes.slice(0) : sourceBytes;
    if (!retainForRelease) sourceBytes = null;
    void send({ op: "init", bytes, mode, city }, [bytes]).catch(() => {});
    const transfers = deferredTransfers;
    if (!retainForRelease) deferredTransfers = undefined;
    if (transfers !== undefined) {
      void send({ op: "invalidateTransfers" }).catch(() => {});
      if (transfers) void sendTransfers(transfers).catch(() => {});
    }
  };

  const channel = createArriveByChannel((req, signal) => {
    start();
    return send(req, [], signal);
  }, () => !freed && !crashed, () => {
    if (!sourceBytes || !worker || pending.size) return false;
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    worker.terminate();
    worker = null;
    return true;
  });
  invalidateChannel = () => channel.invalidateInputs();
  if (!deferStart) start();
  else if (startAfterMs !== undefined) startTimer = setTimeout(start, startAfterMs);

  return {
    channel,
    invalidateTransfers(): void {
      channel.invalidateInputs();
      if (retainForRelease || !worker) deferredTransfers = null;
      if (!worker) return;
      void send({ op: "invalidateTransfers" }).then((value) => channel.observeTransfers(value), () => {});
    },
    async replaceTransfers(bytes: Uint8Array): Promise<void> {
      if (freed || crashed) return;
      const buffer = bytes.slice().buffer;
      if (retainForRelease || !worker) deferredTransfers = buffer;
      if (!worker) return;
      try { channel.observeTransfers(await sendTransfers(buffer)); }
      catch { /* The owner stays without transfers; its requests fail typed. */ }
    },
    free(): void {
      if (freed) return;
      freed = true;
      clearTimeout(startTimer);
      sourceBytes = null;
      deferredTransfers = undefined;
      channel.invalidateInputs();
      if (!crashed && pending.size > 0) {
        drainTimer = setTimeout(() => crash("arrive-by owner did not drain on retirement"), OWNER_CANCEL_ACK_TIMEOUT_MS);
      }
      terminateIfDrained();
    },
  };
}
