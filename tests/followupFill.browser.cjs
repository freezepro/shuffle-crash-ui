const assert = require("node:assert/strict");
const { chromium } = require("playwright");

// Run against a local production build. No dashboard credentials or real rounds are used.
async function main() {
  const origin = new URL(process.env.PREVIEW_URL || "http://127.0.0.1:3012").origin;
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    const rows = Array.from({ length: 200 }, (_, i) => ({
      gameIndex: 300 - i, multiplier: ({ 0: 1.03, 5: 17, 6: 1.03, 10: 45.56, 30: 252.67,
        44: 10, 45: 1.04, 59: 1048576.13 })[i] ?? 2,
      timestamp: "2026-10-01T12:00:00Z",
    }));
    await page.route("**/*", route => {
      const u = new URL(route.request().url());
      if (u.origin === origin) return route.continue();
      const json = u.pathname.endsWith("/auth/login") ? { success: true }
        : u.pathname.endsWith("/api/crash") ? { data: rows, total: 200, lastSeen: {} } : {};
      return route.fulfill({ json, headers: { "Access-Control-Allow-Origin": "*" } });
    });
    await page.addInitScript(() => {
      window.sources = [];
      window.EventSource = class extends EventTarget {
        static OPEN = 1; readyState = 1;
        constructor() { super(); window.sources.push(this); }
        close() { this.readyState = 2; }
      };
    });
    await page.goto(origin + "/dashboard");
    await page.getByPlaceholder("Password").fill("mock");
    await page.getByRole("button", { name: "Unlock" }).click();
    const hit = page.locator('[data-crash-followup="295"]');
    await hit.waitFor();
    const peak = await hit.evaluate(el => {
      const tile = el.parentElement;
      const fill = tile.getAnimations()[0];
      fill.pause(); fill.currentTime = 400;
      window.testTile = tile;
      const css = getComputedStyle(tile);
      return [css.backgroundColor, css.color, fill.effect.getTiming().iterations];
    });
    assert.deepEqual(peak, ["rgb(134, 255, 228)", "rgb(4, 25, 28)", 3]);
    assert.equal(await page.locator('[data-crash-followup="256"]').evaluate(el => {
      const tile = el.parentElement, fill = tile.getAnimations()[0];
      fill.finish();
      return getComputedStyle(tile).backgroundColor === tile.style.backgroundColor;
    }), true);
    await page.evaluate(() => {
      for (const s of window.sources) if (s.readyState === 1) s.dispatchEvent(new MessageEvent("new_game", {
        data: JSON.stringify({ gameIndex: 301, multiplier: 3.23, timestamp: "2026-10-01T12:01:00Z" }),
      }));
    });
    await hit.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.testTile.isConnected && window.testTile.getAnimations().length === 0), true);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload(); await hit.waitFor();
    assert.deepEqual(await hit.evaluate(el => [el.getAnimations().length, el.parentElement.getAnimations().length]), [0, 0]);
    console.log("Fill, text contrast colors, natural finish, interrupted highlight and reduced motion verified.");
    const verifyRows = async count => {
      const tiles = page.getByTestId("crash-history-tile");
      await page.waitForFunction(n => document.querySelectorAll('[data-testid="crash-history-tile"]').length === n, count * 10);
      const result = await tiles.evaluateAll((cells, n) => {
        const boxes = cells.map(c => c.getBoundingClientRect());
        const clipped = [...cells, ...document.querySelectorAll('[data-testid="compact-preview"]')].some(cell => {
          const range = document.createRange();
          range.selectNodeContents(cell.lastElementChild);
          const label = range.getBoundingClientRect(), tile = cell.getBoundingClientRect();
          return label.left < tile.left || label.right > tile.right || label.top < tile.top || label.bottom > tile.bottom;
        });
        return {
          offset: Math.max(...boxes.map((b, i) => Math.abs(b.top - boxes[i % n].top))),
          heightDiff: Math.max(...boxes.map(b => Math.abs(b.height - boxes[0].height))),
          clipped, fits: boxes[0].left >= 0 && boxes.at(-1).right <= innerWidth,
        };
      }, count);
      assert.deepEqual(result, { offset: 0, heightDiff: 0, clipped: false, fits: true });
    };
    for (const width of [1280, 744, 600, 390, 320, 600]) {
      await page.setViewportSize({ width, height: 980 });
      await verifyRows(20);
      if (width === 390) await page.screenshot({path: "/tmp/shuffle-crash-aligned-390.png"});
    }
    await page.getByRole("button", { name: "Rows:20" }).click();
    await verifyRows(10);
    await page.evaluate(() => {
      for (const s of window.sources) if (s.readyState === 1) s.dispatchEvent(new MessageEvent("new_game", {
        data: JSON.stringify({ gameIndex: 301, multiplier: 123456.78, timestamp: "2026-10-01T12:01:00Z" }),
      }));
    });
    await page.waitForFunction(() => document.querySelector('[data-testid="crash-history-tile"]').textContent.includes('123456.78x'));
    await verifyRows(10);
    console.log("Aligned rows in both modes after resizing and a live result.");
  } finally { await browser.close(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
