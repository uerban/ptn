import type * as maplibregl from "maplibre-gl";
import { useMapObstaclesStore, type ObstacleRect } from "../../stores/mapObstaclesStore.ts";
import { OBSTACLES_REFRESH_EVENT, SHEET_DRAG_EVENT } from "../../hooks/useSheetResize.ts";

/** Space kept between the control column and an overlay above it, in px. */
const GAP = 8;

type Rect = ObstacleRect;

/** The bottom-right control column, at its natural (unlifted) size. */
export interface ControlColumn {
  left: number;
  right: number;
  height: number;
}

export interface ControlLift {
  /** padding-bottom for `.maplibregl-ctrl-bottom-right`. */
  lift: number;
  /** Hide the controls: the overlays leave no room for them. */
  hidden: boolean;
}

/**
 * Where the bottom-right controls go, from the overlays' measured rects: the
 * column starts at the map's bottom edge and moves up past every overlay it
 * would collide with (a bottom sheet at any height, a card floating above
 * the bottom edge, a popup stacked over a sheet), until it sits in free
 * space. Overlays beside the column (the ETA chips, which clear it
 * themselves) don't move it. When the free space left runs out at the map's
 * top, or into the overlays up there, the controls hide.
 */
export function controlLift(
  map: Pick<Rect, "top" | "bottom">,
  column: ControlColumn,
  obstacles: readonly Rect[],
): ControlLift {
  const beside = (o: Rect) => o.right <= column.left || o.left >= column.right;
  const candidates = obstacles.filter((o) => o.bottom > o.top && !beside(o));
  let bottom = map.bottom;
  for (;;) {
    const top = bottom - column.height;
    // Under an overlay: the column's own bottom margin keeps it off the
    // overlay's top edge. Over one: keep GAP below the overlay's bottom.
    const hits = candidates.filter((o) => o.top < bottom && o.bottom + GAP > top);
    if (hits.length === 0) break;
    const next = Math.min(...hits.map((o) => o.top));
    // Every pass moves strictly up past at least one overlay, so this ends.
    if (next >= bottom) break;
    bottom = next;
  }
  const lift = Math.max(0, map.bottom - bottom);
  return { lift, hidden: bottom - column.height < map.top };
}

/** Measures the control column, ignoring the lift currently applied. */
function measureColumn(corner: HTMLElement): ControlColumn {
  const box = corner.getBoundingClientRect();
  const applied = parseFloat(corner.style.paddingBottom) || 0;
  // The expanded attribution spans most of the map width: only the buttons
  // decide which overlays are in the column's way. A control that is
  // `display: none` (the compass at north) reports an empty rect.
  const attrib = corner.querySelector(".maplibregl-ctrl-attrib");
  const buttons = [...corner.children]
    .filter((el) => el !== attrib)
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.right > r.left);
  const left = buttons.length ? Math.min(...buttons.map((r) => r.left)) : box.left;
  const right = buttons.length ? Math.max(...buttons.map((r) => r.right)) : box.right;
  return { left, right, height: Math.max(0, box.height - applied) };
}

/**
 * During a sheet drag obstacle tracking pauses, so the stored rects show the
 * sheet where the drag began. Moves the overlay that holds the dragged sheet
 * (its MapObstacle wrapper, which may carry more above the sheet, such as
 * guidance alerts) by how far the sheet's top has moved.
 */
function withDraggedSheet(
  obstacles: readonly Rect[],
  start: Rect,
  now: Rect,
): Rect[] {
  const dy = now.top - start.top;
  return obstacles.map((o) =>
    Math.abs(o.bottom - start.bottom) <= 1 &&
    o.left <= start.left + 1 &&
    o.right >= start.right - 1 &&
    o.top <= start.top + 1
      ? { ...o, top: o.top + dy }
      : o,
  );
}

/**
 * Keeps the bottom-right controls clear of the overlays on the map, fed by
 * the `MapObstacle` rects (already tracked through ResizeObserver, so every
 * frame of a sheet's height transition) and by the dragged sheet's live
 * position, which obstacle tracking skips. Re-measures when the map or the
 * control column resizes. Stops when the map is removed.
 */
export function trackSheetControlLift(
  map: Pick<maplibregl.Map, "getContainer" | "once">,
): void {
  const container = map.getContainer();
  const corner = container.querySelector<HTMLElement>(".maplibregl-ctrl-bottom-right");
  if (!corner) return;

  let drag: { start: Rect; now: Rect } | null = null;

  const apply = () => {
    let obstacles = [...useMapObstaclesStore.getState().obstacles.values()];
    if (drag) obstacles = withDraggedSheet(obstacles, drag.start, drag.now);
    const { lift, hidden } = controlLift(
      container.getBoundingClientRect(),
      measureColumn(corner),
      obstacles,
    );
    const padding = lift > 0 ? `${lift}px` : "";
    if (corner.style.paddingBottom !== padding) corner.style.paddingBottom = padding;
    const visibility = hidden ? "hidden" : "";
    if (corner.style.visibility !== visibility) corner.style.visibility = visibility;
  };

  const onDrag = (e: Event) => {
    const rect = (e as CustomEvent<Rect>).detail;
    drag = drag ? { start: drag.start, now: rect } : { start: rect, now: rect };
    apply();
  };
  // A drag ends with a refresh: back to the stored rects, which the same
  // event is re-measuring.
  const onRefresh = () => {
    drag = null;
    apply();
  };
  window.addEventListener(SHEET_DRAG_EVENT, onDrag);
  window.addEventListener(OBSTACLES_REFRESH_EVENT, onRefresh);

  const unsubscribe = useMapObstaclesStore.subscribe((state, prev) => {
    if (state.obstacles !== prev.obstacles) apply();
  });

  // The map's own size (viewport, bottom nav) and the column's (compass
  // shown, attribution expanded, a control added) change the room left.
  // The lift itself is padding, which no observed box reports.
  let resize: ResizeObserver | null = null;
  let mutations: MutationObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(apply);
    resize = observer;
    observer.observe(container);
    const observeChildren = () => {
      for (const el of corner.children) observer.observe(el);
    };
    observeChildren();
    mutations = new MutationObserver(() => {
      observeChildren();
      apply();
    });
    mutations.observe(corner, { childList: true });
  }

  apply();

  map.once("remove", () => {
    unsubscribe();
    window.removeEventListener(SHEET_DRAG_EVENT, onDrag);
    window.removeEventListener(OBSTACLES_REFRESH_EVENT, onRefresh);
    resize?.disconnect();
    mutations?.disconnect();
  });
}
