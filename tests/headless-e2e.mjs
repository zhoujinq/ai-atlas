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

  // Multi-word search & category-aware empty state
  await page.locator("#atlas-search").fill("本地 代码");
  assert.ok((await page.locator(".product-card").count()) >= 2, `[${label}] Multi-word query '本地 代码' should match multiple cards`);

  await page.locator('[data-category="multimodal"]').click();
  await page.locator("#atlas-search").fill("Cursor");
  assert.equal(await page.locator(".product-card").count(), 0);
  const emptyMsg = await page.locator(".empty-state").textContent();
  assert.ok(emptyMsg.includes("多模态创作"), `[${label}] Empty state should mention active category`);

  await page.locator("#btn-reset-filters").click();
  assert.equal(await page.locator(".product-card").count(), 20, `[${label}] Reset should restore all 20 cards`);

  // Full-width, compact and punctuation-separated spellings should still find products
  await page.locator("#atlas-search").fill("vscode");
  assert.equal(await page.locator(".product-card").count(), 3, `[${label}] 'vscode' should match the 3 VS Code based tools`);
  await page.locator("#atlas-search").fill("Ｃｕｒｓｏｒ");
  assert.ok(await page.locator('.product-card[data-product-id="cursor"]').count() === 1, `[${label}] Full-width Ｃｕｒｓｏｒ should match Cursor`);
  await page.locator("#atlas-search").fill("本地、代码");
  assert.ok((await page.locator(".product-card").count()) >= 2, `[${label}] '本地、代码' should match like '本地 代码'`);
  await page.locator("#btn-reset-filters").click();

  // 4. Side-by-side comparison (2-3 products, cap at 3)
  await page.locator('.product-card[data-product-id="claude"] [data-toggle-compare]').click();
  // Adding a 2nd item via keyboard from #atlas-grid must keep focus in #atlas-grid (not jump to compare table)
  const secondCardBtn = page.locator('.product-card[data-product-id="chatgpt"] [data-toggle-compare]');
  await secondCardBtn.focus();
  await page.keyboard.press("Enter");
  assert.equal(
    await page.evaluate(() => {
      const a = document.activeElement;
      return Boolean(a.closest("#atlas-grid")) && a.getAttribute("data-toggle-compare") === "chatgpt";
    }),
    true,
    `[${label}] Adding 2nd compare item from #atlas-grid must keep focus on that card button`
  );

  // Removing an item via keyboard from #compare-table-wrap must keep focus inside #compare-panel
  await page.locator('#compare-table-wrap [data-toggle-compare="chatgpt"]').focus();
  await page.keyboard.press("Enter");
  assert.equal(
    await page.evaluate(() => Boolean(document.activeElement.closest("#compare-panel"))),
    true,
    `[${label}] Removing compare item from table must keep focus inside #compare-panel`
  );

  // Continue building 3-product comparison
  await page.locator('.product-card[data-product-id="cursor"] [data-toggle-compare]').click();
  await page.locator('.product-card[data-product-id="claude-code"] [data-toggle-compare]').click();
  assert.equal(await page.locator(".compare-table tbody tr").count(), 6, `[${label}] Comparison table should have 6 rows`);
  assert.equal(await page.locator(".compare-table thead th").count(), 4, `[${label}] Header should have 1 dim + 3 products`);

  // Attempt 4th product -> capped at 3
  await page.locator('.product-card[data-product-id="gemini"] [data-toggle-compare]').click();
  assert.equal(await page.locator(".compare-table thead th").count(), 4, `[${label}] Must cap comparison at 3 products`);
  // The cap warning must be visible where the 4th item was clicked, not only in the off-screen export bar
  const limitNotice = page.locator('.product-card[data-product-id="gemini"] .compare-limit-notice');
  assert.equal(await limitNotice.count(), 1, `[${label}] Compare cap warning should appear on the clicked card`);
  assert.ok((await limitNotice.textContent()).includes("最多同时对比 3 个产品"), `[${label}] Compare cap warning text missing`);
  assert.ok((await page.locator("#export-status").textContent()).includes("最多同时对比 3 个产品"), `[${label}] Compare cap warning should still be announced`);
  const limitVisible = await limitNotice.evaluate((n) => {
    const r = n.getBoundingClientRect();
    return r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight;
  });
  assert.equal(limitVisible, true, `[${label}] Compare cap warning must be inside the viewport`);
  await page.locator('.product-card[data-product-id="grok"] [data-toggle-compare]').click();
  assert.equal(await page.locator(".compare-limit-notice").count(), 1, `[${label}] Only one compare cap warning should exist`);
  assert.equal(await page.locator('.product-card[data-product-id="grok"] .compare-limit-notice').count(), 1);
  const recLimitBtn = page.locator('#decision-top-list [data-toggle-compare][aria-pressed="false"]').first();
  await recLimitBtn.click();
  assert.equal(await page.locator("#decision-top-list .compare-limit-notice").count(), 1, `[${label}] Compare cap warning should also appear on a recommendation card`);
  assert.equal(await page.locator(".compare-limit-notice").count(), 1);
  await checkNoOverflow("with-compare-limit-notice");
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
  assert.equal(await page.locator(".compare-limit-notice").count(), 0, `[${label}] Compare cap warning must clear after the selection changes`);

  // 6. Keyboard focus survives re-rendering of pills and compare buttons
  await page.locator('[data-scenario="writing"]').focus();
  await page.keyboard.press("Enter");
  assert.equal(
    await page.evaluate(() => document.activeElement.getAttribute("data-scenario")),
    "writing",
    `[${label}] Focus must stay on the scenario pill after keyboard activation`
  );
  await page.locator('[data-category="office"]').focus();
  await page.keyboard.press("Space");
  assert.equal(
    await page.evaluate(() => document.activeElement.getAttribute("data-category")),
    "office",
    `[${label}] Focus must stay on the category pill after keyboard activation`
  );
  await page.locator("#btn-reset-filters").click();
  const compareBtn = page.locator('.product-card[data-product-id="claude"] [data-toggle-compare]');
  await compareBtn.focus();
  await page.keyboard.press("Enter");
  assert.equal(
    await page.evaluate(() => {
      const a = document.activeElement;
      return a.getAttribute("data-toggle-compare") + ":" + a.getAttribute("aria-pressed");
    }),
    "claude:true",
    `[${label}] Focus must stay on the compare button after keyboard activation`
  );
  await page.locator('.product-card[data-product-id="cursor"] [data-toggle-compare]').click();

  // 7. Comparison table scroll region is keyboard reachable and arrow keys scroll it
  const wrap = page.locator("#compare-table-wrap");
  assert.equal(await wrap.getAttribute("tabindex"), "0", `[${label}] Compare table wrapper must be focusable`);
  assert.equal(await wrap.getAttribute("role"), "region");
  const scrollable = await wrap.evaluate((w) => w.scrollWidth > w.clientWidth + 1);
  if (scrollable) {
    await wrap.focus();
    assert.equal(await page.evaluate(() => document.activeElement.id), "compare-table-wrap");
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(400);
    const scrolled = await wrap.evaluate((w) => w.scrollLeft);
    assert.ok(scrolled > 0, `[${label}] ArrowRight on focused compare table must scroll horizontally, got ${scrolled}`);
    await wrap.evaluate((w) => { w.scrollLeft = 0; });
  }
  await checkNoOverflow("with-keyboard-compare");
  await page.locator("#btn-clear-compare").click();
  assert.equal(
    await page.evaluate(() => document.activeElement.id),
    "compare-title",
    `[${label}] Clearing comparison hides the clear button, so focus moves to the compare title`
  );

  // 8. Long unbroken search query must not stretch the empty state past the viewport
  await page.locator("#atlas-search").evaluate((input) => {
    input.value = "z".repeat(190);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  assert.equal(await page.locator(".empty-state").count(), 1);
  const emptyFits = await page.locator(".empty-state").evaluate((node) => node.scrollWidth <= node.clientWidth + 1);
  assert.equal(emptyFits, true, `[${label}] Empty-state text must wrap long unbroken queries`);
  await checkNoOverflow("long-query-empty-state");
  await page.locator("#btn-reset-filters").click();

  // 9. Skip link is the first tab stop and jumps to the decision module
  // Reload so sequential focus navigation starts from the top of the document.
  await page.reload({ waitUntil: "networkidle" });
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.classList.contains("skip-link")), true, `[${label}] First Tab must reach skip link`);
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => document.activeElement.id), "module-decision", `[${label}] Skip link must move focus to main content`);

  if (SHOT_DIR) {
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(SHOT_DIR, `ai-atlas-${viewport.width}x${viewport.height}.png`), fullPage: true });
    await page.locator('.product-card[data-product-id="claude"] [data-toggle-compare]').click();
    await page.locator('.product-card[data-product-id="gemini"] [data-toggle-compare]').click();
    await page.locator('.product-card[data-product-id="deepseek"] [data-toggle-compare]').click();
    await page.locator("#compare-panel").screenshot({ path: path.join(SHOT_DIR, `ai-atlas-compare-${viewport.width}x${viewport.height}.png`) });
    await page.locator("#btn-clear-compare").click();
  }

  // Runtime health checks
  assert.deepEqual(consoleErrors, [], `[${label}] Console errors: ${consoleErrors.join("; ")}`);
  assert.deepEqual(pageErrors, [], `[${label}] Page errors: ${pageErrors.join("; ")}`);
  assert.deepEqual(failedRequests, [], `[${label}] Failed requests: ${failedRequests.join("; ")}`);
  assert.deepEqual(externalRequests, [], `[${label}] External requests detected: ${externalRequests.join("; ")}`);

  await context.close();
  console.log(`PASS E2E [${label} ${viewport.width}x${viewport.height}]: 0 console/page/network/external errors, 0 horizontal overflow, all flows verified.`);
}

const SHOT_DIR = process.env.AI_ATLAS_SHOT_DIR || "";

async function runStorageSuite(browser, baseUrl) {
  const label = "storage";
  const cases = [
    ["{bad json", { cards: 20, scenario: "写代码", compare: "并排对比槽（已选 0 / 3）" }],
    ["null", { cards: 20, scenario: "写代码", compare: "并排对比槽（已选 0 / 3）" }],
    ["[]", { cards: 20, scenario: "写代码", compare: "并排对比槽（已选 0 / 3）" }],
    [JSON.stringify({ scenario: '<img src=x onerror="window.__xss=1">', budget: 5, privacy: null, category: "nope", query: { a: 1 }, compareIds: "claude" }), { cards: 20, scenario: "写代码", compare: "并排对比槽（已选 0 / 3）" }],
    [JSON.stringify({ scenario: "research", budget: "free_first", privacy: "sensitive_local", category: "coding", query: "<b>x</b>", compareIds: ["claude", "claude", "ghost", "cursor", "gemini", "grok", 7] }), { cards: 0, scenario: "深度研究", compare: "并排对比槽（已选 3 / 3）" }]
  ];
  for (const [raw, expected] of cases) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (err) => errors.push(String(err)));
    page.on("console", (msg) => { if (msg.type() === "error") errors.push(msg.text()); });
    await page.addInitScript((value) => { localStorage.setItem("ai-atlas:v1:state", value); }, raw);
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    assert.equal(await page.locator(".product-card").count(), expected.cards, `[${label}] card count for ${raw.slice(0, 40)}`);
    assert.equal((await page.locator("#ctrl-scenario .pill-btn.active").textContent()).trim(), expected.scenario);
    assert.equal((await page.locator("#compare-title").textContent()).trim(), expected.compare);
    assert.equal(await page.evaluate(() => Boolean(window.__xss)), false, `[${label}] stored payload must not execute`);
    assert.equal(await page.locator("#atlas-grid b, #ctrl-scenario img").count(), 0, `[${label}] stored markup must not be injected`);
    assert.deepEqual(errors, [], `[${label}] errors for corrupted storage: ${errors.join("; ")}`);
    await context.close();
  }

  // Blocked localStorage must not break the page
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (err) => errors.push(String(err)));
    await page.addInitScript(() => {
      Object.defineProperty(window, "localStorage", { get() { throw new DOMException("blocked", "SecurityError"); } });
    });
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.locator('[data-scenario="writing"]').click();
    await page.locator('.product-card[data-product-id="claude"] [data-toggle-compare]').click();
    assert.equal(await page.locator(".product-card").count(), 20);
    assert.equal((await page.locator("#ctrl-scenario .pill-btn.active").textContent()).trim(), "写长文与汇报");
    assert.deepEqual(errors, [], `[${label}] blocked storage errors: ${errors.join("; ")}`);
    await context.close();
  }

  // Valid choices persist across reload
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.locator('[data-budget="sota_any"]').click();
    await page.locator('[data-category="office"]').click();
    await page.locator("#atlas-search").fill("PPT");
    await page.locator('.product-card[data-product-id="gamma"] [data-toggle-compare]').click();
    await page.reload({ waitUntil: "networkidle" });
    assert.equal((await page.locator("#ctrl-budget .pill-btn.active").textContent()).trim(), "不计成本求 SOTA");
    assert.equal((await page.locator("#ctrl-category .pill-btn.active").textContent()).trim(), "办公自动化 (3)");
    assert.equal(await page.locator("#atlas-search").inputValue(), "PPT");
    assert.equal((await page.locator("#compare-title").textContent()).trim(), "并排对比槽（已选 1 / 3）");
    await context.close();
  }
  console.log(`PASS E2E [${label}]: corrupted, hostile and blocked localStorage handled; valid state restored after reload.`);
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
    await runViewportSuite(browser, baseUrl, "desktop", { width: 1440, height: 900 });
    await runViewportSuite(browser, baseUrl, "desktop-1280", { width: 1280, height: 900 });
    await runViewportSuite(browser, baseUrl, "mobile", { width: 390, height: 844 });
    await runStorageSuite(browser, baseUrl);
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
