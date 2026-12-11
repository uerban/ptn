import { expect, test } from "@playwright/test";
import { setFixedDate } from "../helpers/fixed-date";
import { mockApi, PTB_MATCHED_FIXED_TIME, PTB_MATCHED_STOP_QUERY } from "../helpers/mock-api";

test.use({ timezoneId: "Europe/Vilnius" });

test("superseded Search signals the posted plan and skips its queued service-time read @mock-api", async ({ page }) => {
  await mockApi(page, { routingFixture: "ptb-matched" });
  await setFixedDate(page, PTB_MATCHED_FIXED_TIME);
  await page.addInitScript(({ leaveNowUnix }) => {
    const BrowserWorker = globalThis.Worker;
    const calls: string[] = [];
    const cancellations: number[] = [];
    const plans: number[] = [];
    let release: (() => void) | null = null;
    let held = false;
    Object.assign(window, { queueProbe: { calls, cancellations, plans, held: () => held, release: () => release?.() } });
    globalThis.Worker = class extends BrowserWorker {
      constructor(url: URL | string, options?: WorkerOptions) {
        super(url, options);
        const planIds = new Set<number>();
        this.addEventListener("message", event => {
          if (held || !planIds.has(event.data?.id)) return;
          held = true;
          event.stopImmediatePropagation();
          release = () => this.dispatchEvent(new MessageEvent("message", { data: event.data }));
        });
        const post = this.postMessage.bind(this);
        this.postMessage = (message, transfer: Transferable[] = []) => {
          if (message.op === "plan") {
            planIds.add(message.id);
            plans.push(message.id);
          }
          if (message.op === "cancel") cancellations.push(message.id);
          // The opt-in Arrive By toolbar also resolves its window start after
          // results render. Count only reads for the fixed Leave Now departure.
          if (message.op === "plan" || (message.op === "resolveTime" && message.departureUnix === leaveNowUnix)) {
            calls.push(message.op);
          }
          post(message, transfer);
        };
      }
    };
  }, { leaveNowUnix: PTB_MATCHED_FIXED_TIME.getTime() / 1000 });

  await page.goto(`/search?${PTB_MATCHED_STOP_QUERY}`);
  const marks = () => page.evaluate(() => performance.getEntriesByName("ptn:search-start").length);
  await page.waitForFunction(() => (window as any).queueProbe.held(), undefined, { timeout: 30_000 });
  const start = await marks();
  const swap = page.getByRole("button", { name: "Swap origin and destination" });
  await swap.click();
  await expect.poll(marks).toBeGreaterThan(start);
  await page.waitForTimeout(500);
  const reverseStart = await marks();
  await swap.click();
  await expect.poll(marks).toBeGreaterThan(reverseStart);
  await expect.poll(() => page.evaluate(() => {
    const { plans, cancellations } = (window as any).queueProbe;
    return plans.length === 1 && cancellations.length === 1 && cancellations[0] === plans[0];
  })).toBe(true);
  await page.evaluate(() => (window as any).queueProbe.release());
  await expect(page.getByTestId("itinerary-card").first()).toBeVisible({ timeout: 20_000 });
  const calls = await page.evaluate(() => (window as any).queueProbe.calls);
  console.log("Search worker operations", calls);
  expect(calls).toEqual(["resolveTime", "plan", "resolveTime", "plan"]);
});
