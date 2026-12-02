# Issue #46 · 方案设计

## 方案

**单源 helper + 既有三件套复用**，不新造档位判定与渲染：

```
authProbeChecks()  (async, grape-kit.mjs)
  ├─ resolveCredentials(process.env)   → token / baseUrl / sourceKind
  ├─ 无 token → return []              → 零请求，行为同改动前
  ├─ apiRequest('GET','/api/auth/me', {timeoutMs:8000})
  │    ├─ 200 → ok（...用户：<name>；当前档位 <档>）
  │    ├─ 401 → GrapeApiError.hint / hintFor(401) + 档位（env 档附清理提示）
  │    └─ 其它 → note（非凭据结论）→ [--]
  └─ 返回 [['凭据有效性（GET /api/auth/me）', 值]]，交由 printChecks 三态渲染
```

- 档位标签：`sourceKind` 三档派生，file 档取 `source` 的 `file:` 之后路径；token 不出现在任何输出。
- 401 与网络错误严格区分：只有 401 出 `[!!]`；`status=0` / 5xx 一律 `note → [--]`，避免把网络故障
  二次误报成凭据故障。

## 接线

| 入口 | 改动 |
|------|------|
| `doctorWorkbuddy/Codearts/Officeace/Dsh/Codex/Openclaw/Hermes/Atomcode/Trae` | `function` → `async function`；`if (probe)` 块内紧邻连通性 push `...(await authProbeChecks())` |
| `doctorOpencode` | 既有 probe 块内，`服务端能力探测` 之后 push `...(await authProbeChecks())` |
| `doctorAll` | probe 块同位置追加 |
| 分发 `doctorAll(!!arg('probe'))` | 补 `await` |

`HOSTS[n].doctor(...)` 两条分发路径已 `await`，转 async 后行序不受影响。

## 测试（seam = CLI 公开入口）

`test/doctor-probe.test.mjs`：本地 `http.createServer` stub（参考 `test/api.test.mjs` 的 `serveHealth`），
记录请求路径，`GRAPE_BASE_URL=http://127.0.0.1:<port>`、`GRAPE_API_TOKEN=grape_fake_...`：

1. 200（`{user:{name:'alice'}}`）→ `[ok] 凭据有效性` 含用户名与 `② env`，退出码 0，stdout/stderr 无 token。
2. 401 → `[!!]` 含 `401`、`app/#account/profile`、`② env`、`覆盖 file`，无 token 明文。
3. 网络错误（关闭端口）→ `[--]` note「非凭据结论」，不出现 `[!!] 凭据有效性`。
4. 无 token（清空 env + 空 GRAPE_HOME）→ 「未设置（需配置凭据）」，无「凭据有效性」行，
   `/api/auth/me` 请求数 0。
5. 不带 `--probe` → stub 总请求数 0，无「凭据有效性」行。
6. file 档（`GRAPE_AUTH_FILE` 指向临时 config.json）401 → `③ file`。
7. 裸 `doctor --probe`（汇总）200 → `[ok]`，退出码 0（覆盖 doctorAll await）。

## 风险

| 风险 | 缓解 |
|------|------|
| 9 个 doctor 转 async 漏 await → 行序错乱/未捕获 rejection | 全量核查调用点；单测跑裸 doctor + 单宿主两路并断言退出码 0 |
| 网络故障误报成凭据故障 | 仅 401 出 `[!!]`，其余 note |
| token 明文泄漏 | 只输出档位标签与 authFile 路径；单测断言无 token 子串 |
| 无 `--probe` 被引入网络行为 | helper 仅在 `if (probe)` 内调用，请求数单测兜底 |