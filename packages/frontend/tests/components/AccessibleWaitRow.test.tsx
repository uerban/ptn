import { useSettingsStore } from "../../src/stores/settingsStore.ts";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import "@testing-library/jest-dom";
import { AccessibleWaitRow } from "../../src/components/RouteResults/shared/AccessibleWaitRow.tsx";

describe("AccessibleWaitRow", () => {
  it("renders 'Wait {n} min at {stop}' for buffer wait", () => {
    const { getByText } = render(<AccessibleWaitRow minutes={3} stopName="Centre Stop" />);
    expect(getByText(/Wait 3 min at Centre Stop/i)).toBeInTheDocument();
  });

  it("renders for transfer wait (same component, different label semantics handled by caller)", () => {
    const { getByText } = render(<AccessibleWaitRow minutes={5} stopName="Junction" />);
    expect(getByText(/Wait 5 min at Junction/i)).toBeInTheDocument();
  });

  it("renders a long wait in hours and minutes", () => {
    const { getByText } = render(<AccessibleWaitRow minutes={306} stopName="Junction" />);
    expect(getByText("Wait 5 hours 6 minutes at Junction")).toBeInTheDocument();
  });

  it("respects the rider's minutes-only preference", () => {
    const previous = useSettingsStore.getState().waitMinutesOnly;
    useSettingsStore.setState({ waitMinutesOnly: true });
    try {
      const { getByText, unmount } = render(<AccessibleWaitRow minutes={306} stopName="Junction" />);
      expect(getByText("Wait 306 min at Junction")).toBeInTheDocument();
      unmount();
    } finally {
      useSettingsStore.setState({ waitMinutesOnly: previous });
    }
  });

  it("uses listitem role for screen readers", () => {
    const { getByRole } = render(<AccessibleWaitRow minutes={3} stopName="Centre Stop" />);
    expect(getByRole("listitem")).toBeInTheDocument();
  });
});
