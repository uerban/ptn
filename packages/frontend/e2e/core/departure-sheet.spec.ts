import { test, expect, type Page } from "@playwright/test";
import { mockApiAtServiceTime } from "../helpers/mock-api";
import { seedNetworkDecisions } from "../helpers/setup-complete";

/** Navigate to map, zoom into fixture center, click a marker and open the departure sheet. */
async function openSheet(page: Page, beforeCard?: () => Promise<void>) {
  // This suite asserts on `fixtures/departures.json` content (the "Centras"
  // line group, the LIVE badge, the cancelled strikethrough, predicted-vs-
  // scheduled times), which only the LEGACY /api/departures path produces.
  //
  // It was already testing the legacy path before the schedule-tile mocks
  // existed — the tile requests fell through, the read path failed, and the
  // cascade dropped to legacy on every run. That was invisible. Now the tile
  // path works by default, so this suite states its dependency explicitly
  // rather than relying on the tile path being broken.
  //
  // FOLLOW-UP: the RT-dependent assertions here (LIVE / cancelled / predicted)
  // are therefore covered ONLY on the legacy path. Covering them on the tile
  // path needs rt-tile fixture trips carrying delaySeconds/cancelled — see
  // e2e/helpers/schedule-tile-fixture.ts `buildFixtureRtTile`, which currently
  // returns an empty overlay.
  await mockApiAtServiceTime(page, { scheduleTile: "unavailable" });
  await page.goto("/");

  // Wait for __ptnMap to be available
  await page.waitForFunction(() => (window as any).__ptnMap !== undefined, {
    timeout: 15_000,
  });

  // Wait for stops-source to be POPULATED (not just registered). The source
  // is created with an empty FeatureCollection before stops arrive from the
  // preloader; gating on `getSource() !== undefined` lets `jumpTo` race the
  // data, leaving no `.stop-marker-container` to wait for. Pattern lifted
  // from stops-cache-poisoning.spec.ts.
  await page.waitForFunction(
    () => {
      const map = (window as any).__ptnMap;
      if (!map || !map.getSource("stops-source")) return false;
      return map.querySourceFeatures("stops-source").length > 0;
    },
    { timeout: 15_000, polling: 200 }
  );

  // Jump to fixture center at zoom 17 so station card markers appear
  await page.evaluate(() => {
    (window as any).__ptnMap.jumpTo({
      center: [25.2797, 54.6872],
      zoom: 17,
    });
  });

  // Wait for at least one stop marker to appear (container has zero size so use 'attached')
  await page.locator(".stop-marker-container").first().waitFor({ state: "attached", timeout: 10_000 });

  await beforeCard?.();
  // Click the visible card inside the marker container
  await page.locator(".stop-marker-container .cursor-pointer").first().click();

  const popup = page.locator('[data-testid="stop-popup"]');
  await expect(popup).toBeVisible({ timeout: 10_000 });

  // Click "See all" to open the departure sheet
  await popup.getByRole("button", { name: /see all/i }).click();

  // Wait for the sheet to appear
  await expect(page.locator('[data-testid="departure-sheet"]')).toBeVisible({
    timeout: 10_000,
  });
}

test.describe("Departure sheet @mock-api", () => {
  test("shows stop name in header", async ({ page }) => {
    await openSheet(page);

    const sheet = page.locator('[data-testid="departure-sheet"]');
    const stopName = sheet.locator('[data-testid="sheet-stop-name"]');

    await expect(stopName).toBeVisible();
    await expect(stopName).not.toHaveText("");
  });

  test("shows LIVE badge when real-time data is present", async ({ page }) => {
    await openSheet(page);

    const sheet = page.locator('[data-testid="departure-sheet"]');

    // Fixture t1 has predictedTime, so a LIVE badge should appear
    await expect(sheet.getByText("LIVE")).toBeVisible({ timeout: 5_000 });
  });

  test("shows cancelled departures with strikethrough", async ({ page }) => {
    await openSheet(page);

    const sheet = page.locator('[data-testid="departure-sheet"]');

    // Fixture t4 is cancelled — its row should have a line-through element
    await expect(sheet.locator(".line-through").first()).toBeVisible({
      timeout: 5_000,
    });
  });

  test("map controls ride on the sheet's measured edge, during a drag too", async ({ page }) => {
    await openSheet(page);
    const sheet = page.locator('[data-testid="departure-sheet"]');

    // Gap between the sheet's top and the lowest map control above it.
    const gap = () =>
      page.evaluate(() => {
        const sheetTop = document
          .querySelector('[data-testid="departure-sheet"]')!
          .getBoundingClientRect().top;
        const corner = document.querySelector(".maplibregl-ctrl-bottom-right")!;
        const bottoms = [...corner.children]
          .map((el) => el.getBoundingClientRect())
          .filter((r) => r.height > 0)
          .map((r) => r.bottom);
        return sheetTop - Math.max(...bottoms);
      });
    const onEdge = async () => {
      await expect.poll(gap).toBeGreaterThanOrEqual(0);
      await expect.poll(gap).toBeLessThanOrEqual(12);
    };

    await onEdge();

    // Mid-drag: the controls follow the sheet's live edge, not where it was.
    const handle = sheet.getByTestId("sheet-handle");
    const box = (await handle.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 60);
    await page.mouse.move(x, y + 120);
    await expect.poll(async () => (await handle.boundingBox())?.y ?? box.y).toBeGreaterThan(box.y);
    await onEdge();
    await page.mouse.up();
    await onEdge();

    // Check that the tap actually cycles the preset before measuring its edge.
    const draggedPreset = await sheet.getAttribute("data-sheet-height");
    await handle.click();
    await expect(sheet).not.toHaveAttribute("data-sheet-height", draggedPreset!);
    await onEdge();
  });

  test("close button dismisses the sheet", async ({ page }) => {
    await openSheet(page);

    const sheet = page.locator('[data-testid="departure-sheet"]');
    await expect(sheet).toBeVisible();

    // Click the close button
    await sheet.getByRole("button", { name: /close/i }).click();

    await expect(sheet).not.toBeVisible({ timeout: 5_000 });
  });

  test("expanded row shows scheduled time with minute countdown", async ({ page }) => {
    await openSheet(page);

    const sheet = page.locator('[data-testid="departure-sheet"]');

    // Expand the first line group by clicking its toggle button (identified by data-testid)
    const firstGroup = sheet.locator('[data-testid="line-group-toggle"]', { hasText: /Fabijoniškės|Centras|Pilaitė/i }).first();
    await firstGroup.click();

    // Verify schedule rows appear with data-testid
    const scheduleRows = sheet.locator('[data-testid="schedule-row"]');
    await expect(scheduleRows.first()).toBeVisible({ timeout: 5_000 });

    // Verify scheduled-time shows clock format (HH:MM)
    const scheduledTime = sheet.locator('[data-testid="scheduled-time"]').first();
    await expect(scheduledTime).toBeVisible();
    const timeText = await scheduledTime.textContent();
    expect(timeText).toMatch(/\d{1,2}:\d{2}/);

    // Verify countdown shows minutes format (not absolute time)
    const row = scheduleRows.first();
    const rowText = await row.textContent();
    expect(rowText).toMatch(/\d+\s*min|Due/);
  });

  test("expanded row shows predicted time when real-time data differs", async ({ page }) => {
    await openSheet(page);

    const sheet = page.locator('[data-testid="departure-sheet"]');

    // Fixture route "2" (t3) has predictedTime different from scheduledTime with 180s delay
    // Find and expand the line group for route "2"
    const route2Button = sheet.locator('[data-testid="line-group-toggle"]', { hasText: /Centras/i }).first();
    await route2Button.click();

    // Wait for schedule rows to appear
    const scheduleRows = sheet.locator('[data-testid="schedule-row"]');
    await expect(scheduleRows.first()).toBeVisible({ timeout: 5_000 });

    // Fixture t3 has delaySeconds=180 and different predicted/scheduled times
    // so predicted-time should be visible on that row
    const predictedTime = sheet.locator('[data-testid="predicted-time"]');
    await expect(predictedTime.first()).toBeVisible({ timeout: 5_000 });

    // Verify it shows clock format
    const predText = await predictedTime.first().textContent();
    expect(predText).toMatch(/\d{1,2}:\d{2}/);
  });
});

test.describe("Departure sheet without live departures @mock-api", () => {
  test("labels the times and asks before showing live times", async ({ page }) => {
    await seedNetworkDecisions(page, { "operator.realtime": "denied" });
    const departureCalls: string[] = [];
    page.on("request", (request) => {
      if (/\/api\/[^/]+\/departures(-for-stop)?(\?|$)/.test(request.url())) departureCalls.push(request.url());
    });
    await openSheet(page);

    const sheet = page.locator('[data-testid="departure-sheet"]');
    const notice = sheet.getByTestId("live-times-notice");
    await expect(notice).toHaveAttribute("data-state", "unavailable");
    await expect(sheet.getByText("LIVE", { exact: true })).toBeHidden();
    expect(departureCalls).toEqual([]);

    await notice.getByTestId("show-live-times").click();
    const disclosure = sheet.getByTestId("flow-disclosure");
    await expect(disclosure).toBeVisible();
    await expect(disclosure).toContainText("This app's server");
    expect(departureCalls).toEqual([]);

    await disclosure.getByRole("button", { name: "Show live times" }).click();
    await expect(sheet.getByText("LIVE", { exact: true })).toBeVisible({ timeout: 5_000 });
    expect(departureCalls.length).toBeGreaterThan(0);
    await expect(sheet.getByTestId("live-times-notice")).toBeHidden();
  });

  test("activating a stop card never asks for location", async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __geoCalls: number };
      w.__geoCalls = 0;
      const geo = navigator.geolocation;
      const get = geo.getCurrentPosition.bind(geo);
      const watch = geo.watchPosition.bind(geo);
      geo.getCurrentPosition = (...args: Parameters<Geolocation["getCurrentPosition"]>) => {
        w.__geoCalls += 1;
        return get(...args);
      };
      geo.watchPosition = (...args: Parameters<Geolocation["watchPosition"]>) => {
        w.__geoCalls += 1;
        return watch(...args);
      };
    });
    let before = -1;
    await openSheet(page, async () => {
      before = await page.evaluate(() => (window as unknown as { __geoCalls: number }).__geoCalls);
    });
    const after = await page.evaluate(
      () => (window as unknown as { __geoCalls: number }).__geoCalls,
    );
    expect(after).toBe(before);
  });
});
