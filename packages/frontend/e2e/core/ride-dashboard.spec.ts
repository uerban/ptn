import { expect, test } from "@playwright/test";
import { mockApi, PTB_MATCHED_STOP_QUERY } from "../helpers/mock-api.ts";
import { setFixedDate } from "../helpers/fixed-date.ts";

test("aboard, guidance lists the stops ahead and the lines to change to @mock-api", async ({ page }) => {
  await mockApi(page, { routingFixture: "ptb-matched" });
  // The 08:00 ride reaches Stop Three at 08:10; line 2 leaves there at 09:00.
  await setFixedDate(page, new Date("2026-05-05T07:50:00+03:00"));
  await page.goto(`/search?${PTB_MATCHED_STOP_QUERY}`);
  await page.getByTestId("itinerary-card").first().click();
  await expect(page).not.toHaveURL(/\/search/);

  await page.evaluate(async () => {
    const store = "/src/stores/guidanceStore.ts";
    const { useGuidanceStore } = await import(/* @vite-ignore */ store);
    const { itinerary, enterRiderMode } = useGuidanceStore.getState();
    const ride = itinerary.legs.findIndex((leg: { tripId?: string }) => leg.tripId);
    useGuidanceStore.setState({ currentLegIndex: ride });
    enterRiderMode("navigation", itinerary.legs[ride].tripId);
  });

  await expect(page.getByText("Departure times from now")).toBeVisible();
  await expect(page.getByTestId("connecting-departures-S1")).toHaveCount(0);
  const middle = page.getByTestId("connecting-departures-S2");
  const last = page.getByTestId("connecting-departures-S3");
  await expect(page.getByText("Stop Two", { exact: true })).toBeVisible();
  await expect(page.locator("[data-destination]")).toHaveText("Stop Three");
  await expect(middle.getByTestId("connection-chip")).toContainText(["75"]);
  await expect(last.getByTestId("connection-chip")).toContainText(["70"]);
});
