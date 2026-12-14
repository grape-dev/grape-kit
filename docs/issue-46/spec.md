# Issue #46 · doctor --probe 增加 token 有效性探针

## 目标

`doctor --probe` 从「env 存在 + 服务端可达」升级为「**生效 token 实际可用**」：`--probe` 时用
`resolveCredentials()` 解析出的当前生效 token 真调 `GET /api/auth/me`，让「doctor 全绿但调用 401」
变成「doctor 明确 FAIL + 一步修复」。

## 现状（dev 分支）

- `envChecks()`：token 只判存在性（`ok（已设置，不回显）`），从不鉴权 → 「全绿」的来源。
- `priorityChecks()` / `credentialSourceCheck()`：runtime/env/file 三档 + 生效档已实现，
  `sourceKind` 可直接复用。
- `printChecks()`：`ok→[ok]` / `note→[--]` / 其余 `[!!]`。
- `connectivityCheck()`：只探 `/static/openapi.json`（公开端点，无鉴权）→ 200 与 token 有效性无关。
- `src/api.mjs`：`resolveCredentials`（`sourceKind`）、`apiRequest`（401 抛 `GrapeApiError.hint`、
  网络错误 `status=0`）、`hintFor(401)`。

## 需求

1. 新增 async `authProbeChecks()`（全宿主单源）：无 token → `return []`，不发任何请求。
2. 有 token → `GET /api/auth/me`，8s 超时，返回一行 `凭据有效性（GET /api/auth/me）`：
   - 200 → `ok（token 有效，用户：<name>；当前档位 <档>，不回显 token）`；
     `<name>` 依次取 `user.name → user.username → name → username → email`，全空用「（未返回用户名）」。
   - 401 → `token 无效或过期（401）：<hint>；当前生效档位 <档>`；env 档追加
     「env 值覆盖 file 档：优先清理 GRAPE_API_TOKEN（或 `auth init` 覆写全部通道）」。
   - `status=0`（网络/超时）→ `note（未完成：网络不可达/超时，非凭据结论；见「契约连通性」）`。
   - 其它状态码 → `note（未完成：服务端 <code>，非凭据结论）`。
3. 档位标签由 `sourceKind` 派生：`① runtime GRAPE_API_TOKEN_ONCE` / `② env GRAPE_API_TOKEN` /
   `③ file <authFile>`；不反推 `source` 字符串，不回显 token。
4. 接线 11 个 doctor 入口（10 个单宿主 + 裸 doctor 汇总；opencode 既有探针块），探针行紧邻
   「契约连通性」之后；9 个同步 doctor 转 async，`doctorAll` 调用点补 `await`。
5. 不带 `--probe` 零网络行为不变。

## 范围外

- 不改 `priorityChecks()` / `credentialSourceCheck()` 的渲染与判定。
- 不改 `auth init` 写入流程、`src/tools.mjs` MCP 工具错误路径。
- 不做 token 自动刷新/轮换、不做服务端契约变更。

## 验收

- AC1 失效 token：`[!!]` 含 `401`、`app/#account/profile`、当前档位；env 档含清理 env 提示。
- AC2 有效 token：新增 `[ok]` 行，其余项零回归。
- AC3 无 token：维持「未设置（需配置凭据）」，无新增行，`/api/auth/me` 请求数 0。
- AC4 单测覆盖 200/401/网络错误/无 token/不带 `--probe`，断言标记、文案、档位，stdout+stderr 无 token 明文。
- AC5 `npm test` 全量绿、`npm run smoke` 不回归。
- AC6 WorkBuddy 实机回归（sre 侧）。