// Text planning and core use survive the things that can go wrong around
// them: no WebGL, storage that refuses writes, a privacy migration that cannot
// be saved, switching city, and entering on a deep link. No map dependency may
// block planning, and no failed privacy migration may block core use. The
// offline installed city runs under the service worker in offline.spec.ts.
import { test, expect, type Page } from "@playwright/test";
import {
  mockApi,
  PTB_MATCHED_FIXED_TIME,
  PTB_MATCHED_STOP_QUERY,
} from "../helpers/mock-api";
import { setFixedDate } from "../helpers/fixed-date";
import { openSetupOptions, startWithLevel } from "../helpers/setup-step";

test.use({ permissions: [] });

const BUILT = process.env.E2E_PREVIEW === "1" || !!process.env.E2E_BASE_URL;

async function expectPlanning(page: Page): Promise<void> {
  await page.goto(`/search?${PTB_MATCHED_STOP_QUERY}`);
  await expect(page.getByTestId("itinerary-card").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Something went wrong")).toHaveCount(0);
}

async function expectInApp(page: Page): Promise<void> {
  await expect(page.getByTestId("setup-shell")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Settings" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Something went wrong")).toHaveCount(0);
}

/** Make localStorage refuse writes to the matching keys, as a full disk does. */
async function refuseWrites(page: Page, keys: RegExp): Promise<void> {
  await page.addInitScript((source) => {
    const pattern = new RegExp(source);
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (this === window.localStorage && pattern.test(key)) {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }
      return setItem.call(this, key, value);
    };
  }, keys.source);
}

/** Lose the first answer to a matching request, as a poor connection does. */
async function loseOnce(page: Page, url: RegExp): Promise<() => boolean> {
  let lost = false;
  await page.route(url, (route) => {
    if (lost) return route.fallback();
    lost = true;
    return route.abort("connectionreset");
  });
  return () => lost;
}

test.describe("resilience @mock-api", () => {
  test("losing a file while setup is confirmed lets the rider confirm again", async ({ page }) => {
    test.skip(!BUILT, "The dev server loads this file at start-up");
    await mockApi(page, { setup: "fresh" });
    // Not fetched ahead, so that confirming has to ask for it.
    await page.route(/\/$/, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replace(/<link rel="modulepreload"[^>]*>/g, "") });
    });
    const lost = await loseOnce(page, /\/assets\/onboardingStore-[^/]+\.js$/);
    await page.goto("/");
    const city = page.getByRole("button", { name: /^Vilnius/ });
    const start = page.getByRole("button", { name: /^Continue with/ });
    await expect(city.or(start).first()).toBeVisible();
    if (await city.isVisible()) await city.click();
    await start.click();
    await expect.poll(lost).toBe(true);
    await expect(start).toBeEnabled();
    await start.click();
    await expectInApp(page);
  });

  for (const [name, url] of [
    ["a start-up file", /\/(assets\/appMain-[^/]+\.js|src\/appMain\.tsx)$/],
    ["the search page", /\/(assets\/Search-[^/]+\.js|src\/pages\/Search\.tsx)$/],
    ["the city list", /\/api\/cities$/],
    ["the search page's styles", /\/assets\/Search-[^/]+\.css$/],
  ] as const) {
    test(`losing ${name} once does not stop a journey search`, async ({ page }) => {
      test.skip(!url.source.includes("src") && !BUILT, "The dev server needs neither the city list nor style files");
      await mockApi(page, { routingFixture: "ptb-matched" });
      await setFixedDate(page, PTB_MATCHED_FIXED_TIME);
      const lost = await loseOnce(page, url);
      await expectPlanning(page);
      expect(lost()).toBe(true);
    });
  }

  test("without WebGL, Map mode still opens and plans a journey", async ({ page }) => {
    await page.addInitScript(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
        if (/webgl/i.test(type)) return null;
        return (getContext as (...args: unknown[]) => unknown).call(this, type, ...rest);
      } as typeof getContext;
    });
    await mockApi(page, { routingFixture: "ptb-matched" });
    await setFixedDate(page, PTB_MATCHED_FIXED_TIME);
    await page.goto("/");
    await expectInApp(page);
    await expectPlanning(page);
  });

  test("storage that refuses every write still completes setup and plans", async ({ page }) => {
    await mockApi(page, { setup: "fresh", routingFixture: "ptb-matched" });
    await setFixedDate(page, PTB_MATCHED_FIXED_TIME);
    await refuseWrites(page, /^ptn-/);
    await page.goto("/");
    await page.getByRole("button", { name: /^Vilnius/ }).click();
    await openSetupOptions(page);
    await page.getByRole("radio", { name: /Text mode/ }).check();
    await startWithLevel(page, "strict");
    await expectInApp(page);
    // Planning in the same session, without a reload that would lose setup.
    await page.getByRole("link", { name: "Settings" }).click();
    await page.evaluate((query) => {
      history.pushState({}, "", `/search?${query}`);
      dispatchEvent(new PopStateEvent("popstate"));
    }, PTB_MATCHED_STOP_QUERY);
    await expect(page.getByTestId("itinerary-card").first()).toBeVisible({ timeout: 20_000 });
  });

  test("a privacy migration that cannot be saved does not block core use", async ({ page }) => {
    await mockApi(page, { setup: "fresh", routingFixture: "ptb-matched" });
    await setFixedDate(page, PTB_MATCHED_FIXED_TIME);
    // An existing installation from before the update…
    await page.addInitScript(() => {
      if (!sessionStorage.getItem("seeded")) {
        sessionStorage.setItem("seeded", "1");
        localStorage.setItem("ptn-city", JSON.stringify({ state: { activeCity: { id: "vilnius" } }, version: 0 }));
        localStorage.setItem("ptn-settings", JSON.stringify({ state: { scheduleMode: true }, version: 0 }));
        localStorage.setItem("ptn-privacy", JSON.stringify({ state: { level: "enhanced" }, version: 0 }));
      }
    });
    // …whose new records cannot be written.
    await refuseWrites(page, /^ptn-(onboarding|network-decisions)$/);
    await page.goto("/");
    await expectInApp(page);
    await expect(page.locator("section[aria-label='Text mode']")).toBeVisible({ timeout: 15_000 });
    await expectPlanning(page);
  });

  test("switching city keeps the privacy choices and planning", async ({ page }) => {
    await mockApi(page, { realtime: "departures, alerts", routingFixture: "ptb-matched" });
    await setFixedDate(page, PTB_MATCHED_FIXED_TIME);
    await page.goto("/settings");
    const before = await page.evaluate(() => localStorage.getItem("ptn-network-decisions"));
    await page.getByRole("button", { name: /^Advanced/ }).click();
    const picker = page.getByRole("combobox", { name: "City to download" });
    const other = await picker.locator("option:not([value='vilnius'])").first().getAttribute("value");
    await picker.selectOption(other!);
    await page.getByRole("button", { name: "Open and download" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const state = JSON.parse(localStorage.getItem("ptn-city") ?? "{}").state;
          return state?.currentCityId ?? state?.activeCity?.id;
        }),
      )
      .toBe(other);
    expect(await page.evaluate(() => localStorage.getItem("ptn-network-decisions"))).toBe(before);
    await expect(page.getByTestId("setup-shell")).toHaveCount(0);
    await expectPlanning(page);
  });

  test("a deep link into a finished profile plans without passing through setup", async ({ page }) => {
    await mockApi(page, { routingFixture: "ptb-matched" });
    await setFixedDate(page, PTB_MATCHED_FIXED_TIME);
    await expectPlanning(page);
    await expect(page).toHaveURL(new RegExp(`/search\\?${PTB_MATCHED_STOP_QUERY}$`));
    await expect(page.getByTestId("setup-shell")).toHaveCount(0);
  });
});
