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
      await expect.poll(() => transitousRequests).toBe(1);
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

test("vision-impaired Search keeps the rider pace on-device @mock-api", async ({ page }) => {
  await mockApi(page, { routingFixture: "ptb-matched" });
  await seedNetworkDecisions(page, { "external.remote-routing@transitous": "allowed" });
  await setFixedDate(page, PTB_MATCHED_FIXED_TIME);
  await page.addInitScript(() => {
    document.addEventListener("readystatechange", () => {
      localStorage.setItem("ptn-settings", JSON.stringify({
        state: {
          routingMode: "remote-primary",
          routingProvider: "transitous",
          mobilityProfile: "vision_impaired",
          routeSearchVariant: "accessible",
          walkSpeedMps: 0.9,
        },
        version: 0,
      }));
    }, { once: true });
    const plans: { profile: string; speed: number }[] = [];
    Object.assign(window, { visionSearchPlans: plans });
    const NativeWorker = globalThis.Worker;
    globalThis.Worker = class extends NativeWorker {
      constructor(url: URL | string, options?: WorkerOptions) {
        super(url, options);
        const send = this.postMessage.bind(this);
        this.postMessage = (message, transfer: Transferable[] = []) => {
          if (message.op === "plan") {
            plans.push({ profile: message.query.mobilityProfile, speed: message.query.walkSpeedMps });
          }
          send(message, transfer);
        };
      }
    };
  });

  let transitousRequests = 0;
  await page.route(/\/api\/plan\?.*\badapter=motis\b/, async route => {
    transitousRequests++;
    await route.fulfill({ status: 503, json: { error: "fixture Transitous unavailable" } });
  });

  await page.goto(`/search?${PTB_MATCHED_STOP_QUERY}`);
  await expect(page.getByText("Vision-impaired profile", { exact: true })).toBeVisible();
  await expect(page.getByTestId("itinerary-card").first()).toBeVisible();
  const plans = await page.evaluate(() => (window as unknown as {
    visionSearchPlans: { profile: string; speed: number }[];
  }).visionSearchPlans);
  expect(plans).toContainEqual({ profile: "default", speed: 0.9 });
  await expect(page.getByTestId("routing-mode-indicator")).toHaveCount(0);
  expect(transitousRequests).toBe(0);
});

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

for (const provider of ["operator", "transitous"] as const) {
  test(`applying Arrive By aborts an in-flight ${provider} request @mock-api`, async ({ page }) => {
    test.skip(process.env.PTN_ARRIVE_BY_EXPERIMENT !== "1", "Requires the Arrive By build");
    await openProviderFixture(page, provider);
    const planUrl = provider === "operator" ? /\/api\/[^/]+\/plan$/ : /\/api\/plan\?.*\badapter=motis\b/;
    await page.addInitScript(pattern => {
      const planUrl = new RegExp(pattern);
      const fetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        if (typeof input === "string" && planUrl.test(input)) {
          init?.signal?.addEventListener("abort", () => {
            document.documentElement.dataset.providerPlanAborted = "true";
          }, { once: true });
        }
        return fetch(input, init);
      };
    }, planUrl.source);
    let finish!: () => void;
    const held = new Promise<void>(resolve => { finish = resolve; });
    await page.route(planUrl, async route => {
      await held;
      await route.fulfill({ json: [] }).catch(() => {});
    });
    try {
      const requested = page.waitForRequest(planUrl);
      await page.goto(`/search?${PTB_MATCHED_STOP_QUERY}`);
      await requested;
      await page.getByTestId("when-summary").click();
      await page.getByRole("button", { name: "Arrive by", exact: true }).click();
      await page.getByTestId("arrive-by-date").fill("2026-05-05");
      await page.getByTestId("arrive-by-time").fill("11:11");
      await page.getByTestId("arrive-by-apply").click();
      await expect(page.getByTestId("arrive-by-results")).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
      await expect(page.locator("html")).toHaveAttribute("data-provider-plan-aborted", "true");
    } finally {
      finish();
    }
  });
}

test.describe("Operator-first Search @mock-api", () => {
  test.beforeEach(async ({ page }) => { await openProviderFixture(page, "operator"); });

  test("renders the pt-serve wire itinerary", async ({ page }) => {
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

  test("recovers locally when an operator transfer fails validation", async ({ page }) => {
    let calls = 0;
    await page.route(/\/api\/[^/]+\/plan$/, route => {
      calls++;
      return route.fulfill({ json: [{
        boardSecs: 25200, alightSecs: 25800, transfers: 1,
        legs: [
          { type: "transit", from_stop_id: "S1", to_stop_id: "S2", depart_secs: 25200,
            arrive_secs: 25500, mode: "BUS", route_id: "R1", trip_id: "T1",
            board_stop_idx: 0, alight_stop_idx: 1, intermediate_stops: 0 },
          { type: "transit", from_stop_id: "S2", to_stop_id: "S3", depart_secs: 25400,
            arrive_secs: 25800, mode: "BUS", route_id: "R1", trip_id: "T2",
            board_stop_idx: 1, alight_stop_idx: 2, intermediate_stops: 0 },
        ],
      }] });
    });

    await page.goto(`/search?${PTB_MATCHED_STOP_QUERY}`);
    await expect(page.getByTestId("itinerary-card").first()).toContainText(/0?7:00/);
    await expect(page.getByTestId("routing-fallback-notice")).toContainText("Showing on-device routes");
    expect(calls).toBe(1);
  });

  test("does not search the operator behind applied Arrive By results", async ({ page }) => {
    test.skip(process.env.PTN_ARRIVE_BY_EXPERIMENT !== "1", "Requires the Arrive By build");
    const requests: string[] = [];
    await page.route(/\/api\/[^/]+\/plan$/, route => {
      requests.push(route.request().postDataJSON().entryStops[0].stopId);
      return route.fulfill({ json: [] });
    });
    await page.goto(`/search?${PTB_MATCHED_STOP_QUERY}`);
    await expect(page.getByTestId("server-no-route")).toBeVisible();
    expect(requests).toEqual(["S1"]);

    await page.getByTestId("when-summary").click();
    await page.getByRole("button", { name: "Arrive by", exact: true }).click();
    await page.getByTestId("arrive-by-date").fill("2026-05-05");
    await page.getByTestId("arrive-by-time").fill("11:11");
    await page.getByTestId("arrive-by-apply").click();
    const results = page.getByTestId("arrive-by-results");
    await expect(results).toHaveAttribute("data-status", "complete", { timeout: 15_000 });

    const attempts = () => page.evaluate(() => performance.getEntriesByName("ptn:arrive-by:effect").length);
    const beforeSwap = await attempts();
    await page.getByRole("button", { name: "Swap origin and destination" }).click();
    await expect.poll(attempts).toBeGreaterThan(beforeSwap);
    await expect(results).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
    expect(requests).toEqual(["S1"]);

    await page.getByTestId("when-summary").click();
    await page.getByRole("button", { name: "Leave", exact: true }).click();
    await expect.poll(() => requests).toEqual(["S1", "S3"]);
  });

  test("keeps a genuinely empty operator response terminal", async ({ page }) => {
    await page.route(/\/api\/[^/]+\/plan$/, route => route.fulfill({ json: [] }));
    await page.goto(`/search?${PTB_MATCHED_STOP_QUERY}`);
    await expect(page.getByTestId("server-no-route")).toBeVisible();
    await expect(page.getByTestId("itinerary-card")).toHaveCount(0);
    await expect(page.getByTestId("routing-fallback-notice")).toHaveCount(0);
  });
});
