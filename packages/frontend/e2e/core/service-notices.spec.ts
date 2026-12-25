// Special-service notices: the server announces a notices file on the bundle
// response, the app fetches it once and marks the rides it covers. A city
// with no notices header makes no request.
import { test, expect } from "@playwright/test";
import { mockApi, PTB_MATCHED_FIXED_TIME, PTB_MATCHED_STOP_QUERY } from "../helpers/mock-api";
import { setFixedDate } from "../helpers/fixed-date";

const NOTICES = {
  schemaVersion: 1,
  notices: [{
    id: "vilnius-free-day", city: true, kind: "free", free: true,
    windows: [{ start: "2020-01-01T00:00:00Z", end: "2035-01-01T00:00:00Z" }],
    displayUntil: "2034-12-31", icon: "🎄", source: "https://operator.example/free",
    text: { en: "Free rides on the city's day" },
  }],
};

test.describe("Service notices @mock-api", () => {
  test("route results and nearby departures mark a free ride", async ({ page }) => {
    const calls: string[] = [];
    page.on("request", (r) => { if (r.url().includes("/notices/fetch")) calls.push(r.url()); });
    await mockApi(page, { routingFixture: "ptb-matched", notices: NOTICES });
    await setFixedDate(page, PTB_MATCHED_FIXED_TIME);

    await page.goto(`/search?${PTB_MATCHED_STOP_QUERY}`);
    await expect(page.getByTestId("itinerary-card").first()).toBeVisible({ timeout: 20_000 });
    const badge = page.getByTestId("service-notice-badge").first();
    await expect(badge).toBeVisible({ timeout: 10_000 });
    await expect(badge).toContainText("🎄");
    await expect(badge).toHaveAttribute("title", "Free ride: Free rides on the city's day");
    expect(calls.length).toBeGreaterThan(0);
    for (const url of calls) expect(new URL(url).search).toBe("");
  });

  test("the home screen lists the special service, the operator's page in City updates", async ({ page }) => {
    await mockApi(page, { notices: NOTICES });
    await page.goto("/");
    const list = page.getByTestId("special-services");
    await expect(list).toBeVisible({ timeout: 20_000 });
    await expect(list).toContainText("Special lines this season");
    await expect(list).not.toContainText("Free rides on the city's day");
    await list.getByTestId("special-services-toggle").click();
    await expect(list).toContainText("Free rides on the city's day");
    await expect(list.getByRole("link", { name: /Operator page/ })).toHaveCount(0);

    await list.getByRole("link", { name: "All city updates" }).click();
    await expect(page).toHaveURL(/\/updates$/);
    const item = page.getByTestId("city-update").filter({ hasText: "Free rides on the city's day" });
    await expect(item).toContainText("Free ride");
    await expect(item.getByRole("link", { name: /Operator page/ })).toHaveAttribute("href", "https://operator.example/free");
  });

  test("Settings → City updates → a line on the map → back returns to City updates", async ({ page }) => {
    await mockApi(page, {
      notices: {
        schemaVersion: 1,
        notices: [{
          id: "vilnius-xmas", routeIds: ["3G"], kind: "seasonal", free: false,
          windows: [{ start: "2020-01-01T00:00:00Z", end: "2035-01-01T00:00:00Z" }],
          displayUntil: "2034-12-31", icon: "🎄", source: "https://operator.example/xmas", text: { en: "Christmas bus" },
        }],
      },
    });
    await page.goto("/");
    await expect(page.getByTestId("special-services")).toBeVisible({ timeout: 20_000 });

    await page.getByRole("link", { name: "Settings" }).first().click();
    const entry = page.getByTestId("city-updates-entry");
    await expect(entry).toContainText("City updates · Vilnius");
    await expect(entry).toContainText("Ongoing: 1");
    await entry.click();

    const updates = page.getByTestId("city-updates");
    await expect(updates.getByTestId("city-updates-now")).toContainText("Line 3G: Christmas bus");
    await expect(updates.getByTestId("city-update-route")).toHaveAttribute("href", "/line/3G");
    await updates.getByTestId("city-update-show-line").click();

    await expect(page.getByTestId("line-view-close")).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveURL(/[?&]line=3G/);
    await page.getByTestId("line-view-close").click();
    await expect(page).toHaveURL(/\/updates$/);
    await expect(page.getByTestId("city-updates-now")).toContainText("Christmas bus");

    // System back from the line view lands on City updates too.
    await page.getByTestId("city-update-show-line").click();
    await expect(page.getByTestId("line-view-close")).toBeVisible({ timeout: 10_000 });
    await page.goBack();
    await expect(page).toHaveURL(/\/updates$/);
  });

  test("a special line opens on the map, labelled, and closing it returns to the list", async ({ page }) => {
    await mockApi(page, {
      notices: {
        schemaVersion: 1,
        notices: [{
          id: "vilnius-xmas", routeIds: ["3G"], kind: "seasonal", free: false,
          windows: [{ start: "2020-01-01T00:00:00Z", end: "2035-01-01T00:00:00Z" }],
          displayUntil: "2034-12-31", icon: "🎄", source: "https://operator.example/xmas", text: { en: "Christmas bus" },
        }],
      },
    });
    await page.goto("/");
    const list = page.getByTestId("special-services");
    await expect(list).toBeVisible({ timeout: 20_000 });
    await list.getByTestId("special-services-toggle").click();
    await list.getByRole("button", { name: "Show line 3G on the map" }).click();

    await expect(page.getByTestId("line-view-close")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("line-view-notices")).toContainText("Christmas bus");
    await expect(list).toBeHidden();

    await page.getByTestId("line-view-close").click();
    await expect(page.getByTestId("line-view-close")).toHaveCount(0);
    await expect(list.getByTestId("special-services-toggle")).toHaveAttribute("aria-expanded", "true");
    await expect(list).toContainText("Christmas bus");
  });

  test("hiding the list keeps it hidden after a reload", async ({ page }) => {
    await mockApi(page, { notices: NOTICES });
    await page.goto("/");
    const list = page.getByTestId("special-services");
    await expect(list).toBeVisible({ timeout: 20_000 });
    await list.getByTestId("special-services-hide").click();
    await expect(list).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("ptn-hidden-notices"))).toBe('{"vilnius":["vilnius-free-day"]}');
    await page.reload();
    await expect(page.getByRole("link", { name: "Map", exact: true })).toBeVisible({ timeout: 20_000 });
    // Notices load from cache or network after the shell; give them time to show.
    await page.waitForTimeout(2_000);
    await expect(page.getByTestId("special-services")).toHaveCount(0);
  });

  test("no notices header, no request and no badge", async ({ page }) => {
    const calls: string[] = [];
    page.on("request", (r) => { if (r.url().includes("/notices/fetch")) calls.push(r.url()); });
    await mockApi(page, { routingFixture: "ptb-matched" });
    await setFixedDate(page, PTB_MATCHED_FIXED_TIME);
    await page.goto(`/search?${PTB_MATCHED_STOP_QUERY}`);
    await expect(page.getByTestId("itinerary-card").first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("service-notice-badge")).toHaveCount(0);
    expect(calls).toEqual([]);
  });
});
