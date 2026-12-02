// A line's page (`/line/:id`) says when it runs: the first and last departure
// of the day from the first stop of the direction shown, and the next few.
import { test, expect } from "@playwright/test";
import { mockApi } from "../helpers/mock-api";

test.describe("Line departures @mock-api", () => {
  test("a line's page shows its first, last and next departures", async ({ page }) => {
    // Reached the way a rider finds a special line: City updates → its timetable.
    await mockApi(page, {
      notices: {
        schemaVersion: 1,
        notices: [{
          id: "vilnius-xmas", routeIds: ["3G"], kind: "seasonal", free: false,
          windows: [{ start: "2020-01-01T00:00:00Z", end: "2035-01-01T00:00:00Z" }],
          displayUntil: "2034-12-31", source: "https://operator.example/xmas", text: { en: "Christmas bus" },
        }],
      },
    });
    await page.goto("/");
    const list = page.getByTestId("special-services");
    await list.getByTestId("special-services-toggle").click({ timeout: 20_000 });
    await list.getByRole("link", { name: "All city updates" }).click();
    await page.getByTestId("city-update-route").click();
    await expect(page).toHaveURL(/\/line\/3G$/);

    const departures = page.getByTestId("line-departures");
    await expect(departures).toBeVisible({ timeout: 15_000 });
    await expect(departures.getByRole("heading")).toContainText("Departures from");
    await expect(departures.getByTestId("line-departures-span")).toHaveText(/^(First .*\d:\d\d.* · Last .*\d:\d\d.*|No service today)$/);
    await expect(departures.getByTestId("line-departures-next").first()).toHaveText(/\d:\d\d( [AP]M)?$/);
  });

  test("a reload of the line's page waits for the timetable instead of saying the line is unknown", async ({ page }) => {
    await mockApi(page);
    await page.goto("/");
    await expect(page.getByRole("link", { name: "Settings" }).first()).toBeVisible({ timeout: 20_000 });
    await page.goto("/line/3G");
    await expect(page.getByTestId("line-departures")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Line not found")).toHaveCount(0);
  });
});
