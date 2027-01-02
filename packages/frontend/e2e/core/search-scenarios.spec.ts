/**
 * Whole trips in the scenario city (`fixtures/scenario-city.mjs`), as a rider
 * would search for them. Each expected time can be read off that timetable.
 * `tools/search-oracle/oracle.test.mjs` checks the engines on the same feed
 * exhaustively; these specs check that the app shows what the engines found.
 */
import { expect, test, type Page } from "@playwright/test";
import { mockApi } from "../helpers/mock-api";
import { decideAfterSetup } from "../helpers/setup-complete";
import { waitForActiveServiceWorker } from "../helpers/service-worker";

test.use({ timezoneId: "Europe/Vilnius", locale: "en-GB" });

const TUESDAY = "2026-12-22";
const arriveByRequired = process.env.PTN_ARRIVE_BY_EXPERIMENT === "1";

/** Open Search for a stop pair at a Vilnius winter time (`HH:MM`), or at an instant. */
async function search(page: Page, from: string, to: string, time: string, date = TUESDAY, settings: object = {}) {
  const now = new Date(time.includes("T") ? time : `${date}T${time}:00+02:00`);
  const remotePlans: string[] = [];
  page.on("request", (request) => {
    if (/\/plan$/.test(new URL(request.url()).pathname)) remotePlans.push(request.url());
  });
  await page.clock.setFixedTime(now);
  await mockApi(page, { routingFixture: "scenario-city", catalogNow: now, catalogShapes: "absent" });
  await page.addInitScript((state) => {
    if (!localStorage.getItem("ptn-settings")) {
      localStorage.setItem("ptn-settings", JSON.stringify({ state: { gpsMode: "disabled", ...state }, version: 0 }));
    }
  }, settings);
  await page.goto(`/search?fromStopId=${from}&toStopId=${to}`);
  return { cards: page.getByTestId("itinerary-card"), remotePlans };
}

/** Times in the browser's 12-hour or 24-hour form, without the day period. */
const span = (from: string, to: string) => new RegExp(`${from}( [AP]M)? → ${to}`);

const LEAVE_NOW: { name: string; trip: Parameters<typeof search> extends [Page, ...infer R] ? R : never;
  cards: { span: [string, string]; has?: string[]; lacks?: string[] }[] }[] = [
  { name: "gets off before the loop and walks the last part", trip: ["bridge", "gate", "08:00"],
    cards: [{ span: ["08:00", "08:10"], has: ["375 m walk", "0 transfers"] }] },
  { name: "stays on the same vehicle when the far stop is the destination", trip: ["bridge", "station", "08:00"],
    cards: [{ span: ["08:00", "08:09"], has: ["0 transfers"], lacks: ["m walk"] }] },
  { name: "shows the direct ride beside the quicker change", trip: ["university", "outlet", "08:00"],
    cards: [{ span: ["08:00", "08:16"], has: ["1 transfer"] }, { span: ["08:10", "08:32"], has: ["0 transfers"] }] },
  { name: "waits for the next line instead of offering a one-minute change", trip: ["university", "lake", "08:00"],
    cards: [{ span: ["08:00", "08:25"], has: ["11m wait"] }] },
  { name: "counts no transfer when the vehicle continues as another line", trip: ["fort", "airport", "08:00"],
    cards: [{ span: ["08:05", "08:40"], has: ["13", "26", "0 transfers"] }] },
  { name: "does not board where only alighting is allowed", trip: ["station", "university", "08:40"],
    cards: [{ span: ["08:45", "09:10"], has: ["6"], lacks: ["88"] }] },
  { name: "finds last night's service after midnight", trip: ["station", "lake", "00:05", "2026-12-26"],
    cards: [{ span: ["(?:00|12):10", "(?:00|12):35"], has: ["N1"] }] },
  { name: "shows local time on the morning the clocks go forward", trip: ["bridge", "station", "2027-03-28T08:00:00+03:00"],
    cards: [{ span: ["08:00", "08:09"] }] },
  { name: "shows local time on the morning the clocks go back", trip: ["bridge", "station", "2027-10-31T08:00:00+02:00"],
    cards: [{ span: ["08:00", "08:09"] }] },
];

test.describe("Leave now @mock-api", () => {
  for (const { name, trip, cards: expected } of LEAVE_NOW) {
    test(name, async ({ page }) => {
      const { cards, remotePlans } = await search(page, ...trip);
      await expect(cards).toHaveCount(expected.length, { timeout: 20_000 });
      for (const [i, card] of expected.entries()) {
        await expect(cards.nth(i)).toContainText(span(...card.span));
        for (const text of card.has ?? []) await expect(cards.nth(i)).toContainText(text);
        for (const text of card.lacks ?? []) await expect(cards.nth(i)).not.toContainText(text);
      }
      expect(remotePlans).toEqual([]);
    });
  }

  test("says so when the holiday timetable has no service", async ({ page }) => {
    const { cards, remotePlans } = await search(page, "fort", "airport", "08:00", "2026-12-25");
    await expect(page.getByText(/No routes found/)).toBeVisible({ timeout: 20_000 });
    await expect(cards).toHaveCount(0);
    expect(remotePlans, "asking a server is the rider's choice").toEqual([]);
  });

  test("puts the direct ride first when the rider prefers fewer transfers", async ({ page }) => {
    const { cards } = await search(page, "university", "outlet", "08:00");
    await expect(cards).toHaveCount(2, { timeout: 20_000 });
    await page.getByTestId("sort-summary").click();
    await page.getByTestId("sort-fewest_transfers").click();
    await expect(cards.first()).toContainText("0 transfers");
    await expect(cards.first()).toContainText(span("08:10", "08:32"));
  });

  test("swapping the ends plans the way back", async ({ page }) => {
    const { cards } = await search(page, "station", "university", "08:40");
    await expect(cards.first()).toContainText(span("08:45", "09:10"), { timeout: 20_000 });
    await page.getByRole("button", { name: "Swap origin and destination" }).click();
    // Line 89 passes the station, but only takes passengers for the airport.
    // The way back rides through and returns on line 88.
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText(span("08:50", "09:45"));
    await expect(cards.first()).toContainText("1 transfer");
  });
});

test("a cancelled first ride offers the best way from now @mock-api", async ({ page }) => {
  test.skip(process.env.E2E_PREVIEW === "1" || !!process.env.E2E_BASE_URL, "Live data is set through the dev server's modules");
  const { cards, remotePlans } = await search(page, "bridge", "station", "07:55");
  await expect(cards.first()).toContainText(span("08:00", "08:09"), { timeout: 20_000 });
  const help = page.getByTestId("missed-departure-help");
  await expect(help).toHaveCount(0);

  await page.evaluate(async () => {
    const store = "/src/stores/rtStore.ts";
    const { useRtStore } = await import(/* @vite-ignore */ store);
    useRtStore.setState({ updates: new Map([["7", [
      { tripId: "7-weekday-480", delaySeconds: 0, cancelled: true, receivedAt: Date.now() }]]]) });
  });
  await expect(help).toContainText(/7 at 08:10.*arrive 08:19/);
  expect(remotePlans).toEqual([]);
  await help.click();
  await expect(page.getByTestId("trip-start-confirm").or(page.getByTestId("guidance-step-list")).first()).toBeVisible();
});

test.describe("Replanning during guidance @mock-api", () => {
  test.skip(process.env.E2E_PREVIEW === "1" || !!process.env.E2E_BASE_URL, "Live data is set through the dev server's modules");

  /** Report one trip, as a realtime poll would. */
  const report = (page: Page, route: string, tripId: string, update: { delaySeconds?: number; cancelled?: boolean }) =>
    page.evaluate(async ({ route, tripId, update }) => {
      const store = "/src/stores/rtStore.ts";
      const { useRtStore } = await import(/* @vite-ignore */ store);
      useRtStore.setState({ updates: new Map([[route, [
        { tripId, delaySeconds: 0, cancelled: false, ...update, receivedAt: Date.now() }]]]) });
    }, { route, tripId, update });

  async function startFirst(page: Page, cards: ReturnType<Page["getByTestId"]>) {
    await expect(cards.first()).toBeVisible({ timeout: 20_000 });
    await cards.first().click();
    const explainer = page.getByTestId("trip-start-confirm");
    await expect(explainer.or(page.getByTestId("guidance-step-list")).first()).toBeVisible();
    if (await explainer.isVisible()) await explainer.click();
    await expect(page.getByTestId("guidance-step-list")).toBeVisible();
  }

  test("offers the next way when the ride ahead is cancelled", async ({ page }) => {
    const { cards, remotePlans } = await search(page, "bridge", "station", "07:55");
    await startFirst(page, cards);
    const replan = page.getByTestId("guidance-replan");
    await expect(replan).toHaveCount(0);
    await report(page, "7", "7-weekday-480", { cancelled: true });
    await expect(replan).toContainText("7 is not running");
    await expect(replan).toContainText(/7 at 08:10.*arrive 08:19/);
    await replan.getByRole("button", { name: "Switch" }).click();
    await expect(replan).toHaveCount(0);
    await expect(page.getByTestId("guidance-step-list")).toContainText("08:19");
    expect(remotePlans).toEqual([]);
  });

  test("offers another line for one part of the route and takes it", async ({ page }) => {
    const { cards, remotePlans } = await search(page, "university", "outlet", "07:55");
    await startFirst(page, cards);
    const steps = page.getByTestId("guidance-step-list");
    const other = page.getByTestId("ride-alternatives");
    // Only from the hospital does another line do the same part.
    await expect(other).toHaveCount(1);
    await expect(other.getByRole("button")).toHaveText([/^36 08:10 → 08:18$/]);
    await other.getByRole("button").click();
    await expect(steps.getByTestId("leg-row").nth(1)).toContainText("36");
    await expect(steps).toContainText(/Arrive 08:18/);
    await expect(other.getByRole("button")).toHaveText([/^34 08:09 → 08:16$/]);
    await other.getByRole("button").click();
    await expect(steps).toContainText(/Arrive 08:16/);
    expect(remotePlans).toEqual([]);
  });

  test("offers a late bus the server knows about, once the rider allowed asking it", async ({ page }) => {
    const { cards } = await search(page, "bridge", "station", "07:55");
    await decideAfterSetup(page, { "operator.remote-routing": "allowed" });
    const asked: Record<string, unknown>[] = [];
    await page.route(/\/api\/[^/]+\/plan$/, (route) => {
      asked.push(route.request().postDataJSON());
      // The 07:50 is 14 minutes late: its timetabled time has passed.
      return route.fulfill({ json: [{ boardSecs: 29_040, alightSecs: 29_580, transfers: 0, legs: [{
        type: "transit", from_stop_id: "bridge", to_stop_id: "station", depart_secs: 29_040, arrive_secs: 29_580,
        route_id: "7", trip_id: "7-weekday-470", mode: "BUS", board_stop_idx: 0, alight_stop_idx: 2,
        intermediate_stops: 1, appliedDelaySeconds: 840 }] }] });
    });
    await startFirst(page, cards);
    expect(asked).toEqual([]);
    await report(page, "7", "7-weekday-480", { cancelled: true });
    const replan = page.getByTestId("guidance-replan");
    await expect(replan).toContainText(/7 at 08:04.*arrive 08:13/);
    expect(asked).toEqual([expect.objectContaining({ live: true, date: "20261222" })]);
    await replan.getByRole("button", { name: "Switch" }).click();
    await expect(page.getByTestId("guidance-step-list")).toContainText("08:13");
  });

  test("keeps the phone's own answer when the server does not reply", async ({ page }) => {
    const { cards } = await search(page, "bridge", "station", "07:55");
    await decideAfterSetup(page, { "operator.remote-routing": "allowed" });
    await page.route(/\/api\/[^/]+\/plan$/, () => { /* never answered */ });
    await startFirst(page, cards);
    await report(page, "7", "7-weekday-480", { cancelled: true });
    await expect(page.getByTestId("guidance-replan")).toContainText(/7 at 08:10.*arrive 08:19/, { timeout: 15_000 });
  });

  test("keeps the ride under way and plans the rest when a late bus loses the change", async ({ page }) => {
    const { cards, remotePlans } = await search(page, "university", "outlet", "08:00");
    await startFirst(page, cards);
    await page.clock.setFixedTime(new Date(`${TUESDAY}T08:02:00+02:00`));
    // Line 33 now reaches the hospital at 08:11; line 34 left at 08:09.
    await report(page, "33", "33-weekday-480", { delaySeconds: 300 });
    const replan = page.getByTestId("guidance-replan");
    await expect(replan).toContainText("You'll likely miss 34", { timeout: 15_000 });
    await expect(replan).toContainText("Best way now");
    await expect(replan).not.toContainText("Get off at");
    // It leaves at 08:05. What was offered at the stop no longer fits.
    await page.clock.setFixedTime(new Date(`${TUESDAY}T08:06:00+02:00`));
    await expect(replan).toContainText("Get off at Hospital", { timeout: 15_000 });
    await expect(replan).toContainText(/34 at 08:19.*arrive 08:26/);
    await replan.getByRole("button", { name: "Switch" }).click();
    await expect(replan).toHaveCount(0);
    await expect(page.getByTestId("guidance-step-list")).toContainText("33");
    await expect(page.getByTestId("guidance-step-list")).toContainText("08:26");
    expect(remotePlans).toEqual([]);
  });
});

/** Ask to arrive by a time and wait for the finished answer. */
async function arriveBy(page: Page, time: string, date = TUESDAY) {
  const when = page.getByTestId("when-summary");
  await when.click();
  const mode = page.getByRole("button", { name: "Arrive by", exact: true });
  test.skip(!arriveByRequired && await mode.count() === 0, "This build does not include Arrive By");
  await mode.click();
  await page.getByTestId("arrive-by-date").fill(date);
  await page.getByTestId("arrive-by-time").fill(time);
  await page.getByTestId("arrive-by-apply").click();
  const results = page.getByTestId("arrive-by-results");
  await expect(results).toHaveAttribute("data-status", "complete", { timeout: 25_000 });
  return results.getByTestId("itinerary-card");
}

test.describe("Arrive by @mock-api", () => {
  test("leaves as late as the deadline allows and keeps the direct ride", async ({ page }) => {
    const { cards } = await search(page, "university", "outlet", "07:00");
    await expect(cards.first()).toBeVisible({ timeout: 20_000 });
    const options = await arriveBy(page, "09:00");
    await expect(options.first()).toContainText(span("08:40", "08:56"));
    await expect(options.filter({ hasText: "0 transfers" }).first()).toContainText(span("08:10", "08:32"));
  });

  test("a ride that arrives one minute late is not offered", async ({ page }) => {
    const { cards } = await search(page, "bridge", "station", "07:00");
    await expect(cards.first()).toBeVisible({ timeout: 20_000 });
    // Line 7 arrives at 08:09 and 07:59.
    const options = await arriveBy(page, "08:08");
    await expect(options.first()).toContainText(span("07:50", "07:59"));
    await expect(options.filter({ hasText: span("08:00", "08:09") })).toHaveCount(0);
  });

  test("a ride that arrives exactly at the deadline is offered", async ({ page }) => {
    const { cards } = await search(page, "bridge", "station", "07:00");
    await expect(cards.first()).toBeVisible({ timeout: 20_000 });
    await expect((await arriveBy(page, "08:09")).first()).toContainText(span("08:00", "08:09"));
  });

  test("a deadline after midnight uses the evening's night service", async ({ page }) => {
    const { cards } = await search(page, "station", "lake", "23:30", "2026-12-25");
    await expect(cards.first()).toBeVisible({ timeout: 20_000 });
    const options = await arriveBy(page, "01:40", "2026-12-26");
    await expect(options.first()).toContainText(span("0?1:10", "0?1:35"));
  });
});

test("a reload offers to continue the journey @mock-api", async ({ page }) => {
  // The 08:00 ride leaves this minute; the next one can still be caught.
  const { cards } = await search(page, "bridge", "gate", "08:01", TUESDAY, { scheduleMode: true, tripNotificationsEnabled: false });
  await cards.first().click({ timeout: 20_000 });
  const guidance = page.getByTestId("text-guidance");
  const explainer = page.getByTestId("trip-start-explainer");
  await expect(explainer.or(guidance).first()).toBeVisible();
  if (await explainer.isVisible()) await page.getByTestId("trip-start-confirm").click();
  await expect(guidance).toBeVisible();

  await page.reload();
  await expect(page.getByRole("heading", { name: "Continue journey" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByLabel("Current leg")).toContainText("Green Bridge → Market");
  await page.getByRole("button", { name: "Continue journey" }).click();
  if (await explainer.isVisible()) await page.getByTestId("trip-start-confirm").click();
  await expect(guidance).toBeVisible();
  await expect(page.getByRole("heading", { name: "Continue journey" })).toHaveCount(0);

  await page.reload();
  await page.getByRole("button", { name: "Discard saved journey" }).click();
  await page.reload();
  await expect(page.getByRole("link", { name: "Settings" }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Continue journey" })).toHaveCount(0);
});

test("a day of travel works with the network off @offline", async ({ page, context }, testInfo) => {
  test.skip(testInfo.project.name !== "offline", "Requires built PWA with service workers enabled");
  test.setTimeout(90_000);
  const { cards } = await search(page, "bridge", "gate", "08:00");
  await expect(cards.first()).toContainText(span("08:00", "08:10"), { timeout: 20_000 });
  await waitForActiveServiceWorker(page);
  // The first visit is not controlled by the service worker; the next one is.
  await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await expect(cards.first()).toContainText(span("08:00", "08:10"), { timeout: 20_000 });

  await context.setOffline(true);
  // Fixtures must not answer for a network that is off.
  await page.route("**/*", (route) => route.abort("internetdisconnected"));
  await context.route("**/*", (route) => route.abort("internetdisconnected"));

  // A trip never searched before, after losing everything held in memory.
  await page.goto("/search?fromStopId=university&toStopId=outlet", { waitUntil: "domcontentloaded" });
  await expect(cards).toHaveCount(2, { timeout: 20_000 });
  await expect(cards.first()).toContainText(span("08:00", "08:16"));
  await expect((await arriveBy(page, "09:00")).first()).toContainText(span("08:40", "08:56"));

  // The walk at the end comes from the saved walking table.
  await page.goto("/search?fromStopId=bridge&toStopId=gate", { waitUntil: "domcontentloaded" });
  await expect(cards.first()).toContainText("375 m walk", { timeout: 20_000 });
});
