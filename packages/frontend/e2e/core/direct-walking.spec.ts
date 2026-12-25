import { expect, test } from "@playwright/test";
import { mockApi } from "../helpers/mock-api";
import { mockWalkGraph } from "../helpers/walk-graph-fixture";
import { REF_FIXED_TIME } from "./route-overlay-refUrl";

for (const offline of [false, true]) {
  test(`walking the whole way can be chosen and followed ${offline ? "offline" : "online"} @mock-api`, async ({ page, context }) => {
    await context.setGeolocation({ latitude: 54.68, longitude: 25.28 });
    await page.clock.setFixedTime(REF_FIXED_TIME);
    await mockApi(page, { catalogNow: REF_FIXED_TIME });
    const graphRequests = await mockWalkGraph(page);
    await page.goto("/search?toLat=54.68&toLon=25.281&toName=Pedestrian%20fixture");

    // The fixture's one street is 64 m long.
    const card = page.getByTestId("itinerary-card").filter({ hasText: "64 m walk" });
    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(card).toContainText("0 transfers");
    expect(graphRequests.some((path) => path.endsWith("/walk-graph.ptwg.br"))).toBe(true);

    if (offline) {
      // Load the guidance page once: a cold offline start needs the service
      // worker, which the dev server does not have.
      await card.click();
      await expect(page.getByTestId("leg-row")).toHaveCount(1);
      await page.goBack();
      await expect(card).toBeVisible();
      // Mocked routes answer even when the context is offline; abort them too.
      await page.route("**/*", (route) => route.abort("internetdisconnected"));
      await context.setOffline(true);
    }

    await card.click();
    await expect(page.getByTestId("leg-row")).toHaveCount(1);
    await page.waitForFunction(() => {
      const map = (window as unknown as { __ptnMap?: { getSource(id: string): unknown } }).__ptnMap;
      return !!map?.getSource("guidance-leg-0") && !map.getSource("guidance-leg-1");
    });
  });
}
