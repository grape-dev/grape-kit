---
name: grape-remote
description: |
  遥控 Grape DevOps 流水线（多 agent 节点链：vod→issue→coding→qa→sre）。
  当用户提到 grape、流水线、触发任务、查 issue/PR 进度、QA 打回、接管任务时使用；
  当用户吐槽、提期望或报错 grape/grape-kit 体验问题时，也按本技能触发 grape_voice_capture 用户声音提取（用户确认后才提交 /api/feedback）。
  覆盖工具选择、token 作用域、等待与复查策略、端云协同边界。
author: grape-dev
---

# Grape 流水线遥控纪律（AtomCode 版）

## 边界（先读）

1. **只触发、只观察、可推进**：流水线节点间交接（A2A）由服务端驱动，永远不要试图干预或伪造节点流转。
2. **用户决策层动作需确认**：`grape_apply_scene`、取消/终止/重派类操作，调用前必须向用户复述目标并得到确认。
3. **token 作用域**：本技能配套的 MCP 工具走用户级 `GRAPE_API_TOKEN`。git-repo 类会话命令（tk_ 专属）不可用，403 属预期边界，不要重试。
4. **前置**：若本环境尚未配置 grape-kit MCP，先按 [references/install-and-auth.md](references/install-and-auth.md) 完成「安装 + 凭据」两步，再执行下面的动作序列。

## 标准动作序列

- **领任务**：`grape_list_my_issues(status=processing)` → 用户选定 → `grape_get_issue_detail` 读验收要求。
- **触发**：`grape_trigger_pipeline(owner, repo, issue_number)` → 记下返回的 `seq`。
- **等待**：`grape_wait_task(seq)`（默认 300s 上限）。超时**不要**无限重等——改用 `grape_get_task_status(seq)` 让用户稍后复查。
- **看进度**：`grape_get_pipeline_info` 看节点链（vod→issue→coding→qa→sre）；`grape_get_issue_events` 看事件明细。
- **工具面速查**：67 个工具的分组与用途见 [references/tool-map.md](references/tool-map.md)。

## 用户声音（吐槽/建议/报错 grape）触发规则

- **触发**：当用户在对话里对 grape / grape-kit / grape CLI / 流水线 / 技能 / 工具体验表达 complaint（吐槽）、wish（期望/建议）或 error_report（报错）时，提取与 grape 相关的那一条用户声音；与 grape 无关的抱怨、Agent 失败反馈、api 日志流不要走本工具。
- **提取范围**：只取用户原话（description 逐字，≤2000 字），title 写一句话摘要（≤200 字），kind 只能是 complaint / wish / error_report；只存摘要+原话，不存整段对话，不要把助手回复或整段日志贴进去。
- **显式 repo_key**：调用时必须显式传 `repo_key`；grape-kit 默认目标仓 `gitcode:grape-dev/grape-kit`（只有用户明确指定其它仓库时才换）；缺省/为空会直接拒绝，平台不按 app_id 猜仓库。
- **预览与确认**：先调用 `grape_voice_capture(title, description, kind, repo_key)`（不要传 confirm）→ 工具返回本地脱敏预览（app_id=grape-kit、origin=conversation、kind、repo_key、摘要、原话）。把预览交给用户确认；**只有用户明确同意后**再用相同参数加 `confirm=true` 调用，才提交 `POST /api/feedback`。不自动提交；用户未确认或拒绝时不得传 confirm=true，也不得自行提交。
- **隐私**：工具在本地把 token/邮箱/手机号/路径/IP/私钥等脱敏为 `[REDACTED]`；不要把凭据放进 title/description，不要回显敏感内容；voice 内容只走 `/api/feedback`，不走遥测。
- **展示只呈现固定 `*******`（#105）**：`auth init` 的 env 命令以 `GRAPE_API_TOKEN="*******"` 占位（Windows `setx GRAPE_API_TOKEN "*******"` 为空格分隔语法；用刚输入的 Key 替换占位符，真实 token 只落文件通道）；工具渲染（含成功渲染）、兜底 JSON、错误消息与 `apiUpload` 校验明细中的 token 统一脱敏为 `*******`（`grape_*` 工具名与 `token_expires_at`/`takeover_token_path`/`tokenMaterialization` 等非敏感字段保留），不回显本体或前缀片段。
- **回执与下一步**：提交成功后把反馈编号/状态告诉用户；平台 converter 异步建 issue（最长约 5 分钟），到 Grape WebUI「我的反馈」或 `GET /api/feedback/mine` 查看；5 分钟后仍未建单再检查，不要重复提交。提交 400/422 按提示修正（尤其 repo_key/title/description/kind）后重新预览并请用户确认；401 重置 API Key；429 稍后再试且不自动重试。
- **查询我的反馈（grape_voice_mine）**：用户问「我提交过的反馈/建单进度」或需要回读核对时用 `grape_voice_mine`（只读 `GET /api/feedback/mine`，app_id=grape-kit、origin=conversation，page/size 有界）；只渲染 `id / kind / status / issue_number / created_at / title`（截断清洗），**不回显 description 正文**；没有记录时如实说明并给提交入口，不要编造记录。
- **撤回反馈（grape_voice_retract）**：⚠️ 决策门——调用前先把反馈编号与影响交给用户，**用户明确确认后**才传 `confirm=true`；缺省/`confirm=false` 只返回预览、不调用 `DELETE /api/feedback/{id}`，`id` 必填正整数；撤回只撤回反馈本身、**不会删除已创建的 issue**（已建单保留），不自动重试，401/403/404/429 按错误映射给下一步，响应未明确 `withdrawn` 时标 unverified 不伪造成功。
- **反馈客户端上下文**：`grape_voice_capture` 载荷自动携带 `client_channel`（真实探测到的宿主/agent 名归一，不固定为 `mcp`）、`plugin_version`（≤16）与 `client_os`（darwin→macos、win32→windows）；提交结果另发 `kit.voice.capture` 枚举埋点（仅 kind/outcome/ok/redacted/err_class，不含正文），preview/invalid 不调 `/api/feedback`、不发该事件。

## 端云协同（⚠️ 语义边界必读）

### 路径一：takeover 会话原语（平台支持时的首选）

平台具备 takeover API 时，接管走会话原语，**链不断**：

1. `grape_takeover_start(owner, repo, number[, agent_type])` —— 原子让渡：云端任务停、本地接手、签发 tko_ 凭据（12h）、返回完整上下文。**不要**再调用 `grape_cancel_issue`。
2. 本地继续该节点工作；关键动作后 `grape_takeover_progress(session_id, summary)` 回报（云端面板可见）。
3. 完成后两阶段交回（**第二阶段 finish 必须用用户级凭据**）：
   - **① request-finish**：`grape_takeover_finish(request_only=true, …)` 只报告完成与结构化产物，用 tko_ 接管凭据即可。
   - **② 用户授权**：把结论 + 证据原样呈现给用户，在**对话中**取得明确确认。
   - **③ finish**：用户确认后，由**用户级凭据（`grape_`）**的会话调用 `grape_takeover_finish(request_only=false, …)` 正式交回（结构化产物，coding→qa 自动接力）。
4. 中途放弃（**需用户确认**）：`grape_takeover_abort(session_id, redispatch=true)` —— 当前节点重新派发回云端引擎，已完成的节点保留。
5. 断连恢复：`grape_takeover_status(owner, repo, number)` 找回 session_id；单条查询带 `renew=true` 续期凭据。

**节点对准约束**：`grape_takeover_start` 只能接管**当前活跃节点**；提前接管下一节点会返回 409 `agent_mismatch`。先 `grape_get_pipeline_info` 确认当前 running/takeover 节点；目标尚未活跃时按 60-120s 轮询，不要连打开 start。

### 路径二：cancel+context 旧路径（平台无 takeover API 时的回退）

- **接管不是无损操作**：cancel 是「终止整链」语义。用户说"停掉云端、本地接管"时，必须先讲清后果，并让用户在「①takeover 会话接管（若平台支持，推荐）②让渡并行（云端继续跑）③终止整链+本地接管」中显式选择，未选择不得执行 cancel。
- **本地成果交回**：cancel 后云端不认识你的本地分支。交回时用 `grape_trigger_pipeline` 重新触发，context 必须结构化写明：产出分支名 + commit + 测试证据 + 「代码已在远端分支，请识别后直接进 QA，勿重复实现」。
- **QA 打回**：PR 评论会出现在 `grape_get_issue_events`；发现打回后向用户展示缺陷清单，本地修复后重推，云端 QA 会自动复审。
- **提交产物**：本地开发用 PAT/`grape git`（凭据注入）或自有 git 工作流；PR 建立后云端 QA/SRE 自动接手。


## Grape 会话（无 GUI 交互流，Issue #103）

6 个 `/api/chat/*` 工具走用户级 `grape_` 凭据（`tk_`/`tko_` 返回 `required_auth`，不换身份重试；401 重置 API Key 后重启宿主；403 属通道边界）。

推荐无 GUI 交互流：

1. `grape_list_chat_conversations(owner, repo)`（或 `repo_key`）→ 看最近 20 条会话（平台无分页；不输出 `user_gitcode_token`）。
2. `grape_ensure_issue_chat(owner, repo, number)` → **先向用户确认**后调用（幂等写会留下/返回会话记录），拿 `conversation_id` 与深链；若 `deleted=true`，明确告诉用户「会话已删，平台不自动重建」并给 WebUI 深链/`grape chat` CLI，不伪造 id、不继续发送。
3. `grape_get_chat_messages(conversation_id[, before])` → 读历史（默认约 50 条）；翻更早用返回的首条有效 id 作 `before`；`[chat_img:...]`/`[chat_file:...]` 已补绝对链接；长正文超过 3000 字截断会告警（完整内容到 WebUI）。
4. `grape_send_chat_message(message, conversation_id|repo_key)` → **先复述消息内容并取得用户明确确认**（Chat Agent 会实际执行/消耗引擎）；返回 `task_id`；若 HTTP 200 `error_code`+`engine_guide`，按引擎绑定/修复指引告诉用户，不当成功。
5. `grape_wait_chat_reply(task_id, timeout≤300s, interval 1.5–2s)` → 区分 done/error/cancelled/not_found；超时只报 `timedOut` 续查，不宣称完成。
6. 终态后用 `grape_get_chat_messages` 读实际回复；`grape_recall_chat_message(message_id)` **须先向用户确认**（软删同轮回复并终止执行，仅本人 user 消息；native-only 不降级 CLI）。
7. 附件（`image_data`/`file_data`/`video_data`）、删除会话、取消任务、改 Chat 配置不在工具面，引导用户到 WebUI/CLI。

## 输出约定

- 工具返回已是 Markdown；向用户汇报时保留表格/节点链，不要转述成纯文字。
- 等待期间不要刷屏：每次轮询结果有变化才汇报（增量、简洁）。
