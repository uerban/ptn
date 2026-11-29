import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { captureCityData } from "../services/cityData.ts";
import { useGtfsDataStore } from "../stores/gtfsDataStore.ts";
import { useLineViewStore } from "../stores/lineViewStore.ts";
import { buildLinePatterns } from "../utils/buildLinePatterns.ts";

/**
 * The map's line view as a history entry: `/?line=<routeId>&dir=<n>`.
 *
 * Showing a line pushes an entry, so the close button and system or browser
 * back both return to where the rider was (the stop popup or sheet underneath,
 * or the page that opened the line, such as City updates). A line opened
 * straight from a link has nothing of ours behind it: closing clears the
 * parameter in place. Switching direction replaces the entry.
 */
export const LINE_PARAM = "line";
export const DIR_PARAM = "dir";

/** History state on entries this app pushed for a line view. */
export interface LineViewHistoryState {
  lineView: true;
}

export function lineViewHref(routeId: string, direction = 0): string {
  const params = new URLSearchParams({ [LINE_PARAM]: routeId, [DIR_PARAM]: String(direction) });
  return `/?${params.toString()}`;
}

export const LINE_VIEW_STATE: LineViewHistoryState = { lineView: true };

function pushedByUs(state: unknown): boolean {
  return typeof state === "object" && state !== null && (state as Partial<LineViewHistoryState>).lineView === true;
}

/** Search string without the line view parameters. */
function withoutLine(search: string): string {
  const params = new URLSearchParams(search);
  params.delete(LINE_PARAM);
  params.delete(DIR_PARAM);
  const rest = params.toString();
  return rest ? `?${rest}` : "";
}

/** The browser's current entry when it names a line (null under a memory router). */
function liveEntry(): { search: string; state: unknown } | null {
  if (typeof window === "undefined") return null;
  if (!new URLSearchParams(window.location.search).has(LINE_PARAM)) return null;
  const state = window.history.state as { usr?: unknown } | null;
  return { search: window.location.search, state: state?.usr };
}

/**
 * Closes the line view the way the rider came: back one entry when this app
 * pushed it, else drop the parameters in place.
 */
export function useCloseLineView(): () => void {
  const location = useLocation();
  const navigate = useNavigate();
  return useCallback(() => {
    // The browser's entry is current at once; the router's location can lag
    // behind it while a navigation renders (React transition).
    const live = liveEntry();
    const params = new URLSearchParams(live?.search ?? location.search);
    if (params.has(LINE_PARAM) && pushedByUs(live ? live.state : location.state)) {
      navigate(-1);
      return;
    }
    useLineViewStore.getState().hideLine();
    if (params.has(LINE_PARAM)) {
      navigate({ pathname: location.pathname, search: withoutLine(location.search) }, { replace: true });
    }
  }, [location, navigate]);
}

/**
 * Keeps the line view and the URL in step on the map page. Mount once, on the
 * page that renders the line overlay.
 */
export function useLineViewHistory(): void {
  const location = useLocation();
  const navigate = useNavigate();
  const raptorIndex = useGtfsDataStore((s) => s.raptorIndex);
  const urlLine = new URLSearchParams(location.search).get(LINE_PARAM);
  const urlDir = Number(new URLSearchParams(location.search).get(DIR_PARAM) ?? 0);
  const locationRef = useRef(location);
  locationRef.current = location;
  // The line the current history entry names. Set by our own navigations at
  // once, and from the router only when it reports a new entry: a render
  // that still shows the previous entry must not undo a push just made.
  const entryLineRef = useRef<string | null>(urlLine);
  const entryOursRef = useRef(pushedByUs(location.state));
  const entryKeyRef = useRef(location.key);
  if (entryKeyRef.current !== location.key) {
    entryKeyRef.current = location.key;
    entryLineRef.current = urlLine;
    entryOursRef.current = pushedByUs(location.state);
  }
  const loadRef = useRef(0);
  // False from the moment the page starts unmounting: its own cleanup hides
  // the line after the route already changed, which must not touch the URL.
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadRef.current += 1;
    };
  }, []);

  // Store → URL, on transitions only: a line newly shown from the map pushes
  // its entry; a direction change replaces it; the line hidden by something
  // other than history (a city change, data deletion) drops the parameters
  // in place. Other store writes never touch history.
  useEffect(
    () =>
      useLineViewStore.subscribe((state, previous) => {
        if (!mountedRef.current) return;
        const current = locationRef.current;
        const shown = state.isVisible ? state.activeRouteId : null;
        const before = previous.isVisible ? previous.activeRouteId : null;
        if (shown !== null && shown !== before) {
          if (entryLineRef.current === shown) return; // opened by the entry itself
          entryLineRef.current = shown;
          entryOursRef.current = true;
          navigate(lineViewHref(shown, state.activeDirection), { state: LINE_VIEW_STATE });
        } else if (shown !== null && state.activeDirection !== previous.activeDirection) {
          if (Number(new URLSearchParams(current.search).get(DIR_PARAM) ?? 0) === state.activeDirection
            && new URLSearchParams(current.search).get(LINE_PARAM) === shown) return;
          navigate(lineViewHref(shown, state.activeDirection), {
            replace: true,
            state: entryOursRef.current ? LINE_VIEW_STATE : current.state,
          });
        } else if (shown === null && before !== null && entryLineRef.current !== null) {
          entryLineRef.current = null;
          navigate({ pathname: current.pathname, search: withoutLine(current.search) }, { replace: true });
        }
      }),
    [navigate],
  );

  // Back/forward in the browser: follow the entry at once. The router reports
  // the same change too, but inside a React transition that a busy map can
  // hold back for seconds; a closed line must not wait for it.
  useEffect(() => {
    const onPop = () => {
      const line = new URLSearchParams(window.location.search).get(LINE_PARAM);
      entryLineRef.current = line;
      entryOursRef.current = pushedByUs((window.history.state as { usr?: unknown } | null)?.usr);
      const store = useLineViewStore.getState();
      if (line === null) {
        loadRef.current += 1;
        if (store.isVisible) store.hideLine();
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // URL → store: back/forward and links. The entry names the line; show it
  // (once the timetable index is loaded) or hide it.
  useEffect(() => {
    const store = useLineViewStore.getState();
    if (urlLine === null) {
      loadRef.current += 1;
      if (store.isVisible) store.hideLine();
      return;
    }
    if (store.isVisible && store.activeRouteId === urlLine) {
      if (store.activeDirection !== urlDir) store.setDirection(urlDir);
      return;
    }
    if (!raptorIndex) return;
    const request = ++loadRef.current;
    void (async () => {
      const [route, patterns] = await Promise.all([
        captureCityData().gtfsRoutes.get(urlLine).catch(() => undefined),
        buildLinePatterns(urlLine).catch(() => []),
      ]);
      if (request !== loadRef.current || !mountedRef.current) return;
      if (!route || patterns.length === 0) {
        // Unknown line (another city's link, an old route): drop it.
        const current = locationRef.current;
        navigate({ pathname: current.pathname, search: withoutLine(current.search) }, { replace: true });
        return;
      }
      const direction = urlDir >= 0 && urlDir < patterns.length ? urlDir : 0;
      useLineViewStore.getState().showLine(route.id, route.shortName, route.color ?? null, patterns, direction);
    })();
  }, [urlLine, urlDir, raptorIndex, navigate]);
}
