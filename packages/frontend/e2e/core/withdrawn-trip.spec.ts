import { expect, test } from "@playwright/test";
import { mockApi, PTB_MATCHED_FIXED_TIME, PTB_MATCHED_STOP_QUERY } from "../helpers/mock-api.ts";
import { setFixedDate } from "../helpers/fixed-date.ts";

test("a trip cancelled after the search does not start @mock-api", async ({ page }) => {
  await mockApi(page, { routingFixture: "ptb-matched" });
  await setFixedDate(page, PTB_MATCHED_FIXED_TIME);
  await page.goto(`/search?${PTB_MATCHED_STOP_QUERY}`);
  const card = page.getByTestId("itinerary-card").first();
  await expect(card).toBeVisible();

  const report = (cancelled: boolean) => page.evaluate(async (cancelled) => {
    const store = "/src/stores/rtStore.ts";
    const { useRtStore } = await import(/* @vite-ignore */ store);
    useRtStore.setState({ updates: new Map([["R1", ["T1", "T2"].map((tripId) => (
      { tripId, delaySeconds: 0, cancelled, receivedAt: Date.now() }))]]) });
  }, cancelled);

  await report(true);
  await card.click();
  await expect(page.getByTestId("trip-withdrawn")).toBeInViewport();
  await expect(page.getByTestId("trip-withdrawn")).toHaveText("This trip is cancelled");
  await expect(page).toHaveURL(/\/search/);

  await report(false);
  await card.click();
  await expect(page.getByTestId("trip-withdrawn")).toHaveCount(0);
});
