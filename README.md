# 《AI 图鉴》（ai-atlas）`v1.0.3`

面向 2026 真实 AI 工具格局的**场景决策与硬核避坑矩阵**——零外部依赖、纯离线可用的暖纸风单页工作台。

- **在线体验（GitHub Pages）**：https://zhoujinq.github.io/ai-atlas/
- **姊妹项目（底层模型榜单）**：看底层模型能力与价格性价比，请前往 [**大模型斩杀线（model-cutline）**](https://github.com/zhoujinq/model-cutline)（[在线榜](https://zhoujinq.github.io/model-cutline/)）。两者保持**独立建仓、零代码耦合、双向轻互链**：`model-cutline` 回答「哪个底层模型更强/更划算」，`ai-atlas` 回答「具体干这件事该选哪个产品、以及什么时候千万别用它」。

## 核心模块

1. **模块 A · 10 秒场景决策器**
   - 三个维度快速勾选：**要干什么**（写代码 / 深度研究 / 写长文与汇报 / 日常效率 / 多模态创作 / 本地 Agent 编排）× **预算偏好**（免费优先 / 主力付费 / 不计成本求 SOTA）× **数据敏感度**（公开无所谓 / 偏敏感尽量本地）。
   - 实时输出 **Top 3 首选工具**（含匹配理由与定位）以及明确标红的 **1–2 个本场景最容易踩坑、建议避开的工具**。

2. **模块 B · 20 产品 × 6 维全量图鉴与并排对比**
   - 收录 20 个真实主流 AI 产品：Claude、ChatGPT、Gemini、Grok、DeepSeek、Cursor、Windsurf、GitHub Copilot、v0、Lovable、Claude Code、Codex CLI、Perplexity、NotebookLM、Midjourney、Runway、ElevenLabs、Notion AI、Gamma、Raycast AI。
   - 固定 6 个评估维度：**主攻场景**、**上手门槛**、**免费/定价形态**、**工作流集成度**、**隐私/数据可控性**、**「什么时候别用（硬核避坑判据）」**。
   - 支持按分类过滤、按任意关键词（含避坑词）实时检索、勾选 **2–3 个产品**并排对比 6 维差异，以及一键复制/导出当前选型结论为 **Markdown 备忘录**。

## 架构设计

- **单文件零构建、零外部 CDN**：直接双击打开 `index.html` 或托管到任意静态页面即可运行，零外部字体/脚本/样式请求。
- **逻辑与视图严格解耦**：全部数据 Schema 与纯函数算法（打分、避坑匹配、筛选、并排对比、Markdown 导出、HTML 转义）封装在 `index.html` 的 `<script id="core-logic">` 中，Node 单元测试可直接加载执行，不依赖 DOM。

## 本地运行与验收

直接用浏览器打开 `index.html`，或启动任意静态服务器：

```bash
npx serve .
```

运行完整测试套件（Node 20+，E2E 需要本机已安装 Chrome/Chromium 与 `playwright-core`）：

```bash
npm test          # 单元测试（加载 <script id="core-logic"> 验证数据、打分、避坑、对比、导出、XSS、零 CDN 与隐私扫描）
npm run test:e2e  # 无头 Chrome E2E（桌面 1440×900、1280×900 + 移动 390×844 + localStorage 容错）
npm run test:all  # 一次性跑完全部验收
```

## 版本记录

### v1.0.3

- 同时打开两个页面时，一个页面改场景、预算、分类或搜索，不会再把另一个页面刚加入的对比产品写掉。另一个页面的改动会同步显示到当前页面。

### v1.0.2

- 检索兼容全角字符和关键词中的零宽字符，也支持省略空格或使用连字符、下划线、斜杠连接词内部分（例如「vscode」「vs-code」），并可直接搜索卡片上的分类名。
- 用顿号、中英文逗号或空格分隔多个关键词时，返回同时匹配全部关键词的产品；没有结果时提示当前分类。
- 以连字符、下划线或斜杠开头或结尾的查询不再被扩大匹配；相邻标签不会拼出原文中不存在的词。

详见 [CHANGELOG.md](./CHANGELOG.md)。
