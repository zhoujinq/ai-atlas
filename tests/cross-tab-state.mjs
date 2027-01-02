
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
let pw;
try { pw = require("playwright-core"); }
catch {
  pw = require("/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js");
}
const { chromium } = pw;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = "file://" + path.join(root, "index.html");

const browser = await chromium.launch({ headless: true, executablePath: "/usr/bin/google-chrome" });
const context = await browser.newContext();
const a = await context.newPage();
const b = await context.newPage();
await a.goto(file);
await b.goto(file);

await a.locator('#atlas-grid [data-toggle-compare="claude"]').click();
await b.locator('[data-scenario="research"]').click();

async function stored() {
  return JSON.parse(await a.evaluate(() => localStorage.getItem("ai-atlas:v1:state")));
}
async function view(page) {
  return page.evaluate(() => ({
    compare: document.getElementById("compare-title").textContent,
    scenario: [...document.querySelectorAll("[data-scenario]")].filter((x) => x.getAttribute("aria-pressed") === "true").map((x) => x.textContent.trim()),
    compared: [...document.querySelectorAll('#atlas-grid .btn-compare.selected')].map((x) => x.getAttribute("data-toggle-compare"))
  }));
}

const afterScenario = await stored();
assert.equal(afterScenario.scenario, "research", "scenario chosen on the second page should be stored");
assert.deepEqual(afterScenario.compareIds, ["claude"], "comparison added on the first page should survive the second page changing scenario");

await b.waitForFunction(() => document.getElementById("compare-title").textContent.includes("1"));
const bView = await view(b);
assert.match(bView.compare, /已选 1 \/ 3/);
assert.deepEqual(bView.scenario, ["深度研究"]);

const aView = await view(a);
assert.match(aView.compare, /已选 1 \/ 3/);
await a.waitForFunction(() => [...document.querySelectorAll("[data-scenario]")].some((x) => x.getAttribute("aria-pressed") === "true" && x.textContent.includes("深度研究")));

await b.locator('#atlas-grid [data-toggle-compare="cursor"]').click();
await a.locator('#atlas-grid [data-toggle-compare="windsurf"]').click();
const both = await stored();
assert.equal(both.scenario, "research");
assert.deepEqual([...both.compareIds].sort(), ["claude", "cursor", "windsurf"]);

await a.reload();
const reloaded = await stored();
assert.deepEqual([...reloaded.compareIds].sort(), ["claude", "cursor", "windsurf"]);
assert.match(await a.locator("#compare-title").textContent(), /已选 3 \/ 3/);

await browser.close();
console.log("PASS cross-tab state merge");
