import { expect, test, type Page } from "@playwright/test";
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
      // The dev server mounts the panel twice, so the request may be seen twice.
      await expect.poll(() => transitousRequests).toBeGreaterThan(0);
      await expect(page.getByTestId("routing-mode-indicator")).toContainText("Routing on server");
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

async function openProviderFixture(page: Page, provider: "operator" | "transitous", excludedModes: string[] = []) {
  await mockApi(page, { routingFixture: "ptb-matched" });
  const flow = provider === "operator" ? "operator.remote-routing" : "external.remote-routing@transitous";
  await seedNetworkDecisions(page, { [flow]: "allowed" });
  await setFixedDate(page, PTB_MATCHED_FIXED_TIME);
  await page.addInitScript(({ provider, excludedModes }) => {
    document.addEventListener("readystatechange", () => {
      localStorage.setItem("ptn-settings", JSON.stringify({
        state: { routingMode: "remote-primary", routingProvider: provider, excludedModes },
        version: 0,
      }));
    }, { once: true });
  }, { provider, excludedModes });
}

for (const provider of ["operator", "transitous"] as const) {
  test(`keeps saved mode exclusions local with ${provider} selected @mock-api`, async ({ page }) => {
    await openProviderFixture(page, provider, ["BUS"]);
    let requests = 0;
    await page.route(/\/api\/(?:[^/]+\/)?plan(?:\?|$)/, route => {
      requests++;
      return route.fulfill({ json: [] });
    });
    await page.goto(`/search?${PTB_MATCHED_STOP_QUERY}`);
    await expect(page.getByText("Use on-device planning with route filters.")).toBeVisible();
    await expect(page.getByText(/No routes found/)).toBeVisible();
    await expect(page.getByTestId("routing-mode-indicator")).toHaveCount(0);
    expect(requests).toBe(0);
  });
}
