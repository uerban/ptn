import { expect, test } from "@playwright/test";
import { mockApi, PTB_MATCHED_FIXED_TIME, PTB_MATCHED_STOP_QUERY } from "../helpers/mock-api.ts";
import { setFixedDate } from "../helpers/fixed-date.ts";

test("a platform of a big stop can be chosen and released @mock-api", async ({ page }) => {
  await mockApi(page, { routingFixture: "ptb-matched" });
  await setFixedDate(page, PTB_MATCHED_FIXED_TIME);
  await page.goto(`/search?${PTB_MATCHED_STOP_QUERY}`);
  const card = page.getByTestId("itinerary-card").first();
  await expect(card).toContainText("07:10");
  // Two plain stops: nothing to choose.
  await expect(page.getByTestId(/^platform-choice-/)).toHaveCount(0);

  await page.evaluate(async () => {
    const store = "/src/stores/routingStore.ts";
    const { useRoutingStore } = await import(/* @vite-ignore */ store);
    useRoutingStore.setState({
      destination: { kind: "stopGroup", stopIds: ["S2", "S3"], label: "Central", lat: 0, lon: 0 },
    });
  });
  const choice = page.getByRole("combobox", { name: "Arrival platform" });
  await expect(choice).toHaveValue("");
  await expect(choice.getByRole("option")).toHaveText([
    "Any platform",
    "Stop Two · 1 → Stop Three · 2 → Stop One",
    "Stop Three · 1 → Stop Three · 2 → Stop One",
  ]);
  await expect(card).toContainText("07:05");

  await choice.selectOption("S3");
  await expect(card).toContainText("07:10");
  await expect(choice).toHaveValue("S3");
  await expect(page.getByRole("searchbox").nth(1)).toHaveValue("Stop Three");

  // A wrong pick can be taken back without typing the stop again.
  await choice.selectOption("");
  await expect(card).toContainText("07:05");
  await expect(page.getByRole("searchbox").nth(1)).toHaveValue("Central");
});
