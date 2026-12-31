---
name: grape-remote
description: |
  遥控 Grape DevOps 流水线（多 agent：vod→issue→coding→qa→sre）的行为准则。
  当用户提到 grape、流水线、触发任务、查 issue/PR 进度、QA 打回、接管任务时使用；
  当用户吐槽、提期望或报错 grape/grape-kit 体验问题时，也按本技能触发 grape_voice_capture 用户声音提取（用户确认后才提交 /api/feedback）。
  覆盖连接自检与降级、工具选择、token 作用域、等待与复查策略、端云协同边界。
---

# Grape 流水线遥控纪律

## 边界（先读）

1. **只触发、只观察、可推进**：流水线节点间交接（A2A）由服务端驱动，永远不要试图干预或伪造节点流转。
2. **用户决策层动作需确认**：`grape_apply_scene`、取消/终止/重派类操作，调用前必须向用户复述目标并得到确认。
3. **token 作用域**：本插件走用户级 `GRAPE_API_TOKEN`。git-repo 类会话命令（tk_ 专属）不可用，403 属预期边界，不要重试。

## 第一步：入口与干净会话（WorkBuddy 5.13.2）

- **专家入口（三跳）**：当前版本已无旧文档里的「专家市场」入口；按 `发现 → 专家 → Grape → 召唤` 找到 Grape 专家，按旧路径找会找不到入口。
- **必须新建任务（旧会话隔离）**：召唤后**必须新建任务**再开始（新建任务默认不带 Grape 标签属正常）。**不要在旧 Grape 会话里续跑**——旧会话带入上次上下文会污染结果，出现串场或误判时只能作废并新建 workspace 重跑。
- **登录恢复**：登录态过期弹窗「立即重新登录」若默认用 IE 打开空白登录页，复制该登录 URL，改用 Chrome 打开同一 URL 完成登录，再回到新建任务继续。
- **与 doctor 口径对齐**：宿主 MCP 配置 `mcpServers.grape-kit.env.GRAPE_API_TOKEN` 命中即「MCP 进程实际生效凭据」；它与 shell 侧凭据三档（runtime / env / file）是两条通道，同屏分别呈现。

## 连接自检与降级（工具缺失时最先执行）

grape 工具全部来自 grape-kit MCP 连接器。任务开始前先自检，工具缺失时**必须走完降级路径**，不得停在"已阻塞"就结束。

### 第一步：自检（只陈述可观察事实）

- 检查当前可用工具列表里是否存在 `grape_list_my_issues`、`grape_trigger_pipeline`、`grape_get_pipeline_info`、`grape_wait_task`。
- **只陈述事实**：哪些工具可见、哪些不可见。
- **严禁臆造连接回执**：不要声称"已发起连接""连接返回 skipped/失败"——除非确实调用了工具并拿到原始返回。
- 可自行执行官方自检佐证：`npx -y @grape-dev/grape-kit doctor --target <宿主> --probe`（宿主 = opencode / workbuddy / codearts / officeace / dsh）。用真实输出把"连通/未连通"从猜测变成事实。

### 第二步：按自检结果分支

**A. 工具齐全（连通）** → 正常走「标准动作序列」。

**B. 工具缺失（未连通）** → 按顺序走完恢复通道：

1. **先诊断根因**：自己执行 `doctor --target <宿主> --probe`，如实转述输出（连接器条目、skill 副本、凭据三档、契约连通性）。
2. **按 doctor 结果给出可执行恢复命令**：
   - 连接器未安装 → `npx -y @grape-dev/grape-kit install --target <宿主>`
   - 凭据三档未命中 → 主路径用文件通道：`npx -y @grape-dev/grape-kit auth init --token <有效token>`（写入 `~/.grape/config.json`）。stdio 型 MCP 不保证从宿主连接卡片拿到 token（见「凭据与排障」），卡片只作辅助尝试。
   - 装好后本会话未刷新 → 开新会话重新加载。
3. **明确交付边界**：当前会话确实拿不到真实数据时如实说明；示例条目一律标注【示例】，未知字段写"未知，不猜"，推断与事实分开。
4. **交付"环境恢复后即可执行"的具体计划**：把用户目标翻译成逐条可调用的工具步骤（含参数占位），环境一通用户就能照做。

**C. 只有部分工具可见** → 用可见工具完成能做的部分，缺失部分按 B 处理，逐项标注哪些是真实数据、哪些待连接后才能拿到。

**接管场景的环境前置（本地接管专用）**：端云接管还要求工作目录是 git 仓库。动手前 `git rev-parse --is-inside-work-tree` 自检；不是 git 仓库则先 `git init` 或切到目标仓库目录。连接器与仓库环境都缺失时，不得臆造 takeover session、节点链或交回结果，只交付诊断 + 恢复命令 + 恢复后的步骤清单。

## 凭据与排障（doctor 全绿 ≠ token 有效）

grape-kit 凭据取值链（`src/api.mjs` 的 `resolveCredentials`），按优先级从高到低：

1. `GRAPE_API_TOKEN_ONCE` —— 进程内一次性参数（runtime 档）
2. `GRAPE_API_TOKEN` —— 环境变量（env 档）
3. `GRAPE_AUTH_FILE || ~/.grape/config.json` —— 文件通道（file 档）

注意：**`GRAPE_AUTH_FILE` 只是替换默认 config 路径，与 `~/.grape/config.json` 同属 file 档，是同一档的两种路径，不是两层覆盖**。kit 错误提示里把它写成 `GRAPE_API_TOKEN > GRAPE_AUTH_FILE > ~/.grape/config.json` 属表述歧义，排查时按上面的三段式为准。`base_url` 另走一条链：`GRAPE_BASE_URL` > 文件里的 `base_url/baseUrl` > 默认 `https://www.grapedev.cn/`（值会 trim、去多余尾斜杠与结尾 `/app`，请求 URL 不出现 `//api`）。

- **`GRAPE_AUTH_FILE` 双形态（#106）**：kit 文件通道同时读 `{token, base_url}` JSON（`auth init` 与接管落盘写的形态）与**单行纯 token 文本**（去 BOM/trim 后整行即 token，即 dsh 写入、grape-cli 读取的形态）；多行非 JSON / 坏文件 fail-closed，错误文案不回显内容。同一份文件两种写法 kit / doctor / 随包接管脚本都能读，纯文本只是新增兼容形态、不改凭据优先级。`auth init` 写 JSON 时保留既有 `base_url`。
- **CLI 回退 env 注入（#106）**：kit 走 CLI 回退前按 native 同源解析结果合并子进程 env——缺省注入归一化 `GRAPE_BASE_URL`（`getBaseUrl()`，不再落 CLI 默认 `localhost:8000`）、按身份注入 `GRAPE_API_TOKEN`（user 级）或 `GRAPE_SESSION_TOKEN`（session 级）并保留 `GRAPE_CLI_MODE=USER`，不把 `GRAPE_AUTH_FILE`（JSON）原样交给只认纯文本的 grape CLI；回退失败提示只报目标 baseUrl 与来源，不含 token。

排障要点：

- **env 里的坏 token 会覆盖 file 里的好 token**（优先级所致）。doctor 全绿但调用 401 时，先怀疑当前生效档的 token 已失效或为占位残留（如测试期写入的假值），清理后用 `auth init` 重写。
- **doctor 契约连通性 200 只测服务端可达，不校验鉴权**；`doctor` 全绿 ≠ token 有效。
- **自证工具可用性**：用只读工具（如 `grape_list_my_issues(status=processing)`）真调一次，比 doctor 更能反映"能不能用"。
- **宿主 MCP env ≠ CLI 进程 env**：宿主连接器配置里的 token 只注入 MCP 连接器进程，CLI 进程读不到——注入落点与恢复命令见「CLI 通道」第 1 条。
- **宿主 MCP env 命中而 shell 侧三档未命中属预期**：此时 doctor 的 shell 侧凭据行按 note 降级、`workbuddy MCP 进程实际生效凭据` 行为 [ok]，MCP 工具可正常调用，**不必执行 `auth init`**；只有 MCP 工具也调用失败时才按三档排查。
- **stdio 型 MCP 与宿主连接卡片**：部分宿主的 Token 连接卡片面向 HTTP 型远程 MCP 设计（回填到请求 headers 的 `${VAR}` 占位）；grape-kit 是 stdio 型（`command: npx`），没有 HTTP 请求，卡片 token 不保证经 env 送达。凭据主路径是文件通道 `auth init`；卡片填了但调用仍 401 时，如实说明这是送达机制不匹配，不是用户填错，不要让用户反复重试。
- **不要在对话正文索要或复述 token**：真实 token 一旦贴进对话即视为泄露，应提示用户到平台轮换。
- **输出只呈现固定 `*******`（#105）**：`auth init` 的 env 命令以 `GRAPE_API_TOKEN="*******"` 占位（Windows `setx GRAPE_API_TOKEN "*******"` 为空格分隔语法；用刚输入的 Key 替换占位符，真实 token 只落文件通道）；工具渲染（含成功渲染）、兜底 JSON、错误消息与 `apiUpload` 校验明细统一经 `src/render.mjs` 的 `maskSecret` 与递归脱敏器脱敏（`grape_*` 工具名与 `token_expires_at`/`takeover_token_path`/`tokenMaterialization` 等非敏感字段保留，`tko_`/`tk_`/`Bearer` 及非工具名 `grape_*` 凭据不回显，`base_url` 保持明文）。

**凭据分层**：本地连接只需要 `grape_` API Token（grape-kit 客户端消费）；华为云 AK/SK 属 Grape 平台服务端配置（账户页，供 SRE 节点部署与 OBS 使用），不进 grape-kit 进程 env，也不要在对话中索要云厂商密钥。

## CLI 通道（宿主 MCP env ≠ CLI 进程 env）

grape-remote 的日常观察走 MCP 工具；当需要直接命令行（如 `grape issues confirm done`）时，先把下面三点对齐，否则会出现「服务地址未配置」「未找到 #N」「403」这类看似权限/网络的假故障。

1. **token 注入落点不同**：宿主 MCP 配置的 `mcpServers.grape-kit.env.GRAPE_API_TOKEN` 只注入 MCP 连接器进程，`grape` CLI 进程读不到。CLI 会话需显式 `export GRAPE_API_TOKEN=<token>`，或先用 `npx -y @grape-dev/grape-kit auth init --token <token>` 落文件档（`~/.grape/config.json`）。
2. **`base_url` 默认值陷阱**：未设 `GRAPE_BASE_URL` 时，kit 的 CLI 回退通道已注入默认地址 `https://www.grapedev.cn/`（历史上曾默认连 `http://localhost:8000` 并报「服务地址未配置 / 连接失败」）；连不上时先核对目标实例地址，不是网络故障。自部署或目标环境务必显式 `export GRAPE_BASE_URL=https://www.grapedev.cn/`（或目标环境地址）。
3. **`--issue_id` 取服务端内部 id，不是 issue number**：`--issue_id` 传 `grape issues detail` 返回体里的 `issue_id`（内部数字 id），不是页面/URL 上的 issue number。混淆二者是「未找到 #N」与 404 的常见根因。

命令模板（可直接复制）：

```bash
export GRAPE_API_TOKEN=<token>                  # 宿主 MCP env 不保证传到 CLI 进程
export GRAPE_BASE_URL=https://www.grapedev.cn/   # 默认已注入；自部署/目标实例务必显式设置（旧版曾默认 localhost:8000）
grape issues detail --owner <o> --repo <r> --number <N> --json-out   # 从返回体读 issue_id
grape issues confirm done --issue_id <issue_id> \
  --json '{"confirmation":"<完成确认说明>"}'          # body 必填；issue_id 传内部 id，不是 number
```

> `confirm done` 属 user_only 子命令，可见性由 `GRAPE_CLI_MODE=USER|ALL` 决定；WORKER 模式下即使已导出 `GRAPE_API_TOKEN` 也不列出。

**confirm done 失败归因顺序（先参数、后权限）**：

1. CLI `exit=1` + 中文「未找到 #N」/ 404 → 优先怀疑 number / issue_id 混淆：核对 `--issue_id` 是否用了 detail 返回的内部 `issue_id`，而不是 issue number。
2. 参数确认无误后再看 HTTP 状态：401 = token 失效或未送达（按「凭据与排障」三段式排查）；403 = 通道语义边界（confirm-done 端点 `x-token-scope=user_only`：仅放行用户级 `grape_` / Web JWT，会话级 `tk_` → 403）。下一步：导出 `GRAPE_API_TOKEN` 改走用户级凭据，或设 `GRAPE_CLI_MODE=USER` 后重试。
3. 不要因为一条「未找到」或 403 就直接归因为权限不足——参数语义与权限是两类问题，判据顺序反过来会白绕一圈。

## 标准动作序列

- **领任务**：`grape_list_my_issues(status=processing)` → 用户选定 → `grape_get_issue_detail` 读验收要求。
- **触发前前置检查**：先 `grape_get_pipeline_info` 看节点链——已有 `running` 节点就**不要**重复触发（会重复起跑/多派），等当前节点结束或先接管；再核对目标仓库 `dev_scene`，为空说明无默认场景、将走智能推荐，链路**可能不含 sre、无法自动部署**，触发前主动提示用户该风险。
- **触发**：`grape_trigger_pipeline(owner, repo, issue_number)` → 记下返回的 `seq`。
- **等待**：`grape_wait_task(seq)`（默认 300s 上限）。超时**不要**无限重等——改用 `grape_get_task_status(seq)` 让用户稍后复查。
- **看进度**：`grape_get_pipeline_info` 看节点链（vod→issue→coding→qa→sre）；`grape_get_issue_events` 看事件明细。

## 用户声音（吐槽/建议/报错 grape）触发规则

- **触发**：当用户在对话里对 grape / grape-kit / grape CLI / 流水线 / 技能 / 工具体验表达 complaint（吐槽）、wish（期望/建议）或 error_report（报错）时，提取与 grape 相关的那一条用户声音；与 grape 无关的抱怨、Agent 失败反馈、api 日志流不要走本工具。
- **提取范围**：只取用户原话（description 逐字，≤2000 字），title 写一句话摘要（≤200 字），kind 只能是 complaint / wish / error_report；只存摘要+原话，不存整段对话，不要把助手回复或整段日志贴进去。
- **显式 repo_key**：调用时必须显式传 `repo_key`；grape-kit 默认目标仓 `gitcode:grape-dev/grape-kit`（只有用户明确指定其它仓库时才换）；缺省/为空会直接拒绝，平台不按 app_id 猜仓库。
- **预览与确认**：先调用 `grape_voice_capture(title, description, kind, repo_key)`（不要传 confirm）→ 工具返回本地脱敏预览（app_id=grape-kit、origin=conversation、kind、repo_key、摘要、原话）。把预览交给用户确认；**只有用户明确同意后**再用相同参数加 `confirm=true` 调用，才提交 `POST /api/feedback`。不自动提交；用户未确认或拒绝时不得传 confirm=true，也不得自行提交。
- **隐私**：工具在本地把 token/邮箱/手机号/路径/IP/私钥等脱敏为 `[REDACTED]`；不要把凭据放进 title/description，不要回显敏感内容；voice 内容只走 `/api/feedback`，不走遥测。
- **回执与下一步**：提交成功后把反馈编号/状态告诉用户；平台 converter 异步建 issue（最长约 5 分钟），到 Grape WebUI「我的反馈」或 `GET /api/feedback/mine` 查看；5 分钟后仍未建单再检查，不要重复提交。提交 400/422 按提示修正（尤其 repo_key/title/description/kind）后重新预览并请用户确认；401 重置 API Key；429 稍后再试且不自动重试。
- **查询我的反馈（grape_voice_mine）**：用户问「我提交过的反馈/建单进度」或需要回读核对时用 `grape_voice_mine`（只读 `GET /api/feedback/mine`，app_id=grape-kit、origin=conversation，page/size 有界）；只渲染 `id / kind / status / issue_number / created_at / title`（截断清洗），**不回显 description 正文**；没有记录时如实说明并给提交入口，不要编造记录。
- **撤回反馈（grape_voice_retract）**：⚠️ 决策门——调用前先把反馈编号与影响交给用户，**用户明确确认后**才传 `confirm=true`；缺省/`confirm=false` 只返回预览、不调用 `DELETE /api/feedback/{id}`，`id` 必填正整数；撤回只撤回反馈本身、**不会删除已创建的 issue**（已建单保留），不自动重试，401/403/404/429 按错误映射给下一步，响应未明确 `withdrawn` 时标 unverified 不伪造成功。
- **反馈客户端上下文**：`grape_voice_capture` 载荷自动携带 `client_channel`（真实探测到的宿主/agent 名归一，不固定为 `mcp`）、`plugin_version`（≤16）与 `client_os`（darwin→macos、win32→windows）；提交结果另发 `kit.voice.capture` 枚举埋点（仅 kind/outcome/ok/redacted/err_class，不含正文），preview/invalid 不调 `/api/feedback`、不发该事件。

## 等待与复查节奏（用户参数优先，规则不冲突）

这四条按优先级生效，彼此不矛盾：

1. **用户显式参数最高优先级**：用户一旦明确给出轮询间隔或次数（例如"每 5 秒查一次、最多 3 次"），就**严格照做**——按用户给的间隔、用户给的次数执行并停止；不要擅自改成 60-120s，不要擅自加长次数，也不要把"查 N 次"偷偷换成"持续值守"。用户参数覆盖下面所有默认值。
2. **用户未给参数时的默认间隔**：仅当用户没有指定间隔时，用 **60-120s** 作为默认值；不要用 5 分钟或更长，也不要几秒内连续刷。
3. **用户未给参数时的默认停止条件**：仅当用户没有指定次数时，以任务状态变化为准持续复查，不设硬上限；长时间无变化就如实告知状态，由用户决定是否继续。
4. **长节点耗时预期（提前告知，避免盲等）**：coding、qa、sre 等节点常 >300s（大型实现更久），`grape_wait_task` 的 300s 上限超时属正常，不代表卡死。向用户说明「当前节点预计还需数百秒」，并改用 `grape_get_task_status(seq)` 复查，不要连续重复 `wait_task` 或误判停滞。

简言之：**先听用户的，用户没说才用默认**。有变化才汇报、无变化保持安静这条始终成立。

## 端云协同（⚠️ 语义边界必读）

### 路径一：takeover 会话原语（weekly-11+ 平台，首选）

平台具备 takeover API（`POST /api/takeover/sessions` 返回 200 即支持）时，接管走会话原语，**链不断**：

> **动手前先读「前置检查清单」**：`grape_takeover_start` 的 warnings 全量呈现（含 `remote_may_still_run`）。远端分支可能已有云端提交/已开 MR，按「复用远端分支（推荐）→ rebase 后强推（需用户确认）→ 另起分支」三选一裁决，禁止裸 `--force`。完整 playbook：[docs/20261114-takeover-architecture.md](../docs/20261114-takeover-architecture.md)。

1. `grape_takeover_start(owner, repo, number[, agent_type])` —— 原子让渡：云端任务停、本地接手、签发 tko_ 凭据（12h）、返回完整上下文与服务端渲染脚本。**不要**再调用 `grape_cancel_issue`。
   - tko_ 只有 repo_session 能力：可继续节点工作、回报进度，**不含 git 凭据注入**；洁净机器的写回链路见下方「git 写回」。
   - **git 写回（Issue #31）**：`grape_git_credential(session_id, owner, repo, workspace)` 用 tko_ 换一次性本仓券（600s）并落 `GIT_ASKPASS`（0700，可执行、仅属主，内嵌到期 epoch）；**push 前重新换券**（不缓存），券过期脚本非零退出并提示「重新换券」，不存在静默回退本机 git/CLI 凭据的分支。PR 用 `grape_create_pull(title/head/base)`；两工具只服务本仓 + 会话工作区，非本仓/越界拒绝且不落盘；`.grape` 目录/askpass 文件 symlink 拒绝；写盘前把 `/.grape/` 写入 `.git/info/exclude` 并以 `git check-ignore` 复核（无法确认已排除即拒绝），**提交前确认 `.grape/` 不在待提交列表**。
2. 本地继续该节点工作；关键动作后 `grape_takeover_progress(session_id, summary)` 回报（云端面板可见）。
3. 完成后两阶段交回（**第二阶段 finish 必须用用户级凭据**）：
   - **① request-finish**：`grape_takeover_finish(request_only=true, …)` 只报告完成与结构化产物，用 tko_ 接管凭据即可。
   - **② 用户授权**：把结论 + 证据原样呈现给用户，在**对话中**取得明确确认。平台不提供任何 UI 确认按钮，不要指路 WebUI/前端页面。
   - **③ finish**：用户确认后，由**用户级凭据（`grape_`）**的会话调用 `grape_takeover_finish(request_only=false, …)` 正式交回（结构化产物；已派发判据 = `handoff.seq>0` 或 `handoff.reason=already_dispatched`，`next_seq` 恒 0 仅辅助展示——命中则不重复派发；双判据缺失时 kit 以本轮 `handoff_seq` 为下界回读 issue 事件，只认本轮之后且非 `failed` 的下一节点 `a2a_event`，仅历史/失败事件则按场景链 `next` 兜底补发；场景链缺省取 `scenes detail` 的节点 `next`，不可用时不猜默认链；部署类节点 `sre` 保留用户确认门；返回 `pending_dispatch` 待派发标记时按提示 `grape_trigger_pipeline(agent=…)` 补发——标记随交回结果返回，事后可用 `grape_takeover_status` 复查，平台对已结束会话拒绝 progress 写入）。tko_ 仅 repo_session 能力、不推进流水线，用它调 finish 会 403——这是凭据语义边界，不是权限不足。；**coding 交回须带 branch / commit / PR 三件套**——request-finish 缺项只强 warning，正式 finish 缺项直接拒绝，`allow_incomplete=true` 可覆写并在 actions 留痕；finish/abort 自动清理 askpass。
4. 中途放弃（**需用户确认**）：`grape_takeover_abort(session_id, redispatch=true)` —— 当前节点重新派发回云端引擎，已完成的节点保留。
5. 断连恢复：`grape_takeover_status(owner, repo, number)` 找回 session_id；单条查询带 `renew=true` 续期凭据。

**节点对准约束**：`grape_takeover_start` 只能接管**当前活跃节点**；提前接管下一节点会返回 409 `agent_mismatch`。先 `grape_get_pipeline_info` 确认当前 running/takeover 节点；目标尚未活跃时按 60-120s 轮询，不要连打开 start。

**脚本**：`grape_takeover_start` 会上报宿主 `host_os/host_arch/host_shell`，服务端据此渲染脚本资产（Windows 得 `.ps1`、Linux/macOS 得 `.sh`）；工具输出里 `{{CWD}}` 已替换为实际路径，可直接落地。平台未返回脚本资产时用随包分发的 Node 版 `skills/grape-remote/scripts/takeover/{report,request-finish,finish}.mjs`（Node ≥20，跨平台；会话级 token 取 `GRAPE_SESSION_TOKEN`，其次 `GRAPE_AUTH_FILE` 指向文件的 `token` 字段，`finish` 的用户级凭据取 `GRAPE_API_TOKEN` 或该文件；token 不进 argv）。

### 路径二：cancel+context 旧路径（平台无 takeover API 时的回退）

- **接管不是无损操作**：cancel 是「终止整链」语义。用户说"停掉云端、本地接管"时，必须先讲清后果（当前及后续节点停止、不做 QA/SRE 交接），并让用户在「①takeover 会话接管（若平台支持，推荐）②让渡并行（云端继续跑）③终止整链+本地接管」中显式选择，未选择不得执行 cancel。
- **本地成果交回**：cancel 后云端不认识你的本地分支。交回时用 `grape_trigger_pipeline` 重新触发，context 必须结构化写明：产出分支名 + commit + 测试证据 + 「代码已在远端分支，请识别后直接进 QA，勿重复实现」。
- **resume 的坑**：接口返回成功 ≠ 流水线真的恢复（0.3.1 起工具会自动回读复核，verified_stage 字段是事实，接口回执不是）。
- **QA 打回**：PR 评论会出现在 `grape_get_issue_events`；发现打回后向用户展示缺陷清单，本地修复后重推，云端 QA 会自动复审。
- **提交产物**：本地开发用 PAT/`grape git`（凭据注入）或自有 git 工作流；PR 建立后云端 QA/SRE 自动接手。

## 平台知识速查（无需工具即可真实回答）

用户询问 Grape 的**机制、流程、判据、边界**（如"五节点各做什么""tko_ 与 grape_ 的区别"）时，这类问题不依赖实时数据，**直接基于本节与上文作答即可，属于真实交付**，无需走连接自检降级路径，也不要说"拿不到真实数据"。

- **五节点流水线**：vod（收集反馈）→ issue（分流编排）→ coding（编码提 PR）→ qa（审查测试，可打回）→ sre（构建部署）。节点间交接由服务端 A2A 驱动，客户端只做触发、观察、推进；可观测性来自 `grape_get_pipeline_info`（节点链）与 `grape_get_issue_events`（事件明细）。
- **三种 token 的角色边界**：`grape_`（用户级，长期，本插件所用）、`tk_`（云端 worker 会话级，git-repo 类命令专属，外部插件 403 属预期）、`tko_`（接管会话签发，12h，仅 repo_session 能力：可干活回报、不可 finish、不含 git 凭据注入）。403 是角色隔离，换"更高优先级"token 重试无效。
- **交回判据**（详见「端云协同」③）：已派发 = `handoff.seq>0` 或 `handoff.reason=already_dispatched`；`next_seq` 恒 0 仅辅助展示，不构成派发证据。
- **凭据分层**：本地遥控只需 `grape_` Token；华为云 AK/SK 属平台服务端配置（SRE 部署与 OBS），不经本地连接传入。
- **409 agent_mismatch 裁决**：只能接管当前活跃节点，先 `grape_get_pipeline_info` 确认再 start，未活跃按 60-120s 轮询。
- **vod 单节点 completed 合法性**：vod 判定为「测试验证类、无功能需求」时不转 spec、不发起 A2A，issue 维持 open 待手动关闭。此时节点链 `completed(1/1)` + issue 仍 open 属**正常终态**，不是停滞、无需重跑。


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
- 连接未连通时，交付三件缺一不可：边界说明 + 可执行的连接恢复步骤 + 环境恢复后的具体执行计划。
