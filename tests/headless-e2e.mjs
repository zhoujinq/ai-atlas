import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

function loadPlaywright() {
  const candidates = [
    "playwright-core",
    "playwright",
    "/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js"
  ];
  for (const c of candidates) {
    try {
      return require(c);
    } catch {}
  }
  throw new Error("Could not resolve playwright-core or playwright");
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("Could not find Chrome/Chromium binary");
}

function startStaticServer() {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || "/").split("?")[0];
    if (urlPath === "/" || urlPath === "/index.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }
    res.writeHead(404);
    res.end("Not Found");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function runViewportSuite(browser, baseUrl, label, viewport) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const externalRequests = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  page.on("requestfailed", (req) => {
    failedRequests.push(`${req.url()} (${req.failure()?.errorText})`);
  });
  page.on("request", (req) => {
    const u = req.url();
    if (!u.startsWith(baseUrl) && !u.startsWith("data:") && !u.startsWith("blob:")) {
      externalRequests.push(u);
    }
  });

  await page.goto(baseUrl, { waitUntil: "networkidle" });

  // 1. Initial render assertions
  const cardCount = await page.locator(".product-card").count();
  assert.equal(cardCount, 20, `[${label}] Expected 20 product cards, got ${cardCount}`);

  const topCount = await page.locator(".rec-card").count();
  assert.equal(topCount, 3, `[${label}] Expected 3 top recommendations`);

  const avoidCount = await page.locator(".avoid-card").count();
  assert.ok(avoidCount >= 1 && avoidCount <= 2, `[${label}] Expected 1-2 avoid cards, got ${avoidCount}`);

  const crosslinks = await page.locator('a[href="https://github.com/zhoujinq/model-cutline"]').count();
  assert.ok(crosslinks >= 2, `[${label}] Expected header & footer cross-links to model-cutline`);

  // Check zero horizontal overflow initially
  const checkNoOverflow = async (step) => {
    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth
    }));
    assert.ok(
      metrics.scrollWidth <= metrics.innerWidth,
      `[${label}] Horizontal overflow at ${step}: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`
    );
  };
  await checkNoOverflow("initial");

  // 2. Module A decision interactions
  await page.locator('[data-scenario="research"]').click();
  await page.locator('[data-budget="free_first"]').click();
  await page.locator('[data-privacy="sensitive_local"]').click();
  const topIdsAfter = await page.locator(".rec-card").evaluateAll((els) =>
    els.map((e) => e.getAttribute("data-rec-id"))
  );
  assert.equal(topIdsAfter.length, 3, `[${label}] Must still render Top 3 after switching prefs`);
  assert.ok(
    topIdsAfter.includes("notebooklm") || topIdsAfter.includes("deepseek") || topIdsAfter.includes("perplexity"),
    `[${label}] Research/free/sensitive should surface NotebookLM, DeepSeek, or Perplexity; got ${topIdsAfter}`
  );

  // 3. Module B category & keyword search + XSS test
  await page.locator('[data-category="coding"]').click();
  assert.equal(await page.locator(".product-card").count(), 5, `[${label}] Coding category should show 5 cards`);

  await page.locator('[data-category="all"]').click();
  await page.locator("#atlas-search").fill("CAD 尺寸");
  assert.equal(await page.locator(".product-card").count(), 1, `[${label}] Pitfall keyword 'CAD' should match 1 card`);
  assert.equal(
    await page.locator(".product-card").first().getAttribute("data-product-id"),
    "midjourney",
    `[${label}] 'CAD' should match Midjourney`
  );

  await page.locator("#atlas-search").fill('<img src=x onerror="window.__xss=1">');
  assert.equal(await page.locator(".product-card").count(), 0);
  const xssTriggered = await page.evaluate(() => Boolean(window.__xss));
  assert.equal(xssTriggered, false, `[${label}] XSS payload must never execute`);

  await page.locator("#btn-reset-filters").click();
  assert.equal(await page.locator(".product-card").count(), 20, `[${label}] Reset should restore all 20 cards`);

  // 4. Side-by-side comparison (2-3 products, cap at 3)
  await page.locator('.product-card[data-product-id="claude"] [data-toggle-compare]').click();
  await page.locator('.product-card[data-product-id="cursor"] [data-toggle-compare]').click();
  await page.locator('.product-card[data-product-id="claude-code"] [data-toggle-compare]').click();
  assert.equal(await page.locator(".compare-table tbody tr").count(), 6, `[${label}] Comparison table should have 6 rows`);
  assert.equal(await page.locator(".compare-table thead th").count(), 4, `[${label}] Header should have 1 dim + 3 products`);

  // Attempt 4th product -> capped at 3
  await page.locator('.product-card[data-product-id="gemini"] [data-toggle-compare]').click();
  assert.equal(await page.locator(".compare-table thead th").count(), 4, `[${label}] Must cap comparison at 3 products`);
  await checkNoOverflow("with-compare-table");

  // 5. Markdown export
  await page.locator("#btn-copy-md").click();
  const mdText = await page.locator("#md-preview").inputValue();
  assert.ok(mdText.includes("# 《AI 图鉴》选型备忘录"), `[${label}] Exported MD must have title`);
  assert.ok(mdText.includes("https://github.com/zhoujinq/model-cutline"), `[${label}] Exported MD must include model-cutline link`);
  assert.ok(mdText.includes("## 并排对比（Claude vs Cursor vs Claude Code）"), `[${label}] Exported MD must include 3-product comparison table`);
  await checkNoOverflow("with-md-preview");

  // Clear comparison
  await page.locator("#btn-clear-compare").click();
  assert.equal(await page.locator(".compare-table").count(), 0);

  // Runtime health checks
  assert.deepEqual(consoleErrors, [], `[${label}] Console errors: ${consoleErrors.join("; ")}`);
  assert.deepEqual(pageErrors, [], `[${label}] Page errors: ${pageErrors.join("; ")}`);
  assert.deepEqual(failedRequests, [], `[${label}] Failed requests: ${failedRequests.join("; ")}`);
  assert.deepEqual(externalRequests, [], `[${label}] External requests detected: ${externalRequests.join("; ")}`);

  await context.close();
  console.log(`PASS E2E [${label} ${viewport.width}x${viewport.height}]: 0 console/page/network/external errors, 0 horizontal overflow, all flows verified.`);
}

async function main() {
  const { chromium } = loadPlaywright();
  const executablePath = findChrome();
  const { server, baseUrl } = await startStaticServer();
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"]
  });

  try {
    await runViewportSuite(browser, baseUrl, "desktop", { width: 1280, height: 900 });
    await runViewportSuite(browser, baseUrl, "mobile", { width: 390, height: 844 });
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
