import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const HTML_PATH = path.join(ROOT, "index.html");
const html = fs.readFileSync(HTML_PATH, "utf8");

function loadCoreLogic(sourceHtml) {
  const match = sourceHtml.match(/<script\s+id="core-logic"[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(match, "index.html must contain <script id=\"core-logic\">");
  const sandbox = { module: { exports: {} }, exports: {}, globalThis: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(match[1], sandbox, { filename: "core-logic.js" });
  const core = sandbox.AIAtlasCore || sandbox.module.exports;
  assert.ok(core && typeof core.recommendTools === "function", "AIAtlasCore must be exported");
  return core;
}

const Core = loadCoreLogic(html);

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test("1. Product catalog integrity: >= 20 real products, 6 non-empty dimensions, whenNotToUse >= 15 chars", () => {
  assert.ok(Core.PRODUCTS.length >= 20, "Expected at least 20 products, got " + Core.PRODUCTS.length);
  const check = Core.validateProducts(Core.PRODUCTS);
  assert.equal(check.valid, true, "Validation errors: " + check.errors.join("; "));
  for (const p of Core.PRODUCTS) {
    assert.ok(p.whenNotToUse.trim().length >= 15, p.id + " whenNotToUse too short");
  }
});

test("2. validateProducts rejects malformed catalog entries", () => {
  const bad = Core.PRODUCTS.slice(0, 20).map((p) => ({ ...p }));
  bad[0] = { ...bad[0], whenNotToUse: "太短了" };
  const res = Core.validateProducts(bad);
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.includes("不足 15 字")));
});

test("3. Decision scoring & ranking: deterministic descending Top 3 across all scenario/budget/privacy combos", () => {
  for (const sc of Core.SCENARIOS) {
    for (const bg of Core.BUDGETS) {
      for (const pr of Core.PRIVACY_LEVELS) {
        const rec = Core.recommendTools({ scenario: sc.id, budget: bg.id, privacy: pr.id });
        assert.equal(rec.top.length, 3, "Must return Top 3 for " + sc.id);
        assert.ok(rec.top[0].score >= rec.top[1].score && rec.top[1].score >= rec.top[2].score, "Top 3 must be sorted desc");
        assert.ok(rec.avoid.length >= 1 && rec.avoid.length <= 2, "Must return 1-2 avoid items");
        const topIds = new Set(rec.top.map((t) => t.product.id));
        for (const av of rec.avoid) {
          assert.equal(topIds.has(av.product.id), false, "Avoid item must not overlap Top 3");
          assert.ok(av.pitfallReason.length >= 10, "Avoid reason must be descriptive");
        }
      }
    }
  }
});

test("4. Scenario & privacy preferences meaningfully shift rankings and penalize direct pitfalls", () => {
  const codingPaid = Core.recommendTools({ scenario: "coding", budget: "paid_main", privacy: "public_ok" });
  const codingTopIds = codingPaid.top.map((t) => t.product.id);
  assert.ok(codingTopIds.includes("cursor") || codingTopIds.includes("claude-code"), "Coding top should include Cursor or Claude Code");
  assert.ok(codingPaid.avoid.some((a) => a.product.id === "chatgpt" || a.product.id === "lovable"), "Coding avoid should flag ChatGPT or Lovable");

  const researchFree = Core.recommendTools({ scenario: "research", budget: "free_first", privacy: "public_ok" });
  const researchTopIds = researchFree.top.map((t) => t.product.id);
  assert.ok(researchTopIds.includes("notebooklm") || researchTopIds.includes("perplexity"), "Research free top should include NotebookLM or Perplexity");

  const localSensitive = Core.recommendTools({ scenario: "local_agent", budget: "paid_main", privacy: "sensitive_local" });
  const localTopIds = localSensitive.top.map((t) => t.product.id);
  assert.ok(localTopIds.includes("claude-code") && localTopIds.includes("codex-cli"), "Local sensitive agent top should include Claude Code & Codex CLI");

  const chatgpt = Core.PRODUCTS.find((p) => p.id === "chatgpt");
  const sCoding = Core.scoreProduct(chatgpt, { scenario: "coding", budget: "paid_main", privacy: "public_ok" });
  assert.equal(sCoding.hasDirectPitfall, true);
  assert.ok(sCoding.total < 70, "Direct pitfall must reduce ChatGPT coding score below 70, got " + sCoding.total);
});

test("5. Filtering by category and keyword (including pitfall terms in whenNotToUse)", () => {
  const codingOnly = Core.filterProducts(Core.PRODUCTS, { category: "coding", query: "" });
  assert.equal(codingOnly.length, 5);
  assert.ok(codingOnly.every((p) => p.category === "coding"));

  const cadPitfall = Core.filterProducts(Core.PRODUCTS, { category: "all", query: "CAD 尺寸" });
  assert.equal(cadPitfall.length, 1);
  assert.equal(cadPitfall[0].id, "midjourney");

  const copyPastePitfall = Core.filterProducts(Core.PRODUCTS, { category: "all", query: "复制粘贴" });
  assert.ok(copyPastePitfall.some((p) => p.id === "chatgpt"));

  const none = Core.filterProducts(Core.PRODUCTS, { category: "all", query: "nonexistent-xyz-999" });
  assert.equal(none.length, 0);
});

test("6. Side-by-side comparison deduplicates, ignores unknown IDs, caps at 3, and outputs 6 dimension rows", () => {
  const cmp = Core.buildComparison(["claude", "cursor", "claude", "unknown-id", "claude-code", "gemini"]);
  assert.deepEqual(Array.from(cmp.items, (p) => p.id), ["claude", "cursor", "claude-code"]);
  assert.equal(cmp.rows.length, 6);
  for (const row of cmp.rows) {
    assert.equal(row.values.length, 3);
    assert.ok(row.values.every((v) => typeof v === "string" && v.length > 0));
  }
});

test("7. Markdown export includes decision summary, model-cutline cross-link, avoid list, and optional compare table", () => {
  const prefs = { scenario: "coding", budget: "paid_main", privacy: "sensitive_local" };
  const md = Core.exportDecisionMarkdown({ prefs, compareIds: ["cursor", "claude-code"] });
  assert.ok(md.includes("# 《AI 图鉴》选型备忘录"));
  assert.ok(md.includes("https://github.com/zhoujinq/model-cutline"));
  assert.ok(md.includes("## Top 3 首选工具"));
  assert.ok(md.includes("## 本场景建议避开（避坑清单）"));
  assert.ok(md.includes("## 并排对比（Cursor vs Claude Code）"));
  assert.ok(md.includes("| 什么时候别用 |"));
});

test("8. XSS escaping handles all HTML-sensitive characters", () => {
  const raw = `<img src=x onerror="alert('xss')">&`;
  const escaped = Core.escapeHtml(raw);
  assert.equal(escaped, "&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;&amp;");
  assert.ok(!escaped.includes("<") && !escaped.includes(">"));
});

test("9. Zero external CDN/asset dependencies & bidirectional model-cutline cross-links", () => {
  const forbiddenAssets = [
    /<script[^>]+src=["']https?:/i,
    /<link[^>]+href=["']https?:/i,
    /<img[^>]+src=["']https?:/i,
    /url\(["']?https?:/i,
    /fonts\.googleapis\.com/i,
    /cdn\.jsdelivr\.net/i,
    /unpkg\.com/i,
    /cdnjs\.cloudflare\.com/i
  ];
  for (const re of forbiddenAssets) {
    assert.equal(re.test(html), false, "Forbidden external asset pattern matched: " + re);
  }
  const crosslinkMatches = html.match(/https:\/\/github\.com\/zhoujinq\/model-cutline/g) || [];
  assert.ok(crosslinkMatches.length >= 2, "Header and footer must both cross-link to model-cutline");
});

test("10. Privacy & secret scan across repository files", () => {
  const filesToScan = ["index.html", "README.md", "CHANGELOG.md", "package.json"];
  const sensitivePatterns = [
    /[A-Z]:\\Users\\/i,
    /D:\\私人资料/,
    /\/Users\/[a-z0-9_-]+\//i,
    /ghp_[A-Za-z0-9]{20,}/,
    /gho_[A-Za-z0-9]{20,}/,
    /sk-[A-Za-z0-9]{20,}/,
    /-----BEGIN [A-Z ]+PRIVATE KEY-----/,
    /\b1[3-9]\d{9}\b/
  ];
  for (const rel of filesToScan) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    for (const re of sensitivePatterns) {
      assert.equal(re.test(text), false, "Sensitive pattern " + re + " matched in " + rel);
    }
  }
});

let passed = 0;
for (const t of tests) {
  try {
    t.fn();
    passed++;
    console.log("PASS:", t.name);
  } catch (err) {
    console.error("FAIL:", t.name);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log(`\nUnit tests: ${passed}/${tests.length} passed.`);
if (passed !== tests.length) {
  process.exit(1);
}
