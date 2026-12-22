# Changelog

All notable changes to **ai-atlas** (《AI 图鉴》) will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-22

### Added
- **20 个主流公开 AI 产品 × 6 维矩阵**：覆盖通用对话、AI 编程/IDE、CLI Agent、研究检索、多模态创作、办公自动化六大类，每条提供主攻场景、上手门槛、免费/定价形态、工作流集成度、隐私/数据可控性及硬核「什么时候别用」避坑判据。
- **模块 A（10 秒场景决策器）**：按任务场景（6 类）、预算偏好（3 档）、数据敏感度（2 档）实时计算 Top 3 首选工具、推荐理由及 1–2 个本场景高风险避坑工具。
- **模块 B（全量可筛选/可对比图鉴）**：支持分类过滤、含避坑词的全文实时检索、2–3 个产品 6 维并排对比，以及一键复制/下载 Markdown 选型备忘录。
- **与 `model-cutline` 双向轻互链**：保持独立建仓、零代码耦合，在页头与页脚提供直达《大模型斩杀线》仓库与在线榜的引导入口。
- **全套自动化验收**：零外部 CDN 依赖、核心纯函数与 UI 渲染严格解耦（`<script id="core-logic">`），配套单元测试（`tests/unit.test.mjs`）与双端无头 Chrome E2E（`tests/headless-e2e.mjs`）。
