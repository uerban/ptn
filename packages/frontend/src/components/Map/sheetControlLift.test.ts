import { describe, test, expect, beforeEach, afterEach } from "vitest";
import type * as maplibregl from "maplibre-gl";
import { controlLift, trackSheetControlLift } from "./sheetControlLift.ts";
import { useMapObstaclesStore } from "../../stores/mapObstaclesStore.ts";
import { OBSTACLES_REFRESH_EVENT, SHEET_DRAG_EVENT } from "../../hooks/useSheetResize.ts";

// iPhone 13 mini: 375px wide, map from y=44 to y=755; control column ~150px
// tall against the right edge.
const MAP = { top: 44, bottom: 755 };
const COLUMN = { left: 325, right: 365, height: 150 };
const sheet = (top: number) => ({ top, bottom: 755, left: 0, right: 375 });

describe("controlLift", () => {
  test("nothing in the way: controls stay at the bottom", () => {
    expect(controlLift(MAP, COLUMN, [])).toEqual({ lift: 0, hidden: false });
  });

  test("peek sheet: controls sit right on its edge", () => {
    expect(controlLift(MAP, COLUMN, [sheet(635)])).toEqual({ lift: 120, hidden: false });
  });

  test("half sheet: follows its measured top, not a fixed offset", () => {
    expect(controlLift(MAP, COLUMN, [sheet(349)])).toEqual({ lift: 406, hidden: false });
  });

  test("full sheet: no room above it, controls hide", () => {
    expect(controlLift(MAP, COLUMN, [sheet(25)]).hidden).toBe(true);
  });

  test("two sheets: the taller one wins", () => {
    expect(controlLift(MAP, COLUMN, [sheet(635), sheet(500)]).lift).toBe(255);
  });

  test("a card floating above the bottom edge lifts them over it", () => {
    const card = { top: 600, bottom: 739, left: 8, right: 367 };
    expect(controlLift(MAP, COLUMN, [card]).lift).toBe(155);
  });

  test("an overlay beside the column (the ETA chips) leaves them be", () => {
    const chips = { top: 680, bottom: 747, left: 0, right: 317 };
    expect(controlLift(MAP, COLUMN, [chips])).toEqual({ lift: 0, hidden: false });
  });

  test("a popup stacked on a sheet: they climb over both", () => {
    const popup = { top: 250, bottom: 380, left: 20, right: 355 };
    expect(controlLift(MAP, COLUMN, [sheet(400), popup]).lift).toBe(755 - 250);
  });

  test("hides when they would run into the overlays at the top, by their real edge", () => {
    const favorites = { top: 60, bottom: 110, left: 0, right: 375 };
    // 755 - 400 = 355 lift; column spans 250..400, clear of y=110.
    expect(controlLift(MAP, COLUMN, [favorites, sheet(400)]).hidden).toBe(false);
    // Column would span 100..250: into the favorites bar.
    expect(controlLift(MAP, COLUMN, [favorites, sheet(250)]).hidden).toBe(true);
  });
});

describe("trackSheetControlLift", () => {
  let container: HTMLDivElement;
  let corner: HTMLDivElement;
  let removeHandler: (() => void) | null;

  const rect = (r: { top: number; bottom: number; left: number; right: number }) =>
    () => ({ ...r, width: r.right - r.left, height: r.bottom - r.top, x: r.left, y: r.top }) as DOMRect;

  beforeEach(() => {
    useMapObstaclesStore.setState({ obstacles: new Map() });
    container = document.createElement("div");
    container.getBoundingClientRect = rect({ top: 44, bottom: 755, left: 0, right: 375 });
    corner = document.createElement("div");
    corner.className = "maplibregl-ctrl-bottom-right";
    corner.getBoundingClientRect = () => {
      const pad = parseFloat(corner.style.paddingBottom) || 0;
      return rect({ top: 605 - pad, bottom: 755, left: 315, right: 375 })();
    };
    const group = document.createElement("div");
    group.getBoundingClientRect = rect({ top: 605, bottom: 745, left: 325, right: 365 });
    corner.appendChild(group);
    container.appendChild(corner);
    removeHandler = null;
    const map = {
      getContainer: () => container,
      once: (_: string, fn: () => void) => {
        removeHandler = fn;
      },
    } as unknown as maplibregl.Map;
    trackSheetControlLift(map);
  });

  afterEach(() => removeHandler?.());

  test("follows the stored sheet rect, then the dragged sheet's live edge", () => {
    useMapObstaclesStore.getState().setObstacle("step-list", sheet(400));
    expect(corner.style.paddingBottom).toBe("355px");

    const drag = (top: number) =>
      window.dispatchEvent(new CustomEvent(SHEET_DRAG_EVENT, { detail: sheet(top) }));
    drag(400);
    drag(500);
    expect(corner.style.paddingBottom).toBe("255px");

    // Release: the store re-measures on the refresh event.
    useMapObstaclesStore.getState().setObstacle("step-list", sheet(500));
    window.dispatchEvent(new Event(OBSTACLES_REFRESH_EVENT));
    expect(corner.style.paddingBottom).toBe("255px");

    useMapObstaclesStore.getState().clearObstacle("step-list");
    expect(corner.style.paddingBottom).toBe("");
  });

  test("dragging moves a wrapper that carries more above the sheet by the same amount", () => {
    // Guidance alerts sit 60px above the step list inside its wrapper.
    useMapObstaclesStore.getState().setObstacle("step-list", sheet(340));
    window.dispatchEvent(new CustomEvent(SHEET_DRAG_EVENT, { detail: sheet(400) }));
    window.dispatchEvent(new CustomEvent(SHEET_DRAG_EVENT, { detail: sheet(450) }));
    expect(corner.style.paddingBottom).toBe(`${755 - 390}px`);
  });

  test("hides with no room left", () => {
    useMapObstaclesStore.getState().setObstacle("departure-sheet", sheet(100));
    expect(corner.style.visibility).toBe("hidden");
    useMapObstaclesStore.getState().setObstacle("departure-sheet", sheet(500));
    expect(corner.style.visibility).toBe("");
  });
});
