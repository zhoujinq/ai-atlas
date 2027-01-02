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


test("11. Catalog matrix is exactly 20 products x 6 dimensions, with valid categories, vendors, tags and 0-10 fit scores", () => {
  assert.equal(Core.PRODUCTS.length, 20);
  assert.equal(Core.DIMENSIONS.length, 6);
  assert.equal(Core.validateProducts(Core.PRODUCTS).valid, true);
  const counts = {};
  for (const p of Core.PRODUCTS) counts[p.category] = (counts[p.category] || 0) + 1;
  const categoryIds = Core.CATEGORIES.filter((c) => c.id !== "all").map((c) => c.id);
  assert.deepEqual(Object.keys(counts).sort(), Array.from(categoryIds).sort(), "Every category must contain at least one product");
  assert.equal(Object.values(counts).reduce((a, b) => a + b, 0), 20);
  assert.equal(new Set(Core.PRODUCTS.map((p) => p.name.toLowerCase())).size, 20);
});

test("12. validateProducts rejects wrong count, bad category, out-of-range scores, unknown fit keys and bad pitfall scenes", () => {
  const clone = () => Core.PRODUCTS.map((p) => JSON.parse(JSON.stringify(p)));
  assert.equal(Core.validateProducts(clone().slice(0, 19)).valid, false);
  assert.equal(Core.validateProducts(clone().concat([clone()[0]])).valid, false);
  assert.equal(Core.validateProducts(null).valid, false);

  let bad = clone();
  bad[3].category = "unknown_cat";
  assert.ok(Core.validateProducts(bad).errors.some((e) => e.includes("分类无效")));

  bad = clone();
  bad[4].budgetFit.free_first = 42;
  assert.ok(Core.validateProducts(bad).errors.some((e) => e.includes("budgetFit.free_first")));

  bad = clone();
  bad[5].privacyFit.sensitive_local = "高";
  assert.equal(Core.validateProducts(bad).valid, false);

  bad = clone();
  delete bad[6].sceneFit.writing;
  assert.ok(Core.validateProducts(bad).errors.some((e) => e.includes("sceneFit.writing")));

  bad = clone();
  bad[7].sceneFit.unknown_scene = 5;
  assert.ok(Core.validateProducts(bad).errors.some((e) => e.includes("未知键")));

  bad = clone();
  bad[8].pitfallScenes = [{ scene: "not_a_scene", reason: "理由足够长的一句话说明" }];
  assert.ok(Core.validateProducts(bad).errors.some((e) => e.includes("避坑场景无效")));

  bad = clone();
  bad[9].vendor = "";
  assert.ok(Core.validateProducts(bad).errors.some((e) => e.includes("vendor")));

  bad = clone();
  bad[10].name = bad[11].name;
  assert.ok(Core.validateProducts(bad).errors.some((e) => e.includes("重复产品名称")));

  bad = clone();
  bad[1] = null;
  assert.equal(Core.validateProducts(bad).valid, false);
});

test("13. Unknown scenario/budget/privacy preferences fall back to defaults instead of scoring every product as zero", () => {
  const defaults = Core.recommendTools({ scenario: "coding", budget: "paid_main", privacy: "public_ok" });
  for (const prefs of [{ scenario: "nope", budget: "x", privacy: "y" }, null, "coding", 42, { scenario: ["coding"] }]) {
    const rec = Core.recommendTools(prefs);
    assert.deepEqual({ ...rec.prefs }, { scenario: "coding", budget: "paid_main", privacy: "public_ok" });
    assert.deepEqual(rec.top.map((t) => t.product.id), defaults.top.map((t) => t.product.id));
  }
  const partial = Core.recommendTools({ scenario: "research", budget: "bogus" });
  assert.equal(partial.prefs.scenario, "research");
  assert.equal(partial.prefs.budget, "paid_main");
  const md = Core.exportDecisionMarkdown({ prefs: { scenario: "<script>", budget: null, privacy: undefined } });
  assert.ok(md.includes("- **任务场景**：写代码"));
  assert.ok(!md.includes("<script>"));
});

test("14. Filter and comparison tolerate non-string queries, unknown categories and non-array id lists", () => {
  assert.equal(Core.filterProducts(Core.PRODUCTS, { query: 123 }).length >= 0, true);
  assert.equal(Core.filterProducts(Core.PRODUCTS, { category: "does-not-exist", query: "" }).length, 20);
  assert.equal(Core.filterProducts(Core.PRODUCTS, { category: null, query: "   " }).length, 20);
  assert.equal(Core.filterProducts(Core.PRODUCTS, { query: "  cLaUdE  " }).some((p) => p.id === "claude"), true);
  assert.equal(Core.filterProducts(Core.PRODUCTS, { query: "<img src=x onerror=alert(1)>" }).length, 0);
  assert.equal(Core.buildComparison("claude").items.length, 0);
  assert.equal(Core.buildComparison({ 0: "claude" }).items.length, 0);
  assert.equal(Core.buildComparison([null, 3, {}, "cursor", "cursor"]).items.length, 1);
  assert.equal(Core.buildComparison(undefined).rows.length, 6);
});

test("15. Corrupted localStorage payloads are sanitized field by field and never throw", () => {
  const defaults = { scenario: "coding", budget: "paid_main", privacy: "public_ok", category: "all", query: "", compareIds: [] };
  for (const raw of ["{bad json", "null", "[]", '"str"', "42", "", undefined, null, 7, [1, 2]]) {
    assert.deepEqual(JSON.parse(JSON.stringify(Core.sanitizeStoredState(raw))), defaults, "raw=" + String(raw));
  }
  const hostile = JSON.stringify({
    scenario: '<img src=x onerror=alert(1)>',
    budget: 5,
    privacy: null,
    category: "nope",
    query: { a: 1 },
    compareIds: "claude"
  });
  assert.deepEqual(JSON.parse(JSON.stringify(Core.sanitizeStoredState(hostile))), defaults);

  const mixed = Core.sanitizeStoredState(JSON.stringify({
    scenario: "research",
    budget: "free_first",
    privacy: "sensitive_local",
    category: "coding",
    query: "<b>x</b>",
    compareIds: ["claude", "claude", "ghost", "cursor", "gemini", "grok", 7]
  }));
  assert.equal(mixed.scenario, "research");
  assert.equal(mixed.category, "coding");
  assert.equal(mixed.query, "<b>x</b>");
  assert.deepEqual(Array.from(mixed.compareIds), ["claude", "cursor", "gemini"]);

  const long = Core.sanitizeStoredState(JSON.stringify({ query: "y".repeat(5000), compareIds: [null, {}, "claude"] }));
  assert.equal(long.query.length, Core.MAX_QUERY_LENGTH);
  assert.deepEqual(Array.from(long.compareIds), ["claude"]);

  const roundTrip = Core.sanitizeStoredState(Core.serializeState({ scenario: "writing", compareIds: ["grok", "grok", "v0"] }));
  assert.equal(roundTrip.scenario, "writing");
  assert.deepEqual(Array.from(roundTrip.compareIds), ["grok", "v0"]);
  assert.equal(Core.STORAGE_KEY, "ai-atlas:v1:state");
});

test("16. Public copy avoids banned jargon and the privacy scan covers tests too", () => {
  const banned = ["\u5bf9\u9f50", "\u843d\u5730", "\u75db\u70b9", "\u76d8\u6d3b", "\u95ed\u73af", "\u8d4b\u80fd", "\u6293\u624b", "\u0050\u0061\u006e\u006e\u0079", "\u7bb1\u5b50"];
  const files = ["index.html", "README.md", "CHANGELOG.md", "package.json", "tests/unit.test.mjs", "tests/headless-e2e.mjs"];
  for (const rel of files) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    for (const word of banned) {
      // Banned words are written as unicode escapes so this file itself stays clean.
      const hits = text.split("\n").filter((line) => line.includes(word) && true);
      assert.equal(hits.length, 0, rel + " contains banned word " + word + ": " + hits.join(" | "));
    }
  }
  const secretPatterns = [/ghp_[A-Za-z0-9]{20,}/, /github_pat_[A-Za-z0-9_]{20,}/, /AKIA[0-9A-Z]{16}/, /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/];
  for (const rel of files) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    for (const re of secretPatterns) assert.equal(re.test(text), false, rel + " matched " + re);
  }
});

test("17. Version strings agree across package.json, page title, hero pill, footer and Markdown export", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.version, Core.VERSION);
  assert.ok(html.includes("<title>《AI 图鉴》v" + Core.VERSION));
  assert.ok(html.includes('class="version-pill">v' + Core.VERSION));
  assert.ok(Core.exportDecisionMarkdown({}).includes("《AI 图鉴》v" + Core.VERSION));
});

test("18. recommendTools is input-order-independent for both top and avoid across all 36 combos", () => {
  const reversed = Core.PRODUCTS.slice().reverse();
  for (const sc of Core.SCENARIOS) {
    for (const bg of Core.BUDGETS) {
      for (const pr of Core.PRIVACY_LEVELS) {
        const prefs = { scenario: sc.id, budget: bg.id, privacy: pr.id };
        const a = Core.recommendTools(prefs, Core.PRODUCTS);
        const b = Core.recommendTools(prefs, reversed);
        assert.deepEqual(
          a.top.map((t) => t.product.id),
          b.top.map((t) => t.product.id),
          "Top order changed for " + sc.id + "/" + bg.id + "/" + pr.id
        );
        assert.deepEqual(
          a.avoid.map((x) => x.product.id),
          b.avoid.map((x) => x.product.id),
          "Avoid order changed for " + sc.id + "/" + bg.id + "/" + pr.id
        );
      }
    }
  }
});

test("19. filterProducts supports multi-word whitespace-separated queries regardless of token order", () => {
  const forward = Core.filterProducts(Core.PRODUCTS, { category: "all", query: "本地 代码" });
  const backward = Core.filterProducts(Core.PRODUCTS, { category: "all", query: "代码 本地" });
  assert.ok(forward.length >= 2, "Expected multi-word query '本地 代码' to match multiple tools, got " + forward.length);
  assert.deepEqual(
    forward.map((p) => p.id),
    backward.map((p) => p.id),
    "Token order must not change matched products"
  );
  const cad = Core.filterProducts(Core.PRODUCTS, { category: "all", query: "CAD 尺寸" });
  assert.deepEqual(Array.from(cad, (p) => p.id), ["midjourney"]);
});

test("20. validateProducts rejects bad id/name/dup pitfalls cleanly and exportDecisionMarkdown sanitizes table cells", () => {
  const clone = () => Core.PRODUCTS.map((p) => JSON.parse(JSON.stringify(p)));

  let bad = clone();
  bad[0].id = "   ";
  assert.equal(Core.validateProducts(bad).valid, false, "Whitespace-only id must be rejected");

  bad = clone();
  bad[0].name = "   ";
  assert.equal(Core.validateProducts(bad).valid, false, "Whitespace-only name must be rejected");

  bad = clone();
  bad[0].id = 12345;
  assert.equal(Core.validateProducts(bad).valid, false, "Non-string id must be rejected");

  bad = clone();
  bad[0].pitfallScenes = [
    { scene: "coding", reason: "第一条足够长的避坑理由说明" },
    { scene: "coding", reason: "第二条重复场景的避坑理由说明" }
  ];
  assert.equal(Core.validateProducts(bad).valid, false, "Duplicate pitfall scene must be rejected");

  bad = clone();
  delete bad[0].sceneFit.coding;
  const missingSceneErrors = Core.validateProducts(bad).errors.filter((e) => e.includes("coding"));
  assert.equal(missingSceneErrors.length, 1, "Missing sceneFit key should be reported once, got: " + missingSceneErrors.join("; "));

  const custom = clone();
  custom[0].name = "Alpha | Beta\nLine2";
  custom[0].primaryScene = "Line1\nLine2 | Pipe";
  const md = Core.exportDecisionMarkdown(
    { prefs: { scenario: "coding", budget: "paid_main", privacy: "public_ok" }, compareIds: [custom[0].id, custom[1].id] },
    custom
  );
  const section = md.split("## 并排对比")[1];
  assert.ok(section, "Expected comparison section in Markdown");
  const tableLines = section.split("\n").filter((l) => l.startsWith("|"));
  assert.equal(tableLines.length, 8, "Comparison table must have 1 header + 1 separator + 6 dimension rows");
  assert.ok(tableLines[0].includes("Alpha \\| Beta Line2"), "Header must escape pipe and flatten newline: " + tableLines[0]);
  assert.ok(tableLines[2].includes("Line1 Line2 \\| Pipe"), "Cell must escape pipe and flatten newline: " + tableLines[2]);
});

test("21. filterProducts matches the category label shown on each product card", () => {
  for (const cat of Core.CATEGORIES) {
    if (cat.id === "all") continue;
    const members = Core.PRODUCTS.filter((p) => p.category === cat.id);
    const hits = new Set(Array.from(Core.filterProducts(Core.PRODUCTS, { category: "all", query: cat.label }), (p) => p.id));
    for (const p of members) {
      assert.ok(hits.has(p.id), p.id + " should match its visible category label " + cat.label);
    }
  }
  const coding = Array.from(Core.filterProducts(Core.PRODUCTS, { query: "编程" }), (p) => p.category);
  assert.equal(coding.filter((c) => c === "coding").length, 5, "Searching 编程 should find the 5 coding tools");
  assert.equal(Core.filterProducts(Core.PRODUCTS, { category: "office", query: "办公自动化" }).length, 3);
  assert.equal(Core.filterProducts(Core.PRODUCTS, { category: "multimodal", query: "办公自动化" }).length, 0);
  const odd = [{ ...Core.PRODUCTS[0], category: undefined, name: "Odd" }];
  assert.equal(Core.filterProducts(odd, { query: "undefined" }).length, 0, "A missing category must not become the text 'undefined'");
});

test("22. Every example keyword advertised beside the search box matches at least one product", () => {
  const desc = html.match(/按任意关键词（包括避坑词如([^）]+)）检索/);
  assert.ok(desc, "Search description with example keywords must exist");
  const quoted = Array.from(desc[1].matchAll(/「([^」]+)」/g), (m) => m[1]);
  const placeholder = html.match(/placeholder="[^"]*（如：([^）]+)）/);
  assert.ok(placeholder, "Search placeholder with example keywords must exist");
  const examples = quoted.concat(placeholder[1].split("、"));
  assert.ok(quoted.length >= 3 && examples.length >= 7, "Expected several example keywords, got " + examples.join(","));
  for (const word of examples) {
    assert.ok(Core.filterProducts(Core.PRODUCTS, { category: "all", query: word }).length > 0, "Advertised example keyword 「" + word + "」 matches no product");
  }
});

test("23. Search matches full-width, compact and punctuation-separated spellings of visible text", () => {
  const ids = (query, category = "all") => Array.from(Core.filterProducts(Core.PRODUCTS, { category, query }), (p) => p.id).sort();

  // Full-width Latin letters from a Chinese IME should find the same products as half-width input.
  assert.deepEqual(ids("Ｃｕｒｓｏｒ"), ids("cursor"));
  assert.ok(ids("Ｃｕｒｓｏｒ").includes("cursor"), "Full-width Ｃｕｒｓｏｒ should match Cursor");
  assert.deepEqual(ids("ＶＳ　Ｃｏｄｅ"), ids("VS Code"));

  // "VS Code" is shown on cards, but users often type it without the space.
  for (const q of ["vscode", "VSCode", "vs-code"]) {
    assert.deepEqual(ids(q), ["cursor", "github-copilot", "windsurf"], q + " should match the three VS Code based tools");
  }
  assert.deepEqual(ids("claude-code"), ["claude-code"]);
  assert.deepEqual(ids("github-copilot"), ["github-copilot"]);

  // Chinese enumeration commas and commas separate keywords just like spaces.
  const spaced = ids("本地 代码");
  assert.ok(spaced.length >= 2);
  for (const q of ["本地、代码", "本地，代码", "本地,代码"]) {
    assert.deepEqual(ids(q), spaced, q + " should match the same products as 本地 代码");
  }

  // Copied text may contain zero-width characters; quotes around a keyword should not hide it.
  assert.deepEqual(ids("cursor\u200b"), ids("cursor"));
  assert.deepEqual(ids("「本地」"), ids("本地"));

  // Category filter still applies, and a query made only of separators keeps literal matching.
  assert.deepEqual(ids("vscode", "office"), []);
  assert.equal(ids("、").length, 19, "A lone enumeration comma should keep matching the products whose text contains it");
  assert.equal(ids("nonexistent-xyz-999").length, 0);
});

test("24. Compact search does not widen edge separators or join neighbouring tags", () => {
  const ids = (query, category = "all") => Array.from(Core.filterProducts(Core.PRODUCTS, { category, query }), (p) => p.id).sort();

  // A hyphen, underscore or slash at the start or end of a keyword is not a connector between words.
  // Dropping it must not turn the query into a one-letter substring that matches everything.
  for (const q of ["-a", "a-", "_e", "/e", "/a", "a/", "_a", "－a", "＿a", "／e", "-cursor", "cursor-", "/cursor", "_cursor", "cursor_"]) {
    assert.ok(ids(q).length <= 2, q + " should stay a narrow literal match, got " + ids(q).length + " products");
  }
  assert.deepEqual(ids("-a"), []);
  assert.deepEqual(ids("a-"), []);
  assert.deepEqual(ids("_e"), []);
  assert.deepEqual(ids("/a"), []);
  assert.deepEqual(ids("－a"), []);
  assert.deepEqual(ids("/e"), ["chatgpt"]);
  assert.deepEqual(ids("a/"), ["deepseek"]);
  assert.deepEqual(ids("_a"), ["claude-code", "codex-cli"]);
  assert.deepEqual(ids("-cursor"), []);
  assert.deepEqual(ids("cursor-"), []);

  // Lone separators keep their literal matches.
  assert.equal(ids("-").length, 0);
  assert.equal(ids("_").length, 2);
  assert.equal(ids("/").length, 18);
  assert.equal(ids("、").length, 19);

  // Neighbouring tags are separate fields: "深度研究" + "生图" must not spell "研究生",
  // and "写作" + "代码审阅" must not spell "写作代码".
  assert.equal(ids("研究生").includes("chatgpt"), false, "研究生 must not match ChatGPT through adjacent tags");
  assert.equal(ids("写作代码").includes("claude"), false, "写作代码 must not match Claude through adjacent tags");
  assert.deepEqual(ids("研究生"), []);
  assert.deepEqual(ids("写作代码"), []);
  assert.ok(ids("深度研究").includes("chatgpt"));
  assert.ok(ids("写作").includes("claude"));

  // Product fields still do not join across their boundary.
  assert.equal(ids("ic").includes("codex-cli"), false);
  assert.equal(ids("er").includes("notebooklm"), false);
});

test("25. Documentation versions match package.json and the current release has a changelog entry", () => {
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  const changelog = fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8");

  const displayed = (text, re, label) => {
    const match = text.match(re);
    assert.ok(match, label + " must display a version");
    return [label, match[1]];
  };
  const readmeHistory = readme.split(/^## 版本记录\s*$/m)[1];
  assert.ok(readmeHistory, "README must contain a 版本记录 section");
  const history = readmeHistory.split(/^## /m)[0];

  const checks = [
    ["Core.VERSION", Core.VERSION],
    displayed(html, /<title>《AI 图鉴》v([^\s<]+)/, "page title"),
    displayed(html, /class="version-pill">v([^<\s·]+)/, "page version pill"),
    displayed(html, /<strong>《AI 图鉴》v([^<]+)<\/strong>/, "page footer"),
    displayed(Core.exportDecisionMarkdown({}), /由《AI 图鉴》v([^（\s]+)（/, "Markdown export"),
    displayed(readme.split(/\r?\n/)[0], /v(\d+\.\d+\.\d+)/, "README title")
  ];
  for (const m of html.matchAll(/《AI 图鉴》v(\d+\.\d+\.\d+)/g)) checks.push(["index.html", m[1]]);
  for (const m of history.matchAll(/^#{2,3} \[?v?(\d+\.\d+\.\d+)/gm)) {
    checks.push(["README 版本记录", m[1]]);
    break;
  }

  const sections = changelog.split(/^(?=## )/m).filter((s) => s.startsWith("## "));
  const releases = sections.filter((s) => !/^## \[?Unreleased\]?\s*$/i.test(s.split("\n")[0]));
  assert.ok(releases.length > 0, "CHANGELOG must contain a release entry");
  const heading = /^## \[?v?(\d+\.\d+\.\d+)\]?(?:\s|$)/;
  checks.push(displayed(releases[0].split("\n")[0], heading, "CHANGELOG latest entry"));

  const mismatches = checks.filter(([, actual]) => actual !== version)
    .map(([label, actual]) => label + ": " + actual);
  assert.deepEqual(mismatches, [], "Displayed versions must match package.json " + version);

  const current = releases.filter((s) => {
    const m = s.split("\n")[0].match(heading);
    return m && m[1] === version;
  });
  assert.equal(current.length, 1, "CHANGELOG must contain exactly one entry for " + version);
  assert.match(current[0], /^[-*] \S/m, "CHANGELOG entry for " + version + " must list at least one change");
});


test("26. mergeStoredState keeps another page's comparison when this page changes scenario", () => {
  assert.equal(typeof Core.mergeStoredState, "function");
  const baseline = { scenario: "coding", budget: "paid_main", privacy: "public_ok", category: "all", query: "", compareIds: [] };
  const local = { ...baseline, scenario: "research" };
  const disk = JSON.stringify({ ...baseline, compareIds: ["claude"] });
  const merged = Core.mergeStoredState(baseline, local, disk, Core.PRODUCTS);
  assert.equal(merged.scenario, "research");
  assert.equal(JSON.stringify(merged.compareIds), JSON.stringify(["claude"]));
});

test("27. mergeStoredState combines comparison additions and keeps removals", () => {
  const baseline = { scenario: "coding", budget: "paid_main", privacy: "public_ok", category: "all", query: "", compareIds: ["claude"] };
  const localAdd = { ...baseline, compareIds: ["claude", "cursor"] };
  const diskAdd = JSON.stringify({ ...baseline, compareIds: ["claude", "windsurf"] });
  const added = Core.mergeStoredState(baseline, localAdd, diskAdd, Core.PRODUCTS);
  assert.equal(JSON.stringify(added.compareIds), JSON.stringify(["claude", "windsurf", "cursor"]));

  const localRemove = { ...baseline, compareIds: [] };
  const diskOther = JSON.stringify({ ...baseline, scenario: "research", compareIds: ["claude", "gemini"] });
  const removed = Core.mergeStoredState(baseline, localRemove, diskOther, Core.PRODUCTS);
  assert.equal(removed.scenario, "research");
  assert.equal(JSON.stringify(removed.compareIds), JSON.stringify(["gemini"]));
});

test("28. mergeStoredState caps comparison at 3 and treats missing storage as defaults", () => {
  const baseline = { scenario: "coding", budget: "paid_main", privacy: "public_ok", category: "all", query: "", compareIds: [] };
  const local = { ...baseline, compareIds: ["cursor"] };
  const disk = JSON.stringify({ ...baseline, compareIds: ["claude", "windsurf", "gemini"] });
  const merged = Core.mergeStoredState(baseline, local, disk, Core.PRODUCTS);
  assert.equal(JSON.stringify(merged.compareIds), JSON.stringify(["claude", "windsurf", "gemini"]));

  const cleared = Core.mergeStoredState(
    { ...baseline, scenario: "writing", compareIds: ["claude"] },
    { ...baseline, scenario: "research", compareIds: ["claude"] },
    null,
    Core.PRODUCTS
  );
  assert.equal(cleared.scenario, "research");
  assert.equal(JSON.stringify(cleared.compareIds), JSON.stringify([]));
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
