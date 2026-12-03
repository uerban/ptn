import { test, expect } from "@playwright/test";
import { mockApi } from "../helpers/mock-api";

const CITY_ID = "vilnius";

const POI_CURATED = {
  id: "poi-dworzec-curated",
  cityId: CITY_ID,
  name: "Dworzec Glowny",
  geoBucket: "5476_2538",
  aliases: { pl: ["Gdansk Glowny"], en: ["Gdansk Central Station"] },
  category: "landmark",
  lat: 54.7561,
  lon: 25.38,
  source: "curated" as const,
  rankBoost: 1.0,
  tier: "strict",
  wikidataId: "Q800296",
};

const POI_OSM = {
  id: "poi-dworzec-osm",
  cityId: CITY_ID,
  name: "Dworzec Glowny",
  geoBucket: "5476_2538",
  aliases: {},
  category: "transit_entrance",
  lat: 54.7558,
  lon: 25.38,
  source: "osm" as const,
  rankBoost: 0.3,
  tier: "strict",
  osmId: "node/987654",
};

async function seedTestData(page: import("@playwright/test").Page) {
  await page.evaluate(async (entries) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("ptn");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const tx = db.transaction("poiIndex", "readwrite");
      for (const entry of entries) tx.objectStore("poiIndex").put(entry);
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }, [POI_CURATED, POI_OSM]);
}

test.describe("Duplicate-name disambiguation @offline", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(
      testInfo.project.name !== "offline",
      "Requires offline project with service workers enabled",
    );
  });

  test("search 'Dworzec Glowny' returns grouped stop, curated POI above OSM", async ({
    page,
  }) => {
    await mockApi(page);

    await page.goto("/");

    await page.waitForFunction(
      async () => {
        const reg = await navigator.serviceWorker?.getRegistration();
        return (
          reg?.active?.state === "activated" ||
          reg?.waiting?.state === "installed"
        );
      },
      { timeout: 15_000 },
    );
    await page.waitForTimeout(3000);

    await seedTestData(page);

    await page.goto("/search", { waitUntil: "domcontentloaded" });

    const toInput = page.getByRole("searchbox", { name: "Where to?" });
    await toInput.fill("Dworzec Glowny");
    await page.waitForTimeout(600);

    const options = page.getByRole("option");
    await expect(options).toHaveCount(3);
    await expect(page.getByRole("option", { name: "Dworzec Glowny 3 stops" })).toBeVisible();

    const labels = await options.allTextContents();
    expect(labels.join(" ")).not.toMatch(/Dworzec Glowny 0[123]/);
    const curatedIndex = labels.findIndex((label) => label.includes("Gdansk Central Station"));
    const osmIndex = labels.findIndex((label) => label.includes("POI"));
    expect(curatedIndex).toBeGreaterThanOrEqual(0);
    expect(osmIndex).toBeGreaterThan(curatedIndex);
  });

  test("curated POI alias match ranks above OSM duplicate name", async ({
    page,
  }) => {
    await mockApi(page);

    await page.goto("/");

    await page.waitForFunction(
      async () => {
        const reg = await navigator.serviceWorker?.getRegistration();
        return (
          reg?.active?.state === "activated" ||
          reg?.waiting?.state === "installed"
        );
      },
      { timeout: 15_000 },
    );
    await page.waitForTimeout(3000);

    await seedTestData(page);

    await page.goto("/search", { waitUntil: "domcontentloaded" });

    // Search by English alias that only the curated entry has
    const toInput = page.getByRole("searchbox", { name: "Where to?" });
    await toInput.fill("Central Station");
    await page.waitForTimeout(600);

    const options = page.getByRole("option");
    await expect(options).toHaveCount(1);
    await expect(options.first()).toHaveAccessibleName("Dworzec Glowny Gdansk Central Station");
  });
});
