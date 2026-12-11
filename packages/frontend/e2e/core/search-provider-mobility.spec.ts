import { expect, test } from "@playwright/test";
import { setFixedDate } from "../helpers/fixed-date";
import { mockApi, PTB_MATCHED_FIXED_TIME, PTB_MATCHED_STOP_QUERY } from "../helpers/mock-api";
import { seedNetworkDecisions } from "../helpers/setup-complete";

test.use({ timezoneId: "Europe/Vilnius" });

for (const { profile, mode } of [
  { profile: "default", mode: "remote-primary" },
  { profile: "wheelchair", mode: "remote-primary" },
  { profile: "bicycle", mode: "provider-fallback" },
] as const) {
  test(`Transitous eligibility respects ${profile} in ${mode} @mock-api`, async ({ page }) => {
    await mockApi(page, { routingFixture: "ptb-matched" });
    await seedNetworkDecisions(page, { "external.remote-routing@transitous": "allowed" });
    await setFixedDate(page, PTB_MATCHED_FIXED_TIME);
    await page.addInitScript(({ profile, mode }) => {
      document.addEventListener("readystatechange", () => {
        localStorage.setItem("ptn-settings", JSON.stringify({
          state: { routingMode: mode, routingProvider: "transitous", mobilityProfile: profile },
          version: 0,
        }));
      }, { once: true });
    }, { profile, mode });

    let transitousRequests = 0;
    await page.route(/\/api\/plan\?.*\badapter=motis\b/, async route => {
      transitousRequests++;
      await route.fulfill({ status: 503, json: { error: "fixture Transitous unavailable" } });
    });
    if (mode === "provider-fallback") {
      await page.route("**/*.wasm", route =>
        route.request().url().includes("brotli") ? route.fallback() : route.fulfill({ status: 503 }));
    }

    await page.goto(`/search?${PTB_MATCHED_STOP_QUERY}`);
    if (profile === "default") {
      await expect.poll(() => transitousRequests).toBe(1);
      return;
    }
    if (mode === "provider-fallback") {
      await expect(page.getByTestId("engine-error")).toBeVisible();
    } else {
      await expect(page.getByTestId("itinerary-card").first()).toBeVisible();
    }
    expect(transitousRequests).toBe(0);
  });
}

test("operator-first Search renders the pt-serve wire itinerary @mock-api", async ({ page }) => {
  await mockApi(page, { routingFixture: "ptb-matched" });
  await seedNetworkDecisions(page, { "operator.remote-routing": "allowed" });
  await setFixedDate(page, PTB_MATCHED_FIXED_TIME);
  await page.addInitScript(() => {
    document.addEventListener("readystatechange", () => {
      localStorage.setItem("ptn-settings", JSON.stringify({
        state: { routingMode: "remote-primary", routingProvider: "operator" },
        version: 0,
      }));
    }, { once: true });
  });

  await page.route(/\/api\/[^/]+\/plan$/, route => route.fulfill({ json: [{
    boardSecs: 28800, alightSecs: 29400, transfers: 0,
    legs: [{
      type: "transit", from_stop_id: "S1", to_stop_id: "S3",
      depart_secs: 28800, arrive_secs: 29400, mode: "BUS",
      route_id: "R1", trip_id: "T2", board_stop_idx: 0, alight_stop_idx: 2,
      intermediate_stops: 1,
    }],
  }] }));

  const planned = page.waitForResponse(/\/api\/[^/]+\/plan$/);
  await page.goto(`/search?${PTB_MATCHED_STOP_QUERY}`);
  expect((await planned).ok()).toBe(true);
  await expect(page.getByTestId("itinerary-card")).toHaveCount(1);
  // The local router would offer the earlier 07:00 fixture trip.
  await expect(page.getByTestId("itinerary-card")).toContainText(/0?8:00/);
});
