// The line view is a history entry over whatever was open: closing it (its
// button or browser back) brings back the stop popup and the map position.
import { test, expect, type Page } from "@playwright/test";
import { mockApiAtServiceTime } from "../helpers/mock-api";

type MapHandle = {
  getSource: (id: string) => unknown;
  querySourceFeatures: (id: string) => unknown[];
  jumpTo: (opts: { center: number[]; zoom: number }) => void;
  getCenter: () => { lng: number; lat: number };
  getZoom: () => number;
};
const camera = (page: Page) =>
  page.evaluate(() => {
    const map = (window as unknown as { __ptnMap: MapHandle }).__ptnMap;
    const c = map.getCenter();
    return { lng: Number(c.lng.toFixed(5)), lat: Number(c.lat.toFixed(5)), zoom: Number(map.getZoom().toFixed(2)) };
  });

async function openStopPopup(page: Page) {
  await mockApiAtServiceTime(page);
  await page.goto("/");
  await page.waitForFunction(() => {
    const map = (window as unknown as { __ptnMap?: MapHandle }).__ptnMap;
    return !!map && !!map.getSource("stops-source") && map.querySourceFeatures("stops-source").length > 0;
  }, undefined, { timeout: 15_000, polling: 200 });
  await page.evaluate(() => {
    (window as unknown as { __ptnMap: MapHandle }).__ptnMap.jumpTo({ center: [25.2797, 54.6872], zoom: 17 });
  });
  await page.locator(".stop-marker-container").first().waitFor({ state: "attached", timeout: 10_000 });
  await page.locator(".stop-marker-container .cursor-pointer").first().click();
  const popup = page.getByTestId("stop-popup");
  await expect(popup.getByTestId("line-card").first()).toBeVisible({ timeout: 10_000 });
  return popup;
}

test.describe("Line view back @mock-api", () => {
  test("closing the line brings back the stop popup and the map position", async ({ page }) => {
    const popup = await openStopPopup(page);
    const stopName = await popup.getByTestId("popup-stop-name").textContent();
    const before = await camera(page);

    await popup.getByTestId("line-card").first().click();
    await expect(page.getByTestId("line-view-close")).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveURL(/[?&]line=/);
    await expect(page.getByTestId("stop-popup")).toHaveCount(0);

    await page.getByTestId("line-view-close").click();
    await expect(page.getByTestId("line-view-close")).toHaveCount(0);
    await expect(page).not.toHaveURL(/[?&]line=/);
    await expect(page.getByTestId("popup-stop-name")).toHaveText(stopName ?? "");
    expect(await camera(page)).toEqual(before);
  });

  test("browser back closes the line and brings back the stop popup", async ({ page }) => {
    const popup = await openStopPopup(page);
    await popup.getByTestId("line-card").first().click();
    await expect(page.getByTestId("line-view-close")).toBeVisible({ timeout: 10_000 });

    await page.goBack();
    await expect(page.getByTestId("line-view-close")).toHaveCount(0);
    await expect(page.getByTestId("stop-popup")).toBeVisible();
  });

  test("a line link opens the line, and closing it leaves the map", async ({ page }) => {
    const popup = await openStopPopup(page);
    await popup.getByTestId("line-card").first().click();
    await expect(page).toHaveURL(/[?&]line=/);
    const href = page.url();

    await page.goto(href);
    await expect(page.getByTestId("line-view-close")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("line-view-close").click();
    await expect(page.getByTestId("line-view-close")).toHaveCount(0);
    await expect(page).not.toHaveURL(/[?&]line=/);
    await expect(page).toHaveURL(/\/$/);
  });
});
