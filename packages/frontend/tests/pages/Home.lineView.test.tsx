import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import { useState } from "react";
import { useLineViewStore } from "../../src/stores/lineViewStore.ts";
import type { LinePattern } from "../../src/stores/lineViewStore.ts";

/**
 * Minimal component that reproduces Home's popup/sheet coordination with the
 * line view without its heavy dependencies: the popup and sheet stay in state
 * while a line shows and are only hidden, so closing the line brings them
 * back (Home renders `popupStop && !lineViewVisible`, likewise the sheets).
 * The browser test `line-view-back.spec.ts` covers the real page.
 */
function TestCoordinator() {
  const lineViewVisible = useLineViewStore((s) => s.isVisible);
  const [popupStop] = useState<string | null>("stop-1");
  const [sheetStop] = useState<string | null>("stop-1");

  return (
    <div>
      <span data-testid="popup">{popupStop && !lineViewVisible ? popupStop : "none"}</span>
      <span data-testid="sheet">{sheetStop && !lineViewVisible ? sheetStop : "none"}</span>
    </div>
  );
}

const PATTERN: LinePattern = {
  directionId: 0,
  headsign: "Centre",
  stops: [
    { id: "s1", name: "A", location: { lat: 1, lon: 2 } },
    { id: "s2", name: "B", location: { lat: 3, lon: 4 } },
  ],
};

describe("Home line view coordination", () => {
  beforeEach(() => {
    useLineViewStore.getState().hideLine();
  });

  it("hides popup and sheet while a line shows and brings them back when it closes", () => {
    render(<TestCoordinator />);
    expect(screen.getByTestId("popup").textContent).toBe("stop-1");

    act(() => useLineViewStore.getState().showLine("R1", "1", null, [PATTERN]));
    expect(screen.getByTestId("popup").textContent).toBe("none");
    expect(screen.getByTestId("sheet").textContent).toBe("none");

    act(() => useLineViewStore.getState().showLine("R2", "2", null, [PATTERN]));
    expect(screen.getByTestId("popup").textContent).toBe("none");

    act(() => useLineViewStore.getState().hideLine());
    expect(screen.getByTestId("popup").textContent).toBe("stop-1");
    expect(screen.getByTestId("sheet").textContent).toBe("stop-1");
  });
});
