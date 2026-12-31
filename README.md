<h1 align="center">@grape-dev/grape-kit</h1>

<p align="center">English | <a href="README.zh.md">简体中文</a></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@grape-dev/grape-kit"><img src="https://img.shields.io/npm/v/@grape-dev/grape-kit" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/@grape-dev/grape-kit"><img src="https://img.shields.io/npm/dm/@grape-dev/grape-kit" alt="npm downloads"></a>
  <a href="https://gitcode.com/grape-dev/grape-kit/blob/main/LICENSE"><img src="https://img.shields.io/npm/l/@grape-dev/grape-kit" alt="License: MIT"></a>
  <img src="https://img.shields.io/node/v/@grape-dev/grape-kit" alt="node">
  <a href="https://glama.ai/mcp/servers/grape-dev/grape-kit"><img src="https://glama.ai/mcp/servers/grape-dev/grape-kit/badges/score.svg" alt="Glama score"></a>
  <a href="https://github.com/grape-dev/grape-kit"><img src="https://img.shields.io/badge/MCP_Registry-listed-2563eb" alt="Official MCP Registry: io.github.grape-dev/grape-kit"></a>
  <a href="https://www.grapedev.cn/"><img src="https://img.shields.io/badge/grape-www.grapedev.cn-2563eb" alt="grape"></a>
</p>

<p align="center">
  <strong>Grape DevOps pipeline tools × mainstream agents</strong><br>
  Trigger, observe and advance Grape multi-agent DevOps pipelines from agents like opencode / CodeArts / WorkBuddy,<br>
  and atomically hand over cloud nodes to your agent via <strong>cloud-local collaboration</strong> — takeover sessions pull cloud nodes into your agent, results return to the platform in structured form, and the pipeline chain never breaks.<br>
  <a href="https://www.npmjs.com/package/@grape-dev/grape-kit">npm</a> · <a href="https://clawhub.ai/grape-dev/plugins/grape-kit">ClawHub</a> · <a href="https://glama.ai/mcp/servers/grape-dev/grape-kit">Glama</a> · <a href="https://github.com/grape-dev/grape-kit">GitHub</a> · <a href="https://www.grapedev.cn/">Grape website</a> · <a href="https://gitcode.com/grape-dev/grape-kit">Source</a>
</p>

---

Grape-kit helps **mainstream agents** (opencode / CodeArts / WorkBuddy / dsh / openclaw, etc.) use [Grape](https://gitcode.com/grape-dev/grape) safely and in a structured way — an AI-native DevOps platform with multi-agent pipelines (vod → issue → coding → qa → sre).

```
agent (MCP stdio: opencode / CodeArts / WorkBuddy / dsh…; other MCP-capable agents wire up manually)
  → grape-kit (67 tools · native HTTP · Markdown rendering · initialize-instruction bootstrap)
    → grape server (pipelines / events / takeover session API; CLI only as 401 fallback)
```

## Capabilities (67 tools)

- **Pipeline control**: trigger (the only A2A entry) · wait_task · task status · cancel/resume with decision gates
- **Issues & events**: list/detail/events/my-issues · create · structured hand-back templates
  - `grape_get_issue_detail` renders the issue body as fenced remote data (single-line sanitized title): up to 20000 chars inline, and above that it warns outside the fence with original/shown char counts and dumps the full body byte-for-byte into a 0700 temp directory (`grape-kit-issue-…`), returning the path and byte count. `grape_get_issue_events` shows at most the latest 20 events; when the server `total` exceeds 20 it explicitly states the omitted older event count and gives the full-stream exit `grape issues events --owner <owner> --repo <repo> --number <number> --json-out` (or WebUI).
- **Cloud-local collaboration** (v0.3.2+ core): **takeover sessions** atomically hand cloud nodes (e.g. coding) over to your agent — a `tko_` credential (12h) plus the full context bundle (prompt/env/workspace/skill/history) come back; your agent works locally and reports progress. Hand-back is two-phase: `request-finish` only reports completion, and after you confirm **in the conversation** the `finish` call hands back the structured result (the pipeline chain never breaks).
  - **Credential semantics**: `tko_` is repo_session-only (keep working the node / report progress, **no git credential injection**). `request-finish` works with `tko_`, but the final `finish` **requires a user-level credential (`grape_`)**; calling `finish` with `tko_` returns 403 by design. There is no UI confirm button — confirmation happens only in your chat with the agent.
  - **Skill materialization**: on takeover the platform-supplied `assets.skill` is materialized into your local workspace at `<cwd>/.grape-takeover-skills/<skill>/` (`SKILL.md` + `references/*`), and the render prints the on-disk path (`技能已物化：<path>` plus file count and whether references are included) — the takeover prompt's "skills are already materialized, read SKILL.md" stops being a promise. Both inline `files` and a `zip_url` bundle are supported (zip is extracted with Node's built-in `zlib`, zero new dependencies, store/deflate only); OBS reference-form entries (`files` entries holding only `__obs_key__`) are resolved through a short-lived signed URL in the asset or the `GET /api/skills/by-id/{id}/download` endpoint and extracted the same way — that endpoint requires a **user-level credential (`grape_`)**; `tko_`/`tk_` session credentials get 403 by design, and the failure line dispatches the next step accordingly. When neither resolves, materialization fails with the reason "the server must deliver inline/zip_url" and writes nothing (no more silent 0-byte files); entries with an explicit empty string are treated as missing content too. Older platforms send no skill bundle, so the render states "not materialized" explicitly, and a failed materialization only warns — it never invalidates the established session. Skill names go through a whitelist, entries reject path traversal / absolute paths / drive letters / symlinks, and `.skills/` is never written (the worker rmtree's that directory).
  - **Scripts & takeover credential materialization** (Issue #53): `bundle.assets.scripts` is written to `<cwd>/.grape-takeover-scripts/` (directory 0700, plain scripts 0600, exec scripts 0700); `bundle.env.GRAPE_SESSION_TOKEN` is written to `<cwd>/.grape-takeover-token` (0600, a JSON auth file) and `GRAPE_AUTH_FILE` points at it — a clean workspace can `export GRAPE_AUTH_FILE=<path>` so child processes continue as the tko_ identity. Before writing the token the client adds `/.grape-takeover-token` to `.git/info/exclude` and verifies with `git check-ignore` (credentials never reach a commit); script/credential failures only set `status:failed` + reason and warn in the render — the established session stays valid, and the token is never echoed.
  - **Per-endpoint credential routing** (Issue #53): `progress` / `request-finish` use tko_ (`GRAPE_SESSION_TOKEN`, or the materialized token `GRAPE_AUTH_FILE` points at), while `status` / `abort` / `finish` use the user-level `grape_`. Mismatched identities never silently fall back; they return `required_auth` (which credential class the endpoint needs plus the next step). The two server statuses keep **separate** exits: **403 → `required_auth`** (identity/capability boundary — do not retry, do not swap tokens), while **401 → `token_expired`** (that credential is itself invalid or expired: an expired `tko_` means reopen the takeover or renew the session credential, an expired user-level credential means reset the API Key — the two remedies stay on their own lines, never merged).
  - Platform requirement: weekly-11+; older platforms fall back to the legacy read-only context automatically. Full sequence: [docs/20261114-takeover-architecture.md](docs/20261114-takeover-architecture.md)
  - **Local takeover workspace override** (Issue #37): `grape_takeover_start` accepts an optional `workspace` (absolute local path). The resolution priority is `workspace` > `bundle.workspace.cwd_hint` > `process.cwd()`; skill materialization, the scripts' `{{CWD}}`, and `GRAPE_AUTH_FILE` are all resolved against the local path, and the result carries `workspace_effective`. When it differs from the cloud `cwd_hint`, the render explicitly states that the cloud path does not exist locally instead of silently substituting. `GRAPE_AUTH_FILE` is rewritten only when it carries `{{CWD}}` or lies under `cwd_hint` (the platform default `<hint>/.grape-takeover-token` is covered by the latter); custom absolute and relative paths are left untouched with a hint to verify/source. `grape_git_credential` shares the same session-root resolution: when `cwd_hint` exists locally it is the boundary (out-of-root paths are rejected), otherwise the explicit workspace is the root and the response explicitly discloses that no cloud boundary applies (`session_boundary` / `session_root_note`).
- **Pre-takeover self-check** (Issue #84): `grape_takeover_doctor` (MCP, read-only, zero network) and `doctor --takeover` (installer) share one check module — git on the MCP process PATH, `credential.helper`/GCM, token file path + `{token, base_url}` parsing (only the `token` field, never the whole JSON as a Bearer; an out-of-workspace `GRAPE_AUTH_FILE` only downgrades to `warn` and is still parsed), session credential (tko_) four-state — hit / landed-but-not-exported `warn` / file-parse `fail` / takeover not started `unknown` (decided by the runtime `resolveSessionCredentials`, so a non-takeover machine is never a FAIL) — runtime env (node >= 20, writable workspace, unknown when the workspace does not exist, Windows Git Bash/MSYS, GUI vs CLI form), and token permission 0600 (win32 degrades to an `icacls` note, never a false FAIL). Each item returns `ok` / `warn` / `fail` / `unknown` plus a copy-paste repair command; a failed pre-check only warns and never blocks the takeover. `grape_takeover_start` receipts embed the pre-check summary recomputed **after** credential/script materialization (no more "credential landed" and "credential missing" in one receipt), and materialization failures carry stable reason codes (`git_missing`, `git_check_ignore_failed`, `path_not_writable`, `scripts_body_missing`, `scripts_cwd_unrendered`, `scripts_too_large`, ...) rendered code-by-code as executable repair steps; `required_auth` renders a fixed "symptom → cause → fix steps" section separating session-credential gaps from user-level identity mismatches. Bundled takeover scripts share the same token rule: `resolveCreds()` reads the `token` field via `GRAPE_AUTH_FILE` (default `<GRAPE_HOME>/config.json`, session-class only) and `resolveUserToken()` handles `finish`'s user-level credential.
- **Read-only review** (Issue #53): `grape_list_pulls` / `grape_get_pull` / `grape_get_pull_files` (PR list / detail / diff file list, session-scoped tk_/tko_) · `grape_get_issue_review_result` (QA verdict: verdict/reason/evidence + recent review events + review_point). All GET-only — no PR creation, review or merge; identity mismatch renders `required_auth`.
- **Grape sessions / Grape chat** (Issue #103): six `/api/chat/*` tools — `grape_list_chat_conversations` (read-only, recent 20 only, no pagination, never outputs `user_gitcode_token`) · `grape_ensure_issue_chat` (idempotent ensure-issue; returns `conversation_id`, `deleted`, platform deep link; `deleted=true` means the platform will not recreate it and no id is fabricated) · `grape_get_chat_messages` (read-only history with `before` cursor, default ~50 messages per page, conversation whitelist, `[chat_img:...]`/`[chat_file:...]` absolute links, bodies over 3000 chars truncated with an explicit warning) · `grape_send_chat_message` (write, requires user confirmation first; renders HTTP 200 `error_code`/`engine_guide` receipts) · `grape_wait_chat_reply` (read-only polling, timeout default 120s ≤300s, 1.5–2s interval, terminal done/error/cancelled/not_found, tolerant of fresh-queue 404, `timedOut` never claims completion) · `grape_recall_chat_message` (write, requires user confirmation first; native-only, no 401→CLI fallback). All six use user-level `grape_` credentials only: `tk_`/`tko_` return structured `required_auth` without switching identity, 401 gives `token_expired` recovery, 403 is a channel boundary. Attachments (`image_data`/`file_data`/`video_data`) are not exposed in v1 — use WebUI/CLI.
- **Scenes & repos**: list_scenes (market / repo copies) · apply_scene (creates the repo copy, optional set-default; name-collision preflight returns reuse/rename advice instead of a bare 409) · set_repo_scene (repo default = which pipeline new issues take) · host_repo · sync_repos (`repo=` filter + `page`/`page_size`, explicit truncation marker) · managed/member repos (missing fields marked `(not returned by the endpoint)`, roles normalized to Member/Maintainer/Admin) · project templates · project-info
- **Search, knowledge & skills**: search (all/event/repo/agent) · skills ×6 (list/search/detail + **upload/update/convert**: local preflight, auto ZIP with top-level dir, full server `errors`) · knowledge ×2 · dashboard
  - `grape_get_skill_detail` returns the **full** SKILL.md (the old 3000-char cut is gone); above **64KB (UTF-8 bytes)** the body is written **byte-for-byte** to a temp file and only a 2000-char preview plus an explicit `已截断，全文在 <path>` notice (with the byte count) comes back.
  - **Capability handshake & multi-skill fail-closed** (Issue #32): before a takeover the client handshakes `GET /api/health` for the server `version` + `capabilities[]` (cached in-process for 300s; `GRAPE_CAPABILITIES_TTL_MS` overrides, `GRAPE_CAPABILITIES_REFRESH=1` forces a refresh). When a node requires more than one skill and the server does not declare `skills.multi`, `grape_takeover_start` **refuses** with the stable code `E_CAP_UNSUPPORTED_MULTI_SKILL` plus required skills, server version, supported capabilities, capability source, handshake time and three remediation steps — it never silently runs only the first skill. Old servers (404 / missing fields) are treated as single-skill only; the single-skill path is unchanged. `takeover_bundle.v2` does **not** imply `skills.multi`; the only client criterion is `skills.multi`. The handshake also declares `client_capabilities` (`skills.multi=true`, `review.decide=true`) so newer servers can reject old clients. `review.decide` (server 2.3.1+): `grape_review_pass` / `grape_review_reject` resolve the internal issue id and call `/api/issues/{issue_id}/review-pass` / `/review-reject` with `target`/`evidence`/`pr_number` or `target`/`reason`; the legacy `comment` arg maps to `evidence`/`reason`, and replies surface `changed`/`status`/`reason` so a no-op is never reported as success.
- **Scenes & repos**: list_scenes · apply_scene · host_repo · sync_repos (`repo=` filter + pagination + truncation marker) · managed/member repos (missing fields marked, roles normalized) · project templates · project-info
- **Search, knowledge & skills**: search (all/event/repo/agent) · skills ×3 · knowledge ×2 · dashboard
- **User voice capture**: `grape_voice_capture` extracts one grape-related `complaint` / `wish` / `error_report` from the conversation: `title` = summary, `description` = the user's original words verbatim (locally redacted), `kind`, `app_id=grape-kit`, `origin=conversation`, and an explicit `repo_key` (default `gitcode:grape-dev/grape-kit`; missing/empty is rejected, never inferred from `app_id`). The first call returns a preview only; it will **never auto-submit** — after the user confirms the preview in chat, call again with `confirm=true` to `POST /api/feedback`. Only the summary + original words are stored (no full conversation); voice content does not go through `/api/track/voice` or telemetry.
- **Voice feedback lifecycle**: `grape_voice_mine` queries your own feedback (`GET /api/feedback/mine`, read-only) and renders only `id / kind / status / issue_number / created_at / title` — it **never echoes the `description` body**; `grape_voice_retract` withdraws one feedback (`DELETE /api/feedback/{id}`, id required positive integer) under a mandatory user confirmation gate: without `confirm=true` it returns a preview and calls zero DELETE, only `confirm=true` deletes; withdrawal never deletes an already-created issue (`withdrawn / converted / issue_retained / issue_url / issue_number` are rendered), it never auto-retries, and 401/403/404/429 are mapped to explicit next steps. Feedback payloads carry `client_channel` (real detected agent/host name normalized from opencode/workbuddy/codearts/officeace/dsh/codex/openclaw/hermes/atomcode/unknown — never hardcoded to `mcp`), `plugin_version` (≤16 chars), and `client_os` (darwin→macos, win32→windows).
- **Worker onboarding**: register this machine as a grape execution engine (`grape_worker_onboard`)
- **Self-management** (v0.4.1+): `grape_kit_version` (version panorama: local kit / npm latest / grape CLI / server reachability + contract version / credential source) and `grape_kit_check_update` (update check with a 3-day `dismiss` cooldown) run read-only in-process; `grape_kit_upgrade`, `grape_kit_install` and `grape_kit_uninstall` only **generate copy-pasteable commands** (install form detection: global npm / npx cache / ClawHub / local dependency) — the tools never execute anything, the user confirms and runs them. Command generation only, no silent execution.

## Quick Start

> If `--target` is omitted, the installer auto-detects agents on your machine:
>
> - **None detected**: interactive terminals show an agent picker; non-interactive shells error out with the supported target list.
> - **One detected**: installs directly to it.
> - **Multiple detected**: installs to all detected agents (`--target all` equivalent); pass `--target <agent>` to pick one.
> - `trae` is **project-level**: it is not part of `--target all` (an all-target run cannot know the project), so install it separately with `--target trae` from the target project directory; install/uninstall is refused when the current directory equals `$HOME` (no user-level writes).

### Supported hosts (10 targets)

| `--target` | Config path | Format / notes |
|---|---|---|
| `opencode` | `~/.config/opencode/opencode.json(c)` | JSONC `mcp.grape` + skill copy |
| `workbuddy` | `~/.workbuddy/mcp.json` | JSON `mcpServers.grape-kit` + skill copy |
| `codearts` | `~/.codeartsdoer/codearts_cli.jsonc` | JSONC `mcp.grape-kit`, restart the entry in the IDE |
| `officeace` | `~/.officeace/mcp.json` | import-only manifest (`mcpServers.grape-kit`) |
| `dsh` | `$DSH_HOME/profiles/web/cordis.patch.yml` | YAML managed block + skill copy |
| `codex` | `~/.codex/config.toml` | TOML `[mcp_servers.grape-kit]` + `[mcp_servers.grape-kit.env]` |
| `openclaw` | `~/.openclaw/openclaw.json` | JSON `mcp.servers` (legacy `mcpServers` compatible) |
| `hermes` | `~/.hermes/config.yaml` | YAML `mcp_servers` + skill copy |
| `atomcode` | `~/.atomcode/mcp.json` (`ATOMCODE_HOME` override) | JSON `mcpServers` |
| `trae` | `<project>/.trae/mcp.json` (`GRAPE_TRAE_CONFIG` override) | JSON `mcpServers`; project-level only, aligned with the official Trae MCP entry |

Prerequisites: **Node >= 20** (no Python needed — native HTTP since v0.3.0). Credentials go through environment variables:

```bash
export GRAPE_BASE_URL=https://www.grapedev.cn/
export GRAPE_API_TOKEN=grape_xxx      # API Key: https://www.grapedev.cn/app/#account/profile
# Agents that sanitize env vars: file channel ~/.grape/config.json {"token":"grape_xxx","base_url":"..."}
```

### Credential priority & `auth init`

One entry point writes credentials; the resolution order is fixed and shared by the API client, `doctor`, and takeover scripts:

1. `GRAPE_API_TOKEN_ONCE` — runtime, current process only (highest)
2. `GRAPE_API_TOKEN` / `GRAPE_BASE_URL` — environment channel
3. `GRAPE_AUTH_FILE` or `~/.grape/config.json` (the directory can be overridden with `GRAPE_HOME`) — file channel

```bash
# write the file channel (mode 600, BOM stripped) and print the matching env commands
npx -y @grape-dev/grape-kit auth init --token grape_xxx --base-url https://www.grapedev.cn/
npx -y @grape-dev/grape-kit doctor     # shows the full runtime > env > file chain (never echoes the token)
```

`auth init` writes to `GRAPE_AUTH_FILE` when it is set, otherwise `GRAPE_HOME/config.json` — the write target is always identical to the resolution target, and the file is read back and verified after writing. In `doctor` output the effective tier shows `[ok]`; missed/overridden tiers show `[--]` (informational, no action needed).

The file channel accepts **two formats** for `GRAPE_AUTH_FILE`: a `{token, base_url}` JSON object (written by `auth init`) or a **single-line plain-text token** (the dsh / grape-cli form; BOM stripped and trimmed, the whole line is the token). Empty files, multi-line non-JSON text and malformed JSON fail closed without echoing the content. JSON stays the richer form because it also carries `base_url`; `auth init` rewrites the file as JSON and keeps an existing `base_url` when `--base-url` is omitted. Every CLI fallback spawn (`runGrape`) merges the same address/identity into the child env: `GRAPE_BASE_URL` is the normalized `getBaseUrl()` (never the CLI default `localhost:8000`), user-level `GRAPE_API_TOKEN` and/or session-level `GRAPE_SESSION_TOKEN` are injected by identity, `GRAPE_CLI_MODE=USER` is preserved, and the JSON `GRAPE_AUTH_FILE` path is not passed through to the plain-text-only CLI. Fallback failure messages report the target baseUrl and its source but never the token.

`base_url` follows the same fixed precedence: `GRAPE_BASE_URL` > the file's `base_url`/`baseUrl` > the default `https://www.grapedev.cn/`. Values are trimmed and extra trailing slashes or a trailing `/app` are normalized away before requests (so request URLs never contain `//api`); `auth init` without `--base-url` writes the default `https://www.grapedev.cn/`, and an existing config without `base_url` resolves to that default at runtime without rewriting the user file.

**Display masks (Issue #105)**: every display surface (stdout/stderr logs, successful tool rendering, fallback JSON, error messages, `apiUpload` validation details) shows tokens only as the fixed `*******` — `MASKED_TOKEN` / `maskSecret` in `src/render.mjs` is the single source, and a recursive redactor masks exact secret-named keys plus `tko_` / `tk_` / `Bearer ...` / non-tool-name `grape_*` strings while preserving `grape_*` tool names and non-sensitive fields such as `token_expires_at`, `takeover_token_path` and `tokenMaterialization` (handling circular references and large payloads, redacting before truncation). `auth init` (TTY or non-TTY) prints `export GRAPE_API_TOKEN="*******"` / `setx GRAPE_API_TOKEN "*******"` and tells you to replace the placeholder with the Key just entered; the real token is written only to the file channel. `base_url` stays plain; API calls and credential files still use the real token.

Every `doctor` run also reports one `CHANGELOG version section` line comparing the kit's own `CHANGELOG.md` latest version section with `package.json` `version`: equal versions show `[ok]`; a missing or behind-CHANGELOG section shows `[--]` with a "file the changelog before release" note (the package is allowed to run ahead of the released changelog); `package.json` behind the CHANGELOG shows `[!!]` — the changelog entry must be written first, the package version never lags behind it.

A plain `uninstall` removes only the host entry and reports any leftover credentials. Add `--clean-global` to delete `~/.grape` (file channel + worker artifacts), the user-level `GRAPE_API_TOKEN`/`GRAPE_BASE_URL` (POSIX: the exact `export` lines are removed from rc files and the backup keeps only non-credential lines — a backup holding credentials would just be the token under a different name; Windows: two channels, `reg delete` for the user-level variables *and* the same rc cleanup applied to the `.bashrc` / `.bash_profile` / `config.fish` that Git Bash reads — POSIX rc files are not the only place a Windows box can keep the token), and only those `_npx` cache entries that contain `node_modules/@grape-dev`. `--clean-global` works with or without `--target` (with no host traces it still runs the global cleanup), and `--dry-run` previews what would be deleted without touching the disk:

```bash
npx -y @grape-dev/grape-kit uninstall --clean-global --dry-run   # preview first
npx -y @grape-dev/grape-kit uninstall --clean-global
```

> Uninstall scope: each host removes only the entry it wrote; when the config is left with nothing but the empty container it created (hermes' empty `mcp_servers`, JSON hosts' empty `mcpServers`), the file itself is removed too (backed up first, disclosed by `--dry-run` as well).

### Review credential matrix (Issue #54)

`grape_review_pass` / `grape_review_reject` resolve the internal `issue_id` and then call `/api/issues/{issue_id}/review-pass` / `review-reject`.

| Credential | review-pass / review-reject | confirm-done | Read (pipeline / list) |
|---|---|---|---|
| `tk_` (session) | ✅ allowed | ✅ allowed | ✅ |
| `tko_` (takeover, repo_session) | ❌ not allowed — keep working the node / report progress only | ❌ not allowed — takeover uses request-finish, final finish needs `grape_` | ✅ |
| `grape_` (user API Key) | ❌ 403 by design — run from a host holding a `tk_` session, or use the Grape WebUI | ❌ 403 — run from a host holding a `tk_` session, or use the Grape WebUI | ✅ |

When the server answers these endpoints with `405`, the client normalizes it to `403` with code `E_REVIEW_CHANNEL` and keeps `details.original_status = 405`, so "method not allowed" is never misread as a wrong path.

### OpenCode

```bash
npx -y @grape-dev/grape-kit install --target opencode
```

**Restart the session** after installation.

```bash
npx -y @grape-dev/grape-kit doctor --target opencode --probe
npm install -g @grape-dev/grape-kit             # update (then restart the session)
npx -y @grape-dev/grape-kit uninstall --target opencode
```

### CodeArts Agent (华为云码道)

```bash
npx -y @grape-dev/grape-kit install --target codearts
```

Writes the `mcpServers` entry into `~/.codeartsdoer/codearts_cli.jsonc` (global) or `<project>/.codeartsdoer/codearts_cli.jsonc` (project-level). After install, restart the entry in CodeArts: 设置 → MCP工具 → 已安装 → grape-kit → 「重启」.

```bash
npx -y @grape-dev/grape-kit doctor --target codearts --probe
npx -y @grape-dev/grape-kit update --target codearts
npx -y @grape-dev/grape-kit uninstall --target codearts
```

### WorkBuddy

```bash
npx -y @grape-dev/grape-kit install --target workbuddy
```

Writes `~/.workbuddy/mcp.json` (`mcpServers.grape-kit`, via npx — no global install) + skill to `~/.workbuddy/skills/grape-remote/`. **Just restart the host session** — no manual "trust" step is needed (verified: the server spawns without an authorization prompt). Credentials go through environment variables — **never** write them into mcp.json.

**First run on WorkBuddy 5.13.2**: there is no "expert marketplace" entry any more — open `Discover → Experts → Grape → Summon` (`发现 → 专家 → Grape → 召唤`), then **create a new task** before you start. Never resume an old Grape session: it carries previous context and pollutes results (discard it and create a new workspace/task). A new task having no Grape tag by default is expected. If the "log in again" dialog opens a blank page in IE, copy that login URL and open the same URL in **Chrome**, then go back to the new task. `doctor --target workbuddy` reports **host MCP effective credentials** (`mcpServers.grape-kit.env`) separately from **shell-side** credentials (runtime / env / file): when MCP env is injected, shell-side misses are informational notes and the MCP tools work — you do **not** need `auth init`.

```bash
npx -y @grape-dev/grape-kit doctor --target workbuddy --probe
npx -y @grape-dev/grape-kit update --target workbuddy
npx -y @grape-dev/grape-kit uninstall --target workbuddy   # removes entry + skill + receipt (config backed up)
```

### DeepSeek Harness (dsh)

```bash
npx -y @grape-dev/grape-kit install --target dsh
```

Writes a **managed block** into `$DSH_HOME/profiles/web/cordis.patch.yml` (default `$DSH_HOME` = `~/.dsh`): an `insert` row with `id: grape-kit`, `name: '@deepseek-ai/dsh-mcp-client'`, `transport: stdio`, and a `node` command pointing at the local MCP entry (falls back to `npx` when the script cannot be resolved). The `grape-remote` skill is copied to `$DSH_HOME/skills/`. Only the lines between the managed markers are touched — your own patch rows stay byte-for-byte intact and every write is backed up first. **Restart the dsh session** afterwards to load the new patch.

`@deepseek-ai/dsh-mcp-client` is a `web`-profile asset: the installer tries a best-effort install and never blocks on failure. If it cannot install it, run:

```bash
npx @deepseek-ai/dsh plugin --profile web add @deepseek-ai/dsh-mcp-client
corepack enable pnpm   # first, if pnpm is missing
```

```bash
npx -y @grape-dev/grape-kit doctor --target dsh --probe   # managed block / skill copy / dsh-mcp-client
npx -y @grape-dev/grape-kit install --target dsh          # re-assembly after upgrade (idempotent)
npx -y @grape-dev/grape-kit uninstall --target dsh        # removes the managed block + skill copy only
```

> dsh uses the **MCP minimal path** (all 67 tools reused unchanged). The full native Cordis plugin lives in [grape-dsh](https://gitcode.com/grape-dev/grape-dsh); the two coexist.

### Codex CLI

```bash
npx -y @grape-dev/grape-kit install --target codex
```

Writes a marker-delimited block into `~/.codex/config.toml`: `[mcp_servers.grape-kit]` (`command` / `args`, npx) plus the `[mcp_servers.grape-kit.env]` sub-table. Only the managed block and the `grape-kit` tables are touched — other tables and comments stay intact, every write is backed up first, and re-installing is byte-for-byte idempotent. **Restart the session** afterwards.

```bash
npx -y @grape-dev/grape-kit doctor --target codex --probe
npx -y @grape-dev/grape-kit uninstall --target codex   # removes the managed block / grape-kit tables only
```

### Hermes

```bash
npx -y @grape-dev/grape-kit install --target hermes
```

Writes `mcp_servers.grape-kit` into `~/.hermes/config.yaml` (YAML, comments and other entries preserved) and copies the `grape-remote` skill to `~/.hermes/skills/`. Hermes ships an MCP client, so the entry loads directly after a session restart.

```bash
npx -y @grape-dev/grape-kit doctor --target hermes --probe
npx -y @grape-dev/grape-kit uninstall --target hermes   # removes the entry + skill copy
```

### Atomcode

```bash
npx -y @grape-dev/grape-kit install --target atomcode
```

Writes `mcpServers.grape-kit` into `~/.atomcode/mcp.json`; the root can be overridden with `ATOMCODE_HOME`. Other connectors are preserved and every write is backed up.

```bash
npx -y @grape-dev/grape-kit doctor --target atomcode --probe
npx -y @grape-dev/grape-kit uninstall --target atomcode
```

### Trae

```bash
npx -y @grape-dev/grape-kit install --target trae
```

Writes `mcpServers.grape-kit` into the project-level `.trae/mcp.json` (Trae's official MCP entry, run from the project root); `GRAPE_TRAE_CONFIG` overrides the path. User-level `~/.trae/mcp.json` is intentionally not touched: when the current directory equals `$HOME` (where the project-level path *is* the user-level path) install/uninstall is refused with a pointer to run from the target project, and `--target all` excludes trae. Other servers are preserved and every write is backed up.

```bash
npx -y @grape-dev/grape-kit doctor --target trae --probe
npx -y @grape-dev/grape-kit uninstall --target trae
```

### openclaw (ClawHub marketplace)

```bash
openclaw plugins install clawhub:grape-kit@latest
```

The `clawhub:` prefix is the source (matching devkit's listing form). Verify with the plugin's MCP tools list (67 tools). Marketplace page: https://clawhub.ai/grape-dev/plugins/grape-kit

Alternatively, register the MCP server directly with the file-based installer (no marketplace needed):

```bash
npx -y @grape-dev/grape-kit install --target openclaw   # ~/.openclaw/openclaw.json: mcp.servers.grape-kit (legacy mcpServers compatible)
npx -y @grape-dev/grape-kit uninstall --target openclaw # dry-run with --dry-run
```

### Version check & update (all targets)

```bash
npx -y @grape-dev/grape-kit --version        # version check
npm install -g @grape-dev/grape-kit          # update (then restart the agent session)
npx -y @grape-dev/grape-kit uninstall        # uninstall, target auto-detected
npx -y @grape-dev/grape-kit uninstall --clean-global   # also purge ~/.grape + user env vars + _npx cache
```

A startup version check compares against the npm registry and reminds you once when a newer release exists (24h dedupe; disable with `GRAPE_KIT_SKIP_UPDATE_CHECK=1`). Mirror registries (npmmirror etc.) may lag 1-3 days — use `--registry https://registry.npmjs.org/` for the latest.

Then just talk to your agent:

```
> Which of my grape issues have pipelines running?
> Trigger the pipeline for issue #12 of acme/demo, then wait for a terminal state
> #12's coding node is running — take it over on this machine, keep the chain   ← takeover_start
> Done — report to the platform, wait for my confirmation before formal hand-back  ← progress + request-finish + finish (finish needs a user-level credential)
> Can't finish this node — give it back to the cloud, keep the chain (needs your confirmation) ← takeover_abort
```

### Capability map after install (`intro`)

Every successful `install` ends with a **capability map**: 5 groups of what the agent can do for you, each with one copy-paste example question. If no credential is found yet, the same block starts with a 3-step API Key guide (where to generate it, the `grape_` prefix, where to put it), so the first tool call does not die with 401.

```bash
npx -y @grape-dev/grape-kit intro     # reprint the capability map at any time
```

`intro` and the install-end output share one constant, so the two cannot drift. It takes no `--target` — the map is host-independent and only local credential state is read; use the per-host sections above for host-specific commands.

### Help & documentation (`help` / `--help`)

`npx -y @grape-dev/grape-kit help` prints the usage lines plus the supported `--target` list, and always ends with a `Documentation:` line pointing at the repository home page (`https://gitcode.com/grape-dev/grape-kit`), so the project entry is one line below the command you just typed.

`--help` / `-h` print the same text, including after a subcommand (`doctor --help`, `uninstall --help`). They are help queries and never execute anything — before #63 `doctor --help` fell through to a full self-check instead of showing help. The usage body is unchanged apart from the appended line; `test/doctor-docs-line.test.mjs` locks both the last line and the exact line order.

## Version history

Full release notes: [CHANGELOG.md](CHANGELOG.md) — 34 条发布记录（含 0.0.0-stage 占位包、0.5.5-rc next 通道候选版、0.6.0 stable 转正版、0.6.1-next.0 next 通道候选版、0.6.1-next.1 next 通道候选版与 0.6.1-next.2 next 通道候选版）

| Version | Date | Highlights |
|---|---|---|
| 0.6.1-next.2 | 2026-12-31 | npm next channel candidate (published with `--tag next`, latest stays 0.6.0 — `npm i -g @grape-dev/grape-kit` does not land on this version by default): payload of the merged dev changes — #103 Grape chat tool set (6 tools, 59 → 65), #104 default base URL unified to `https://www.grapedev.cn/` with single-source normalization, #105 token display fixed `*******` with recursive redaction, #106 `GRAPE_AUTH_FILE` plain-text/JSON dual form + CLI fallback injection, #107 explicit truncation notices with full-text/full-event outputs instead of silent cuts (plus #101 client contract alignment merged in dev); no API/tool/schema break |
| 0.6.1-next.1 | 2026-12-28 | npm next channel candidate (published with `--tag next`, latest stays 0.6.0 — `npm i -g @grape-dev/grape-kit` does not land on this version by default): adds user-voice capture `grape_voice_capture` (tools 58 → 59: preview-first, explicit `repo_key`, local redaction, `confirm=true` required before `POST /api/feedback`, no conversation transcript upload) and retires `kit.voice.submit` telemetry / `/api/track/voice`; keeps the 0.6.1-next.0 `grape_list_runtime_credentials` table rendering fix; no API/tool/schema break for existing tools |
| 0.6.1-next.0 | 2026-12-25 | npm next channel candidate (published with `--tag next`, latest stays 0.6.0 — `npm i -g @grape-dev/grape-kit` does not land on this version by default): fixes `grape_list_runtime_credentials` non-empty table rendering (#96) — `mdTable` columns were passed as a string array so headers/cells rendered blank; now uses `{h,v}` value functions to render the 6 columns (id / name / scope / owner / status / repo_keys) with real values, plus non-empty regression R18b; no API / tool / schema change |
| 0.6.0 | 2026-12-25 | npm stable release (latest): promotes the 0.5.5-rc next candidate (#85 client telemetry) plus the dev payload (#78/#80/#82/#83/#84) into latest, and fixes the telemetry blind spots (#94): track token now falls back to the file-channel `grape_` key with the same source and priority as the API client (`GRAPE_API_TOKEN_ONCE` > `GRAPE_API_TOKEN` > `GRAPE_AUTH_FILE` / `~/.grape/config.json`, UTF-8 BOM tolerated; only `grape_` accepted; 401/403 self-disable and no retry/cache/backfill unchanged; credentials stay in memory, never written to disk); `kit.voice.submit` gains an emission API (`complaint`/`wish`/`error_report` + boolean `ok`, never the voice body; no client voice submission entry yet, API-only placeholder, no fake collection endpoint); installer / uninstaller / `doctor` commands do NOT emit telemetry in this release (placeholder note; doctor stays zero-network); bilingual README telemetry disclosure updated per D2=a cost sentence + D8=a switch family + D9=b repo envelope disclosure. No API/tool/schema break, no new runtime dependencies |
| 0.5.5-rc | 2026-12-22 | npm next channel candidate (rc, published with `--tag next`, latest stays 0.5.4 — the test-first path is the user's call; `npm i -g @grape-dev/grape-kit` does not land on this version by default): client telemetry implementation (#85) — a fully silent `src/telemetry.mjs` module wrapped as a single choke point at the `CallTool` handler in `src/server.mjs`, collecting `kit.tool.invoke` (tool name / duration / outcome / channel / error-class buckets), process-level idempotent `kit.session.start`, `kit.tool.burst` folding (>50/min), throttled `sys.heartbeat`, and catalog-only `kit.voice.submit`; `repo_ref` event-level envelope with an `owner/repo` shape whitelist. Three guardrails: pre-enqueue sanitization (22 key + 10 value-form blacklists, nested object/array keys dropped, >20 props rejected, >128 truncation, >2KB events rejected); fail-silent (transmission failures drop the batch into `dropped` with no retry, 401/403 self-disables the process, no token = no reporting and no caching, SIGTERM/SIGINT 3s bounded flush); environment switches (`GRAPE_TELEMETRY=0` veto family + aliases, `CI` truthy). Identity: random UUID `installId` (`~/.grape/track-install-id`, deletable to reset, no machine fingerprint) + per-process `session_id`. Transport `POST {base}/api/track/collect` (`grape_` key only, batches ≤50, 5s timeout). Nine test groups, a four-step local smoke with zero real network, and bilingual README disclosure sections (D2/D9 originals, reset instructions, switch list, TTY-not-applicable note). No new runtime dependencies. Promotion to 0.6.0 stable goes to the user after E2E install verification (real host calls a tool → track table rows → dashboard cells) passes |
| 0.5.4 | 2026-12-21 | npm stable release (latest): 52 dev commits published directly to stable (no next-channel candidate first). Version number 0.5.4 (patch) is the user's explicit call — assessment recommended 0.6.0 for the 3 behavior changes, user chose patch; version and behavior changes coexist by that ruling. Payload: 3 security hardening fixes — knowledge-entry body injection guard `sanitizeInline`/`renderRemoteText` (#71), takeover prompt fencing `fenceRemote` (#70), fail-closed on git-tracked credential paths (#67); plus doctor CHANGELOG version-section check (#61), help-footer documentation link (#63), `grape_takeover_abort` decision gate (#68), ESLint correctness gate (#72). **Behavior changes to note**: review tools normalize 405→403 as `E_REVIEW_CHANNEL` (#54); writes to git-tracked credential paths now fail closed (#67); `<subcommand> --help` is treated as a help query and never executes (#63). No API/tool/schema-level break. 0.5.3 stays in history |
| 0.5.3 | 2026-12-09 | npm stable release (latest): promotes the 0.5.3-next.2 dev payload into latest — WorkBuddy takeover artifact materialization (#53), per-endpoint credential routing (#53), four GET-only PR/QA tools (tools 50→54, #53), remote-skill CLI channel and confirm-done evidence (#57), POSIX `GIT_ASKPASS` executable bit 0700 (#31). 0.5.2 stays in history |
| 0.5.3-next.1 | 2026-12-02 | npm next channel candidate (published with `--tag next`, latest stays 0.5.2): doctor contract-connectivity display fix (#52) — `connectivityCheck()` now returns values aligned with the three-state prefix contract in `printChecks()`: 2xx → `ok（contract <code>）` rendered `[ok]`, unreachable / timeout / no output → `note（网络不可达/超时，非凭据结论；请确认服务端已启动且地址可达）` rendered `[--]`, other status codes unchanged still `[!!]` (a real contract-endpoint fault needing repair); the three-state decision stays in `printChecks()` only. No extra network request, zero-network behavior without `--probe` unchanged, no API / MCP contract change |
| 0.5.3-next.0 | 2026-12-02 | npm next channel candidate (published with `--tag next`, latest stays 0.5.2): `review.decide` contract alignment (#50, server 2.3.1a1) — `grape_review_pass` / `grape_review_reject` now call `/api/issues/{issue_id}/review-pass` / `/review-reject` (internal `issue_id` resolved from `GET /api/issues/{owner}/{repo}/{number}`, same resolver as `confirm-done`, so the default `per_page=20` list page can no longer produce a false 404), request bodies aligned to `_ReviewPassBody` (`target` / `evidence` / `pr_number`) and `_ReviewRejectBody` (`target` / `reason`), legacy `comment` kept as an `evidence` / `reason` alias, receipts render real `changed` / `status` / `reason`; client capability handshake declares `review.decide=true`. doctor `--probe` credential probe (#46) — probes `GET /api/auth/me` with the token `resolveCredentials()` actually resolves, turning "doctor all green but calls 401" into an explicit FAIL: 200 → `[ok]` (username + credential tier), 401 → `[!!]` with `hintFor(401)` recovery guidance and tier tag, network/timeout and 5xx → `[--]` note, no request without a token, zero network without `--probe`, token never printed |
| 0.5.2-next.0 | 2026-11-26 | npm next channel candidate (published with `--tag next`, latest stays 0.5.1): local-takeover workspace override (#37) — `grape_takeover_start` gains an optional `workspace` arg, resolution priority `args.workspace` > `bundle.workspace.cwd_hint` > `process.cwd()` (`resolveLocalWorkspace`), skill materialization / takeover script `{{CWD}}` / `GRAPE_AUTH_FILE` all follow the resolved local path, response carries `workspace_effective`, cloud-vs-local mismatch is disclosed instead of silently substituted; `GRAPE_AUTH_FILE` localization (#37) — `{{CWD}}` filled with the local workspace, cloud paths under the `cwd_hint` root prefix-rewritten to the local workspace, custom absolute and relative paths untouched (absolute paths get a readability warning); `grape_git_credential` session root unified into a single resolver `resolveCredentialSessionRoot` (#37) — a locally present `cwd_hint` acts as the trusted escape boundary (workspaces outside it stay rejected, nothing written), local takeover takes the explicit workspace as session root with explicit degradation disclosure, response gains `session_root` / `session_boundary` / `session_root_note`; promotion to 0.5.2 stable awaits live `@next` regression + B1/B2/D real-machine backfill |
| 0.5.1 | 2026-11-25 | 0.5.1-next.0 promoted to stable: `mcpName` ownership field added for Official MCP Registry verification (no functional change); all next-channel payload (#28 / #30 / #31 / #32) promoted into latest |
| 0.5.1-next.0 | 2026-11-25 | npm next channel candidate (published with `--tag next`, latest stays 0.5.0): git write-back pair (#31, tools 48→50) — `grape_git_credential` (tko_ → one-shot repo credential + GIT_ASKPASS 0600, expiry self-check) and `grape_create_pull` (create PR only); takeover skill materialization (#28): `bundle.assets.skill` written to `<cwd>/.grape-takeover-skills/<skill>/` (inline files / zip_url, symlink & escape guards, 64MB inflate cap + CRC-32); client capabilities handshake (#32): `GET /api/health` before takeover, multi-required-skill nodes fail closed with `E_CAP_UNSUPPORTED_MULTI_SKILL` on servers without `skills.multi`; dispatch criteria realigned (#30): dispatched = `handoff.seq>0` / `handoff.reason=already_dispatched`, fallback re-dispatch follows the scene chain `next`; `grape_get_skill_detail` outputs SKILL.md in full up to 64KB (old 3000-char truncation removed, oversized bodies spill to a temp file with preview); promotion to 0.5.1 stable awaits live `@next` regression + #23 Windows 11 backfill |
| 0.5.0 | 2026-11-25 | Scene market-copy channel + skill upload batch (#20): `grape_apply_scene` creates a per-repo scene copy via the market apply endpoint (unmatched id/name rejected locally instead of silent `default` fallback, read-back verify, `set_default` as a second call); new `grape_set_repo_scene` (writes `managed_repos.dev_scene`, read-back verified, `clear=true`), `grape_list_scenes` repo view for `custom-` copies, `grape_upload_skill` / `grape_update_skill` / `grape_convert_skill` (server-parity local preflight + in-tree ZIP); `grape_create_issue` marks `description` required. Five new install targets (#26, `--target` 5→10): `codex` (TOML managed block, comments preserved), `openclaw` (JSON, legacy `mcpServers` compat), `hermes` (YAML comment-preserving + `grape-remote` skill copy), `atomcode` (`ATOMCODE_HOME`), `trae` (project-level only, `$HOME` guard, no user-level fallback) — each with install / uninstall (`--dry-run`) / doctor (`--probe`) / detect, wired into auto-detection and `--target all`; bare doctor covers all 10 hosts. Self-management five tools (#27, tools 39→48): `grape_kit_version` version panorama (local kit / npm latest / CLI fallback / server contract / credential tier, best-effort per channel), `grape_kit_check_update` with 3-day dismiss cooldown (decoupled from the 24h startup cache), `grape_kit_upgrade` / `grape_kit_install` / `grape_kit_uninstall` generate copy-paste commands only — never execute; install form auto-detected (global npm / npx cache / ClawHub / local dependency / unknown), `damaged` hosts listed as blocked with the parse error; `takeover_finish` re-dispatches only when the platform actually missed the node; unit tests 270→395 |
| 0.4.0 | 2026-11-23 | DeepSeek Harness (dsh) support (#21): `install --target dsh` wires grape-kit into the dsh web profile via an **MCP stdio managed patch** — a marker-delimited `insert` block in `$DSH_HOME/profiles/web/cordis.patch.yml` (`id: grape-kit` / `name: '@deepseek-ai/dsh-mcp-client'` / local script first, `npx` fallback), `grape-remote` skill copied to `$DSH_HOME/skills/`, all 39 tools reused unchanged; `uninstall --target dsh` removes only the managed block + skill copy, `doctor --target dsh` checks block / skill copy / `dsh-mcp-client`, `detect` picks up `~/.dsh`; best-effort dependency install (failure prints manual guidance, exit 0). QA hardening (PR #12): refuse to write on incomplete managed blocks or map-shaped patches (no silent deletion of user lines, no invalid YAML), byte-exact install→uninstall round-trip, empty-patch/backup cleanup; unit tests 257→270 |
| 0.3.10 | 2026-11-23 | Takeover hand-back dispatch closed (#19): the dispatch pointer is `next_seq` only (`handoff_seq` is the hand-back event seq, never evidence of dispatch); when the platform misses the dispatch the client falls back to re-dispatching coding→qa over the same A2A channel as trigger and backfills `next_seq`; blocked (`remote_may_still_run` / missing repo or issue / failed fallback) yields an explicit `pending_dispatch` marker plus readable warnings instead of silent grace. Three "unproven read as success" paths closed: a hand-back that did not succeed (`ok=false` / `changed=false`) never dispatches the next node, a node name outside the whitelist (e.g. `reviewer`) is reported as unknown instead of being silently rewritten to qa, and a fallback response without an event `seq` counts as unproven. #20 credential/uninstall batch: `auth init` as the single credential write entry, `uninstall --clean-global` (with `--dry-run`, rc backups keeping no credential lines, `_npx` narrowed to grape-kit), doctor's full credential-precedence view; unit tests 156→257 |
| 0.3.9 | 2026-11-23 | Takeover full-chain hardening (#12): takeover_start branch/MR preflight checks + warnings fully surfaced, cross-platform Node takeover scripts (report / request-finish / finish), 409 agent_mismatch hints, bundle {{CWD}} rendering, doctor credential-source line; #17 fix batch: `intro` subcommand + post-install capability map (3-step API Key guide when no credentials), trigger_pipeline `agent` param (resume from a given node), doctor base_url dual-channel with source annotated, review tools native-channel crash fixed; unit tests 136→156 |
| 0.3.8 | 2026-11-20 | Three review tools (grape_review_pass / grape_review_reject / grape_confirm_done — tools 36→39); issues table gains a "Repository" column; doctor recognizes ~/.grape/config.json file-channel credentials (no more false FAIL) |
| 0.3.7 | 2026-11-20 | Graphical rendering for trigger/task_status (node-chain diagram on trigger; status card + progress bar + next-step hints); README Quick Start rebuilt in devkit style (per-agent sections, Capabilities overview, lifecycle command group); uninstall receipt cleanup; Codex/hermes removed from surfaced targets |
| 0.3.6 | 2026-11-19 | Pipeline rendering supports the segments event-stream shape (real API payloads; no more raw-JSON fallback); stall status surfaced in the verdict line ("⚠️ suspected stall for N minutes"); segments-shape regression case added (unit tests 114→115) |
| 0.3.5 | 2026-11-19 | Agent auto-detection from local traces (workbuddy/codearts/officeace); interactive agent picker when none detected (no silent opencode fallback); clean-env auto-config + three-step onboarding output; agent matrix docs (CodeArts section, openclaw/ClawHub channel) |
| 0.3.4 | 2026-11-19 | codearts + officeace install targets (supported agents 2→4); doctor version-update line (24h dedupe, five states); installer entry-engine structural scan hardening |
| 0.3.3 | 2026-11-18 | check_update startup reminder + CHANGELOG generator; 401 fallback hardened |
| 0.3.2 | 2026-11-17 | Takeover session five tools (start/status/progress/finish/abort); #2517 client-side adaptation (abort redispatch failure alert + race warning rendering); SKILL.md dual-path semantics |
| 0.3.1 | 2026-11-11 | cancel three-choice decision gate · resume fact re-verification · search contract convergence · structured hand-back template |
| 0.3.0 | 2026-11-10 | Native HTTP transport; grape CLI/Python becomes optional (401 fallback channel) |
| 0.2.x | pre 2026-11-09 | 13→31 tools · worker_onboard · B1 takeover loop |

## Design principles

- **Trigger, observe, advance, take over — nothing more**: A2A orchestration is server-driven by default; the one client-side fallback is takeover_finish re-dispatching the scene chain's next node (e.g. coding→qa) when the platform's hand-back response carries no dispatch evidence (`handoff.seq>0` / `handoff.reason=already_dispatched`) and an event read-back confirms the next node has no `a2a_event` — and only after the hand-back itself succeeded, so a failed hand-back never pushes the next node into an un-handed-back task; `next_seq` is never treated as the dispatch pointer; a node name outside the scene chain is reported as unknown rather than rewritten; beyond that scope the platform's original hand-off behavior stands; takeovers use session primitives for atomic hand-over and hand-back
- **Scope is the first gate**: of the 219 contract commands, the 28 session-only ones (git-repo etc.) always 403 for external user-level tokens and are excluded by default; **the exception is read-only GET** — `pulls` list/detail/files are exposed with session-scoped `tk_`/`tko_` (`grape_list_pulls` / `grape_get_pull` / `grape_get_pull_files`) **only inside the takeover window**, while write/review/merge endpoints stay excluded; `tko_` takeover credentials are repo_session-only and revoked on completion, so after hand-back use `grape git-repo pulls` or the WebUI to check PRs
- **Agent-native output**: tool responses are Markdown tables / node chains / event timelines; `wait_task` polls with stage summaries and timeout hints

## Usage statistics (telemetry)

grape-kit sends a small, opt-out client telemetry stream so maintainers can see which tools, versions and host types are used. Telemetry is fail-silent: any telemetry error never affects tool calls, exit codes or stdio.

- **Collected**: tool name, duration, outcome (`ok`/`failed`/`timeout`), execution channel (`native`/`cli`/`run`), error bucket enum, and `kit.tool.invoke` semantic fields `category` (pipeline/issue/event/scene/repo/skill/knowledge/dashboard/project/voice/other), `write` and `handoff` (booleans derived from an explicit 67-tool table — never args, bodies or raw repo/issue text); process-level `kit.session.start`, burst folding `kit.tool.burst`, throttled `sys.heartbeat`, and `kit.voice.capture` (emitted only after `grape_voice_capture` `confirm=true` submission returns: `kind`/`outcome` submitted|failed|unverified, `ok`, optional `redacted` and `err_class`, super props `harness`/`app_version` — enum/boolean/short values only); host type (nine hosts + `unknown`); kit version; OS enum; repository `owner/name` reference (`repo_ref`, event-level field); anonymous per-install UUID. Voice content is not collected by telemetry: `grape_voice_capture` submits only after user confirmation to `/api/feedback`; its preview/invalid paths do not call `/api/feedback` and never emit `kit.voice.capture`, and neither path goes through `/api/track/voice`. `kit.tool.invoke` is still sampled for `grape_voice_capture` calls. Feedback payloads (`POST /api/feedback`) also carry `client_channel` (real detected host/agent name), `plugin_version` (≤16 chars) and `client_os` (darwin→macos, win32→windows). Installer / uninstaller / `doctor` commands do NOT emit telemetry in 0.6.0 (installer events are a placeholder for a later batch; doctor stays zero-network).
- **Not collected**: prompts, message/issue/PR/voice bodies, file paths, URLs, credentials/tokens, device name, username, repository contents.
- **Identity**: `installId` is a random UUID stored at `~/.grape/track-install-id` (or `$GRAPE_HOME/track-install-id`). Delete that file to reset the identity; it is not derived from hostname/MAC (no machine fingerprint). `session_id` is a random UUID per MCP server process.
- **Transport**: `POST {base}/api/track/collect`, using the user-level `grape_` key resolved with the same source and priority as the API client: `GRAPE_API_TOKEN_ONCE` > `GRAPE_API_TOKEN` > file channel (`GRAPE_AUTH_FILE` or `~/.grape/config.json`, UTF-8 BOM tolerated); only `grape_` keys are accepted (`tk_`/`tko_` rejected, 403 on the server). Headers `Authorization: Bearer …`, `x-grape-app: grape-kit`, `x-grape-app-version` (kit version, trimmed and capped at 16 chars), and conditional `X-Grape-Contract-Version` (sent only when a contract version is available: explicit injection/`GRAPE_CONTRACT_VERSION` > `probeServer` result > shared `~/.grape/openapi-*.json` cache; value trimmed and capped at 64 chars, invalid or missing values omit the header without blocking requests; `opts.headers` can override default headers). The request envelope carries `app.id='grape-kit'`, `app.version`, and `app.channel='mcp'`. Credentials are read in memory only and never written to disk. Transport failures drop the batch (no retry/cache/backfill); 401/403 self-disables telemetry for the process; no `grape_` key means no upload and no buffering.
- **Disclosure (D2=a, cost sentence, original wording)**: 「使用统计经您的 API 令牌上传，服务端可将遥测与您的账号关联；未配置令牌的环境不上报（统计样本不含此类环境）。」 (“Usage statistics are uploaded with your API token, so the server can associate telemetry with your account; environments without a configured token do not report (the sample excludes them).”)
- **Disclosure (D9=b, repo envelope, original wording)**: 「遥测包含您所操作仓库的 owner/name 引用（经服务端换码存储，不存原始内容），用于统计工具的仓库业务分布；可通过 GRAPE_TELEMETRY=0 关闭。」 (“Telemetry includes an owner/name reference for repositories you operate on (the server re-codes it for storage and keeps no raw content) to measure per-repository tool usage; disable it with GRAPE_TELEMETRY=0.”). `repo_ref` is an event-level envelope field restricted to the `owner/repo` shape whitelist (raw repository contents, URLs and paths are never sent); the server re-codes it for storage.
- **Disclosure (D8=a, switch family)**: `GRAPE_TELEMETRY=0` turns off all telemetry; `GRAPE_KIT_SKIP_TELEMETRY=1` and `GRAPE_KIT_NO_TELEMETRY=1` are equivalent aliases; any truthy `CI` (`1`/`true`/`yes`/`on`) turns telemetry off. No TTY detection is used — MCP stdio is always a host pipe, so TTY checks would falsely disable real hosts; CI truthiness covers non-interactive environments instead.

## Windows notes

1. **Encoding**: grape CLI / MCP output is UTF-8; PowerShell decodes it as GBK by default and shows mojibake — run `chcp 65001` first, or set `$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new()`.
2. **BOM**: a UTF-8 BOM in `~/.grape/config.json` makes `JSON.parse` fail — save without BOM (VS Code "Save with Encoding → UTF-8"; PowerShell `Set-Content -Encoding utf8NoBOM`).
3. **setx does not propagate**: `setx GRAPE_API_TOKEN ...` only affects **new** processes; the current agent session will not see it — restart the host (opencode / CodeArts / WorkBuddy) or re-login the terminal after setting it.

## Development & testing

```bash
npm install

npm run lint    # static correctness gate (ESLint: undefined symbols, unused vars, dead expressions)

npm test        # unit tests (fake-grape stub, no live server; count printed by the run)

npm run smoke   # real stdio JSON-RPC round-trip: initialize → tools/list → tools/call
```

Read-only smoke against a real server:

```bash
export GRAPE_BASE_URL=https://www.grapedev.cn/ GRAPE_API_TOKEN=grape_xxx
node scripts/live-smoke.mjs
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution flow, [AGENTS.md](AGENTS.md) if you are an AI coding agent working on this repo.

## Roadmap

- [x] Org repo home (grape-dev/grape-kit)
- [ ] Full CI gating (GitHub Actions-compatible workflow provided today; enable GitCode GoCI once generally available)
- [x] More install targets: codearts / officeace (three integration types)
- [x] dsh install target (MCP stdio managed patch); the full native Cordis plugin stays in [grape-dsh](https://gitcode.com/grape-dev/grape-dsh) — the two coexist

## Links

- [Grape platform](https://www.grapedev.cn/) · [grape main repo](https://gitcode.com/grape-dev/grape) · [grape-cli](https://gitcode.com/grape-dev/grape-cli) · [grape-dsh (DSH adapter)](https://gitcode.com/grape-dev/grape-dsh)
- Takeover architecture & verification report: [docs/20261114-takeover-architecture.md](docs/20261114-takeover-architecture.md)
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md) · Security: [SECURITY.md](SECURITY.md) · Code of conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) · Support: [SUPPORT.md](SUPPORT.md) · Agent guide: [AGENTS.md](AGENTS.md)

## License

[MIT](LICENSE)
