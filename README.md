# FluentFlow

AI 驱动的双语阅读与英语学习 Chrome 扩展（Manifest V3）。原创实现，不复用任何现有扩展的源码、UI 素材或品牌。

**边浏览边学英语**：整页双语对照、点词查词、句子讲解、视频字幕学习、生词本/句子本、AI 阅读助手——默认全部数据本地存储，隐私优先。

## 功能

| 模块 | 说明 |
| --- | --- |
| 双语网页翻译 | 整页/选中文本/快捷窗口翻译；双语、仅译文、仅原文、左右对照四种模式；不破坏原排版，可完全还原 |
| 翻译引擎 | Google（免费，开箱即用）、DeepL、Claude（Anthropic 原生 Messages API）、OpenAI、Azure、自定义 OpenAI 兼容端点（如本地 Ollama）；接口化，可扩展 |
| 查词 | ⌥ Option（Alt）+ 双击单词：音标、释义（中英）、词性、例句、近义词；AI 增强 CEFR 等级与搭配；真人音频/TTS 发音；一键存入生词本 |
| 句子学习 | 选中句子：翻译、语法讲解、难词解析、简化/进阶改写、收藏、复制导出 |
| 生词本 / 句子本 | 搜索、筛选、复习状态、标签数据、CSV/JSON 导出、JSON 备份导入、删除 |
| AI 对话助手 | 侧边栏与"当前页面"对话：总结、讲解、自然翻译、抽认卡；流式输出 |
| 视频字幕学习 | 适配器框架（YouTube/TED/BBC/通用 HTML5）：双语字幕、上一句/下一句/复读、A-B 循环、变速、字幕句收藏、AI 讲解 |
| 阅读统计 | 生词数、句子数、阅读时长、视频数、读完文章数——全部仅存本机 |
| 离线缓存 | 翻译/词典/AI 回答 TTL 缓存，可配置、可清空 |
| 隐私模式 | 默认不上传浏览历史/URL/标题/字幕，无遥测，无云同步；只有你主动翻译的文本会发送给所选服务方 |

字幕功能只读取页面已向用户公开的数据（原生 textTracks、可见字幕 DOM、公开文字稿），**绝不绕过 DRM、付费墙或登录限制**。

## 安装（开发版）

```bash
npm install
npm run build
```

然后打开 `chrome://extensions` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选择 `dist/` 目录。

## 使用

- 点击工具栏图标或按 `Alt+T` 翻译当前页；`Alt+M` 切换显示模式；划词工具条翻译选中文本（也可在 Chrome 快捷键设置中绑定）
- 按住 ⌥ Option（Alt）双击英文单词查词（普通双击/三击只选中文本，不弹卡片）；选中文本弹出快捷工具条
- 视频页右下角出现 `CC` 按钮 → 打开字幕学习面板
- 侧边栏（右下角 ☰ 或弹窗按钮）：AI 对话、生词本、句子本、统计
- 设置页：引擎与 API Key、AI 提供方、主题、字幕样式、缓存、备份/恢复

## 开发

```bash
npm run typecheck   # TypeScript 严格检查
npm test            # Vitest 单元测试（provider 解析、存储、缓存、VTT、设置迁移）
npm run test:e2e    # Playwright 端到端（加载 dist/ 到 Chromium，用本地 mock 引擎验证整页翻译）
npm run build       # 双构建：主构建（SW + React 页面）+ 内容脚本 IIFE
```

## 架构

```
Service Worker（所有网络 I/O 与存储收口于此，密钥不出后台）
  ├─ MessageRouter        类型化 RPC（shared/messages.ts）
  ├─ TranslationService   Provider 注册表 + 批量 + TTL 缓存
  ├─ DictionaryService    免费词典 API + AI 增强
  ├─ AIService            OpenAI 兼容 / Anthropic，SSE 流式
  └─ Repositories         IndexedDB（生词、句子、缓存、统计、对话）
Content Script（IIFE，Shadow DOM UI）
  ├─ PageTranslator       TreeWalker 收集 + IntersectionObserver 懒翻译 + 可逆插入
  ├─ 查词卡 / 句子卡 / 选择工具条 / 字幕面板（React in Shadow DOM）
  └─ SubtitleController   VideoAdapter 注册表（youtube/ted/bbc/generic）
Pages（React + Tailwind）
  ├─ Popup      快速开关、模式、引擎、站点规则、统计
  ├─ Options    全部设置、密钥（本地 AES-GCM 混淆 + RPC 掩码，密文与加密材料同存，不能抵御浏览器配置目录访问）、备份
  └─ Side Panel AI 对话 + 生词本 + 句子本 + 统计
```

设计文档见 [docs/superpowers/specs/2026-07-03-linguaflow-design.md](docs/superpowers/specs/2026-07-03-linguaflow-design.md)。

## License

MIT

## 稳定性与恢复

- 停止翻译会取消后台请求；切换语言、引擎或页面后丢弃过期结果。
- 动态段落更新会重新翻译；失败段落显示原因并提供重试按钮。
- 请求共享并发上限，429 遵守 Retry-After 并退避；普通翻译 20 秒、大模型 45 秒超时。
- 缓存区分端点、模型、提示词版本和精译上下文；更新后旧缓存自然过期。
- 备份先验证和预览，再原子合并生词、句子和对话；重复导入不翻倍，不覆盖较新记录。导入不修改当前设置或密钥。
- 学习遮罩可通过悬停、点击或键盘揭示；窄屏快捷翻译采用上下两栏。

## 第二阶段：阅读与质量

- 整页和悬停段落保留链接、加粗、强调和行内代码。代码、不可翻译区域及嵌套排除内容仅保留在本地；译文使用许可标签重建，不执行模型返回的 HTML。格式损坏时降为纯文本，受保护片段损坏则保留原文并显示重试。
- 设置页可管理精确域名的额外包含、排除和保持原文 CSS 选择器；排除优先，包含不会绕过输入区等保护。选择器拾取器留待后续。
- 修饰键悬停默认关闭，开启后可选 Shift / Control / Alt；整页运行时不重复触发。
- 用户术语按目标语言和领域生效，优先于内置及模型译法；固定词条通过受保护占位符传递，更新后缓存隔离。
- 英文到中文的否定、数字、实体或格式校验失败时，可用精译再试一次；默认每次页面会话最多额外修复 5 段（可关闭或调整 0–10），没有配置大模型不会发起修复。候选未通过校验则保留首译。控制台 `__lfRiskStats().validation` 查看无原文的本地计数。

### 使用 Claude

重新加载扩展后，进入设置的「Claude / Anthropic API Key」填写密钥，并在「翻译服务」「整页翻译服务」选择 Claude。密钥留在后台，不需要粘贴到聊天。

普通翻译模型与 Claude 精译/修复模型可分别设置：大量日常阅读可选 `claude-haiku-5-5`，精译可选 `claude-sonnet-5-5`。也支持输入账户可用的其他 Claude 模型 ID。原有 Google、DeepL、OpenAI、Azure 和自定义端点配置保留，保存密钥不会自动改动当前服务选择。

Google 免费接口和 Azure 对内联标记使用保守文字区间翻译；Claude/OpenAI 保留标签与整段上下文，DeepL 使用 XML 标签处理。保守区间模式可能降低跨格式边界的语句连贯性，可以切换 Claude 精译。
