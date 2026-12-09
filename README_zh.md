<div align="center">

# Receipts

**让 AI 帮你翻群聊记录，引用的每句原话都经过机器核验。**

AI 在你自己导出的 Telegram、Discord、WhatsApp 和 X 数据里检索，读完整个讨论串。
每次给你看一句引用之前，都要先经过一个确定性的核验器，确认这句话确实出现在它标注的那条消息里。

[English](README.md) | **简体中文**

</div>

---

## 为什么做这个

很多决定都是在群聊里做出来的："换成 Supabase""限流改成 120 了""视频交给 Mia"。过几个月就没人找得到了。

把聊天记录直接丢给 AI，答案读起来很流畅，但它可能引用已经作废的数字，把话安到别人头上，甚至编出一句原话，而且对错时语气一样笃定。

Receipts 的出发点是：**AI 帮你掌握信息，而不是替你做全部判断。** 由 AI 去翻记录，每句引用都附上出处，你点一下就能核对。

- **查，不靠记忆**：只检索你本地的导出数据，不凭模型的印象回答。
- **读完整串**：`read_context` 会顺着回复链读下去，因为第一条命中往往只是提问，答案在后面的回复里。
- **逐句核验**：`verify_citations` 把每句引用和库里存的原文逐字比对，全程不经过 AI。核验失败时会返回真实原文，以及这句话实际出自哪条消息，AI 在给你看答案之前就能自己改正。

## 功能

| MCP 工具 | 作用 |
| --- | --- |
| `search_messages` | 一个查询同时检索所有平台。BM25 全文检索加中英别名扩展（k8s ↔ Kubernetes、数据库 ↔ database），中文、英文、带重音的拉丁字母、俄文等都能检索。 |
| `read_context` | 返回回复链（最多向上 6 层）、直接回复，以及同一会话里前后的消息。 |
| `recent_messages` | 列出最近有实质内容的消息，时间窗口以导出数据里最新一条消息为基准。 |
| `db_stats` | 显示库里有什么：各平台条数、时间范围、最活跃的会话，以及显示用的时区。 |
| **`verify_citations`** | 确定性地核验引用。每句引用的结果是 `verified`、`not_in_message`、`message_not_found`、`wrong_sender`、`too_short` 之一，失败时附带真实原文和 `found_in`。 |
| `import_exports` | 导入本机的导出文件（文件、文件夹或 zip 都可以），格式自动识别、增量合并，只写本地索引；`watch: true` 会持续监视该文件夹 |
| `search_wiki` / `read_wiki` | 可选，用于检索 Obsidian 笔记，设置 `TG_INTEL_WIKI_DIR` 后启用。 |

服务端还提供 `grounded-answer` **MCP prompt**，流程是检索 → 读上下文 → 起草 → 核验 → 回答。Codex 等不支持 MCP prompt 的客户端，可以读 [AGENTS.md](AGENTS.md) 里同样的流程。检索类工具都标注了 `readOnlyHint`。

| 平台 | 输入 | 状态 |
| --- | --- | --- |
| Telegram | Telegram Desktop 的"Export chat history"，导出为 JSON（`result.json`），或 JSONL | ✅ 稳定 |
| X | `posts-<handle>.json`、`following.json`、`bookmarks.json` | ✅ 稳定 |
| Discord | [DiscordChatExporter](https://github.com/Tyrrrz/DiscordChatExporter) 导出的 JSON，每个频道一个文件 | ✅ 新增 |
| WhatsApp | "导出聊天"选"不含媒体"得到的 `.txt`（Android 和 iOS，英文界面） | 🧪 预览 |

## 两分钟试用

Receipts 面向**电脑端支持 MCP 的 AI agent**，例如 Codex、Claude Desktop、Claude Code、Cursor。只需要 [Node.js 22.13+](https://nodejs.org)，不需要 API key、账号或数据库服务。

```bash
git clone https://github.com/deimos6677/telegram-search-mcp.git receipts
cd receipts
npm install
npm run setup
```

`setup` 会检查 Node 版本，生成演示库，并打印出可以直接粘贴的 **Codex、Claude Code、Claude Desktop 配置**。配置里的绝对路径都已填好，图形界面应用找不到 `node` 的问题也一并解决。粘贴配置、重启客户端后，直接提问：

> *What is the current rate limit on the booking API?*

还没导入自己的数据时，服务端使用**合成演示数据**。这是虚构学生团队 Lumen 的 221 条消息，分布在 Discord、中英双语的 Telegram 群、WhatsApp 和 X 上，里面埋了几类陷阱：后来被改掉的数字、改派给别人的任务、看着像决定的个人意见，以及许诺了却没有下文的事。`db_stats` 会明确标出当前是演示模式。

## 用自己的数据

**1. 导出**：Receipts 不登录任何平台，只读取你已有的导出文件。

| 平台 | 导出方法 |
| --- | --- |
| Telegram | Telegram Desktop → 打开聊天 → ⋮ → **Export chat history** → 格式选 **JSON**（不要选 HTML），不勾选媒体 |
| WhatsApp | 导出功能只在手机 App 上有：聊天 → ⋮ 或点联系人名 → **导出聊天** → **不含媒体**。把得到的 `.txt`（Android）或 `.zip`（iOS）传到电脑，后续都在电脑上完成 |
| Discord | 用 [DiscordChatExporter](https://github.com/Tyrrrz/DiscordChatExporter) 导出 **JSON**。请使用服务器管理员邀请的 bot token，并开启 Message Content intent。用个人账号的 token 导出违反 Discord 服务条款 |

**2. 导入**：直接对 AI 说"把我下载文件夹里的聊天导出导入进来"，或者在终端运行：

```bash
npm run import -- ~/Downloads     # 文件、文件夹、zip 都可以，格式自动识别，重复导入会自动跳过
```

导入之后，服务端自动改为检索你自己的数据，不需要重启。所有数据都保存在本地的一个 SQLite 文件里。

**3. 自动保持更新（不用每次手动导入）**：导入时加上 `--watch`，或者对 AI 说"以后一直盯着这个文件夹"。之后 MCP 服务端每次回答前（最多每分钟一次）会检查这些文件夹，只导入新增或重新导出的文件，没变化的文件不会重读，重复消息会被跳过。

- **WhatsApp** 没有面向个人聊天的官方 API。我们有意不用非官方客户端，因为违反服务条款，还有封号风险。替代做法是在手机上导出时直接存到云盘文件夹（iCloud Drive、Google Drive 等），云盘同步到电脑上被监视的文件夹后会自动导入，手机上只需点两下。
- **Telegram**：把你已有的 Telegram 同步工具的输出目录设为监视文件夹即可。
- **Discord（实时同步，已用真实 bot 在 Windows 11 上实测：回填、回复关系、中文、增量游标）**：在 MCP 配置的 env 里设置 `DISCORD_BOT_TOKEN` 和 `RECEIPTS_DISCORD_CHANNELS`，每次回答前通过 Discord 官方 API 增量拉取上次同步之后的新消息。bot 需要由服务器管理员邀请，并开启 Message Content intent 和读取消息历史权限。token 只从环境变量读取，不会落盘。也可以继续用 DiscordChatExporter 导出到监视文件夹。

## 核验规则

- 比较前先统一格式：NFKC、去掉不可见字符、统一引号和破折号、合并空白、忽略英文大小写。中日韩文字不做任何改写，也不接受近义词。
- 引用里的 `…` 或 `...` 会把它拆成几段，每一段都必须**按顺序**出现在原文里。
- 引用太短视为无效：英文少于 8 个字母或数字，中日韩文字少于 3 个字。
- 核验器只证明"这句话确实是这个人在这条消息里说的"，不证明 AI 的解读正确。

## 隐私

- 全部在本地运行。建库、检索、核验都不需要账号、token 或网络。
- MCP 服务端不发消息，也不连接任何聊天平台。除了 `import_exports` 会把你的文件写进本地索引（可用 `RECEIPTS_ALLOW_IMPORT=0` 关闭），其余工具都是只读的。
- 真实数据放在 `data/` 目录，该目录已被 Git 忽略。演示数据全部是合成的。

## 开发历程与 AI 协助

项目原名 `telegram-search-mcp`，v0.2 于 2026-11-25 首次公开发布。标签 [`pre-sprint-2026-12-08`](https://github.com/deimos6677/telegram-search-mcp/tree/pre-sprint-2026-12-08) 标记的是参赛冲刺前的状态，之后的 Discord、WhatsApp、Telegram Desktop 导入，`verify_citations`，多语言分词，演示数据集和评测都是冲刺期间完成的。

使用过的 AI 工具：DeepSeek V4.1 Flash（早期规划），OpenAI GPT-6.2 Sol / Astra 与 Google Gemini 4 Neon（v0.2 迭代），冲刺期间由 Claude（Claude Code）结对编程，它参与编写的提交都带有共同作者署名。

## 许可证

MIT
