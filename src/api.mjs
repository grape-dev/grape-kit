/**
 * grape API 原生客户端 —— v0.3.0 传输层原生化。
 *
 * 对齐 grape-cli 的认证/错误语义（src/client.py），但纯 Node fetch 实现：
 * - token 优先级：一次性 env > GRAPE_API_TOKEN / GRAPE_AUTH_FILE > ~/.grape/config.json
 * - 错误分类对齐 CLI 的 hint（401/403/超时/网络不可达），MCP 侧可给行动指引
 * - 契约快照内置包内（安装后零网络即可解析端点），运行时按需拉新
 *
 * 与 spawn CLI 通道的关系：tools.mjs 每个工具声明通道（native | cli），
 * native 走本模块直连；cli 仅保留给 grape git 等凭据注入场景。
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { redactSecrets } from './render.mjs'

const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

export const GRAPE_APP_ID = 'grape-kit'
export const APP_VERSION_MAX_LEN = 16
export const GRAPE_APP_VERSION = normalizeAppVersion(PKG.version)
export const CONTRACT_VERSION_MAX_LEN = 64
export const CONTRACT_VERSION_HEADER = 'X-Grape-Contract-Version'
export const FEEDBACK_MINE_DEFAULT_PAGE_SIZE = 10
export const FEEDBACK_MINE_MAX_PAGE_SIZE = 50
export const DEFAULT_BASE_URL = 'https://www.grapedev.cn/'

/**
 * 平台地址归一化单源：trim、去多余尾斜杠、去结尾 /app；返回可直接拼接 /api 路径的形式。
 * 默认值 DEFAULT_BASE_URL 保留尾斜杠（配置落盘/展示口径），拼接请求前统一经本函数去尾。
 */
export function normalizeBaseUrl(url) {
  let s = String(url ?? '').trim()
  if (!s) return ''
  const m = /^([a-z][a-z0-9+.-]*:\/\/)(.*)$/i.exec(s)
  if (m) {
    let rest = m[2].replace(/\/+$/g, '')
    rest = rest.replace(/\/app$/i, '').replace(/\/+$/g, '')
    return m[1] + rest
  }
  s = s.replace(/\/+$/g, '')
  s = s.replace(/\/app$/i, '')
  return s.replace(/\/+$/g, '')
}

/** 版本归一：trim、≤APP_VERSION_MAX_LEN 截断（API 与遥测同口径单源） */
export function normalizeAppVersion(value) {
  return String(value ?? '').trim().slice(0, APP_VERSION_MAX_LEN)
}

/** 契约版本归一：trim、≤64 截断；空/非字符串/含控制字符视为无效并返回空串 */
export function normalizeContractVersion(value) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  const trimmed = String(value).trim()
  if (!trimmed) return ''
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return ''
  return trimmed.slice(0, CONTRACT_VERSION_MAX_LEN)
}

let lastProbedContractVersion = ''

/** 记录 lifecycle probeServer 实测到的契约版本，供 API/遥测共用（空值清空） */
export function rememberContractVersion(value) {
  lastProbedContractVersion = normalizeContractVersion(value)
  return lastProbedContractVersion
}

const openapiVersionCache = new Map()

/** 从共享 ~/.grape/openapi-*.json 缓存读取最新可用契约版本（失败返回空串，不阻塞） */
export function readCachedContractVersion(env = process.env) {
  try {
    const dir = grapeHome(env)
    if (!existsSync(dir)) return ''
    const candidates = []
    for (const name of readdirSync(dir)) {
      if (!/^openapi(?:-.+)?\.json$/.test(name)) continue
      const file = join(dir, name)
      try {
        const st = statSync(file)
        if (!st.isFile() || st.size <= 0 || st.size > 4 * 1024 * 1024) continue
        candidates.push({ file, mtimeMs: st.mtimeMs, size: st.size, name })
      } catch { /* skip unreadable entry */ }
    }
    candidates.sort((a, b) => (b.mtimeMs - a.mtimeMs) || b.name.localeCompare(a.name))
    for (const c of candidates) {
      const cached = openapiVersionCache.get(c.file)
      if (cached && cached.mtimeMs === c.mtimeMs && cached.size === c.size) {
        if (cached.version) return cached.version
        continue
      }
      try {
        const data = JSON.parse(readFileSync(c.file, 'utf8').replace(/^\uFEFF/, ''))
        const version = normalizeContractVersion(data?.info?.version)
        openapiVersionCache.set(c.file, { mtimeMs: c.mtimeMs, size: c.size, version })
        if (version) return version
      } catch {
        openapiVersionCache.set(c.file, { mtimeMs: c.mtimeMs, size: c.size, version: '' })
      }
    }
  } catch { /* 契约版本是加分项：无缓存/不可读时省略 */ }
  return ''
}

/**
 * 解析客户端面向平台的契约版本：显式注入/env 覆盖 > 最近 probe 结果 > ~/.grape OpenAPI 缓存。
 * 任何失败返回空串，调用方据此省略头，绝不阻塞请求。
 */
export function resolveContractVersion({ env = process.env, contractVersion } = {}) {
  if (contractVersion !== undefined) return normalizeContractVersion(contractVersion)
  if (env && env.GRAPE_CONTRACT_VERSION !== undefined) {
    return normalizeContractVersion(env.GRAPE_CONTRACT_VERSION)
  }
  if (lastProbedContractVersion) return lastProbedContractVersion
  return readCachedContractVersion(env)
}

/** 统一 app/版本/契约请求头（有契约版本才带契约头） */
export function appRequestHeaders({ env = process.env, contractVersion, appVersion = GRAPE_APP_VERSION } = {}) {
  const headers = {
    'x-grape-app': GRAPE_APP_ID,
    'x-grape-app-version': appVersion,
  }
  const cv = resolveContractVersion({ env, contractVersion })
  if (cv) headers[CONTRACT_VERSION_HEADER] = cv
  return headers
}

/** 按 opts.headers 大小写不敏感剔除被覆盖的默认头，返回同一 headers 对象 */
export function stripOverriddenHeaders(headers, overrides) {
  if (!overrides) return headers
  const overridden = new Set(Object.keys(overrides).map((k) => k.toLowerCase()))
  for (const k of Object.keys(headers)) {
    if (overridden.has(k.toLowerCase())) delete headers[k]
  }
  return headers
}

export class GrapeApiError extends Error {
  constructor(message, { status = 0, hint = '', code = '', details = {} } = {}) {
    super(message)
    this.name = 'GrapeApiError'
    this.status = status
    this.hint = hint
    this.code = code
    this.details = details
  }
}

/**
 * 宿主平台信息：让服务端按 host_os 渲染接管脚本资产。
 * 平台 StartBody 已接 host_os/host_arch/host_shell（缺省 linux），不上报就永远拿 posix 脚本。
 */
export function hostInfo() {
  const host_os = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'darwin' : 'linux'
  const host_shell = host_os === 'windows'
    ? String(process.env.ComSpec || 'powershell').split('\\').pop()
    : String(process.env.SHELL || '').split('/').pop() || 'sh'
  return { host_os, host_arch: process.arch, host_shell }
}

/**
 * 凭据/缓存根目录单源实现（默认 ~/.grape）：grape-kit.mjs、update-check 缓存路径与本模块
 * 的文件通道共用同一表达式（QA P2：此前三处各写一份已现漂移风险；takeover _lib.mjs 为无依赖
 * skill 副本，保留逐字一致的本地表达式并注释同源）。
 * GRAPE_HOME 覆盖点既是测试隔离前提，也是自部署容器的共用配置入口。
 */
export function grapeHome(env = process.env) {
  return String(env.GRAPE_HOME || '').trim() || join(homedir(), '.grape')
}

/**
 * npm _npx 缓存根目录（按平台分流）：Windows 的 npm 缓存在 %LocalAppData%\npm-cache\_npx
 * （QA 复审：实现只扫 ~/.npm/_npx 在 Windows 是残留盲区）；POSIX/macOS 保持 ~/.npm/_npx。
 * 供 grape-kit.mjs 的残留扫描与清理共用（单源，防扫描/清理各写一份后漂移）。
 */
export function npxCacheRoot(env = process.env, platform = process.platform) {
  if (platform === 'win32') {
    const base = String(env.LOCALAPPDATA || '').trim() || join(homedir(), 'AppData', 'Local')
    return join(base, 'npm-cache', '_npx')
  }
  return join(homedir(), '.npm', '_npx')
}

/**
 * 文件通道单源解析（Issue #106 双形态）：返回 { authFile, exists, parseError, cfg }，
 * doctor 优先级视图与 auth init 共用。
 * 文件内容去 BOM、trim 后：
 *   - 以 `{` 开头 → 按 JSON 解析 {token, base_url}（kit / auth init 形态）；
 *   - 否则要求单行（dsh / grape-cli 写入的纯 token 文本形态），整行即 token（{ token }）；
 *   - 空文件 / 多行非 JSON / JSON 解析失败 → parseError:true, cfg:null（fail-closed，错误对象
 *     不携带 e.message 或文件原文——JSON.parse 的报错消息会带出 token 片段）。
 */
export function readAuthChannel(env = process.env) {
  const authFile = env.GRAPE_AUTH_FILE || join(grapeHome(env), 'config.json')
  if (!existsSync(authFile)) return { authFile, exists: false, parseError: false, cfg: null }
  try {
    // 剥 BOM：Windows 记事本保存会带 UTF-8 BOM，JSON.parse 直接抛错（P2 实修，不只写文档）
    const raw = readFileSync(authFile, 'utf-8').replace(/^\uFEFF/, '').trim()
    if (!raw) return { authFile, exists: true, parseError: true, cfg: null }
    if (raw.startsWith('{')) {
      return { authFile, exists: true, parseError: false, cfg: JSON.parse(raw) }
    }
    // 单行纯 token（dsh / grape-cli）：多行非 JSON 判坏文件，不把整段文本当 token
    if (/[\r\n]/.test(raw)) return { authFile, exists: true, parseError: true, cfg: null }
    return { authFile, exists: true, parseError: false, cfg: { token: raw } }
  } catch {
    return { authFile, exists: true, parseError: true, cfg: null }
  }
}

/** 文件通道配置（剥 BOM；损坏文件按未配置处理），readAuthChannel 的薄封装。 */
function readFileConfig(env = process.env) {
  const { authFile, cfg } = readAuthChannel(env)
  return { authFile, cfg }
}

/**
 * 平台地址单一事实源：env > ~/.grape/config.json（base_url/baseUrl）> 默认生产实例。
 * env/文件值经 normalizeBaseUrl 归一化；无 env/文件时返回精确 DEFAULT_BASE_URL（带尾斜杠）。
 * 运行时 API、doctor 显示层、worker_onboard、takeover 脚本必须同源，否则「显示层裁掉文件
 * 通道」会把已可用实例误报成 FAIL（Issue #17 假阳性根因）。
 */
export function getBaseUrl(env = process.env) {
  const envBase = normalizeBaseUrl(env.GRAPE_BASE_URL)
  if (envBase) return envBase
  const { cfg } = readFileConfig(env)
  const fileBase = normalizeBaseUrl(cfg && (cfg.base_url || cfg.baseUrl))
  if (fileBase) return fileBase
  return DEFAULT_BASE_URL
}

export function resolveCredentials(env = process.env) {
  const baseUrl = getBaseUrl(env)
  // ① 一次性参数（进程内）
  if (env.GRAPE_API_TOKEN_ONCE) {
    return { token: env.GRAPE_API_TOKEN_ONCE, baseUrl, source: 'env:GRAPE_API_TOKEN_ONCE', sourceKind: 'runtime' }
  }
  // ② env（标准路径）
  if (env.GRAPE_API_TOKEN) {
    return { token: env.GRAPE_API_TOKEN, baseUrl, source: 'env:GRAPE_API_TOKEN', sourceKind: 'env' }
  }
  // ③ 文件通道（hermes 等 env 清洗场景 + GRAPE_AUTH_FILE 显式指向）
  const { authFile, cfg } = readFileConfig(env)
  if (cfg && cfg.token) {
    // sourceKind 结构化标注命中档：doctor 优先级视图据此渲染，不做 source 字符串反推（QA 判断项）
    return { token: cfg.token, baseUrl, source: `file:${authFile}`, sourceKind: 'file' }
  }
  return { token: '', baseUrl, source: '', sourceKind: '' }
}

/* ── Issue #53：显式凭据选择（按端点分流会话级 tko_ / 用户级 grape_） ──
 *
 * 三层鉴权（docs/20261114-takeover-architecture.md §鉴权）：`tko_` 仅 repo_session
 * （progress / request-finish），`grape_` 是全工具面的用户级凭据（status / abort / finish）。
 * 端点身份错配在服务端必 403；客户端必须**显式**选择身份并按 required_auth 报错，
 * 不得静默改用另一身份（否则 finish 会以 tko_ 反复 403，用户误以为权限缺失）。
 */
export const AUTH_USER = 'user'
export const AUTH_SESSION = 'session'
/** 只读工具专用：用户级优先、缺失时退到会话级（两者都是只读，跨身份无写副作用） */
export const AUTH_ANY = 'any'

const SESSION_TOKEN_PREFIXES = ['tko_', 'tk_']

/** token 身份分类：tko_/tk_ = 会话级；其余（grape_ / JWT）= 用户级；空 = none */
export function credentialClass(token) {
  const t = String(token ?? '').trim()
  if (!t) return 'none'
  return SESSION_TOKEN_PREFIXES.some((p) => t.startsWith(p)) ? 'session' : 'user'
}

/**
 * 会话级凭据：`GRAPE_SESSION_TOKEN`（接管签发的 tko_ / worker 的 tk_）；
 * 其次文件通道里的会话级 token（takeover_start 落盘的 `.grape-takeover-token`
 * 经 `GRAPE_AUTH_FILE` 指向时可被子进程继承）。用户级 token 一律不当会话凭据。
 */
export function resolveSessionCredentials(env = process.env) {
  const baseUrl = getBaseUrl(env)
  const direct = String(env.GRAPE_SESSION_TOKEN ?? '').trim()
  if (direct && credentialClass(direct) === 'session') {
    return { token: direct, baseUrl, source: 'env:GRAPE_SESSION_TOKEN', sourceKind: 'session' }
  }
  const { authFile, cfg } = readFileConfig(env)
  const fileToken = String(cfg?.token ?? '').trim()
  if (fileToken && credentialClass(fileToken) === 'session') {
    return { token: fileToken, baseUrl, source: `file:${authFile}`, sourceKind: 'session' }
  }
  return { token: '', baseUrl, source: '', sourceKind: '' }
}

/**
 * 用户级凭据：沿用既有优先级链（runtime > env > file），但**拒绝会话级 token**——
 * `GRAPE_API_TOKEN` 里塞了 tk_/tko_ 时不是「可用用户凭据」，而是身份错配（交给 required_auth 报错）。
 */
export function resolveUserCredentials(env = process.env) {
  const r = resolveCredentials(env)
  if (!r.token) return r
  if (credentialClass(r.token) === 'session') {
    return { token: '', baseUrl: r.baseUrl, source: '', sourceKind: '' }
  }
  return r
}

/** 只读 PR 端点：接管窗口内的会话级例外，交回后 tko_ 吊销需换通道 */
const READONLY_PULL_PATH = /(?:^|\/)pulls(?:\/|$)/

/** required_auth 的行动指引（按身份分别给：会话级去拿 tko_，用户级去配 grape_） */
function requiredAuthHint(auth, path) {
  const p = String(path || '').trim()
  const takeoverWrite = /\/takeover\/sessions\/[^/]+\/(?:progress|request-finish)$|(?:^|\/)(?:progress|request-finish)$/.test(p)
  if (auth === AUTH_SESSION) {
    if (READONLY_PULL_PATH.test(p)) {
      return `${p} 只接受接管会话内的 tko_（或 worker 的 tk_），用户级 grape_ 会 403 属预期角色分工。`
        + '仅在接管窗口可用：finish/abort 后 tko_ 已吊销，事后核对 PR 请改用 `grape git-repo pulls list --owner <owner> --repo <repo> --state all`（详情/文件用 `pulls get` / `pulls files`）或 WebUI，不要重开接管只为读 PR。'
    }
    if (takeoverWrite) {
      return `${p} 只接受接管凭据 tko_（会话级 repo_session）。请在接管会话内调用（env.GRAPE_SESSION_TOKEN=tko_…；`
        + `或让 GRAPE_AUTH_FILE 指向 takeover_start 落盘的 .grape-takeover-token），或用 grape_takeover_start 重开接管取得新 tko_。`
        + `不会自动改用用户级 grape_（那是 finish 身份）；tko_ 也不得用于 finish。`
    }
    return `${p} 需要会话级凭据（tko_ 接管凭据 / tk_ worker 凭据；或让 GRAPE_AUTH_FILE 指向 takeover_start 落盘的 .grape-takeover-token）。`
      + '用户级 grape_ 调该端点会 403，属预期角色分工；不要换 token 重试，也不要拿 finish/abort 的用户级身份替代。'
  }
  if (auth === AUTH_USER) {
    return `${p} 需要用户级凭据（grape_ API Key 或 Web JWT）。请在有 GRAPE_API_TOKEN / GRAPE_AUTH_FILE / ~/.grape/config.json 的会话执行。`
      + '不会自动改用 tko_（tko_ 调 finish 必 403，属角色分工而非权限缺失）。标准路径：request-finish → 用户确认 → 用户级会话 finish。'
  }
  return `该只读端点 ${p} 需要会话级 tko_（env.GRAPE_SESSION_TOKEN）或用户级 grape_（GRAPE_API_TOKEN / GRAPE_AUTH_FILE / ~/.grape/config.json）；当前两者都未提供。`
}

/** 缺少/错配身份时的统一错误（message 前缀 required_auth 供渲染与脚本判别） */
function missingAuthError(auth, path) {
  const need = auth === AUTH_SESSION
    ? '会话级接管凭据 tko_（env.GRAPE_SESSION_TOKEN）'
    : auth === AUTH_USER
      ? '用户级凭据 grape_（GRAPE_API_TOKEN / GRAPE_AUTH_FILE / ~/.grape/config.json）'
      : '可用凭据（会话级 tko_ 或用户级 grape_）'
  return new GrapeApiError(`required_auth: ${path} 需要${need}，当前身份不满足；不会静默改用另一身份重试`, {
    status: 401,
    code: 'required_auth',
    hint: requiredAuthHint(auth, path),
  })
}

/**
 * 显式身份下服务端 401（凭据本身无效/过期）的行动指引——与 required_auth（身份错配/403）分开：
 * 过期 tko_ 应续期或重开接管，用户级凭据应重置 API Key，不能拼成「不要换 token」+「重置 API Key」。
 */
function tokenExpiredHint(auth, path, baseUrl) {
  const p = String(path || '').trim()
  if (auth === AUTH_SESSION) {
    return `${p} 的会话凭据无效或已过期（401）：tko_ 过期用 grape_takeover_start 重开接管取新 tko_（或按平台规则续期），`
      + 'tk_ 过期请重新认领/重开节点会话；不要改用用户级身份替代（finish/abort 属于另一角色）。'
  }
  if (auth === AUTH_USER) {
    return `${p} 的用户级凭据无效或已过期（401）：` + hintFor(401, { baseUrl })
  }
  return `${p} 的可用凭据均无效或已过期（401）：接管会话请用 grape_takeover_start 重开接管续期 tko_；`
    + hintFor(401, { baseUrl })
}

/**
 * 错误行动指引（按实际 baseUrl 生成，自部署实例不再被指向生产域名）。
 * @param {number} status
 * @param {{path?: string, detail?: string, baseUrl?: string, code?: string}} [ctx]
 *   code：平台统一错误体的 {ok:false, code, message}——`agent_mismatch` 的 message 是中文散文，
 *   不含 code 字样，只按 detail 匹配会漏（真实响应里 detail = "该任务属于 vod 节点，不是 coding"）。
 */
export function hintFor(status, ctx = {}) {
  const base = normalizeBaseUrl(ctx.baseUrl || DEFAULT_BASE_URL) || normalizeBaseUrl(DEFAULT_BASE_URL)
  if (status === 401) {
    return `token 无效或过期：打开 ${base}/app/#account/profile 生成/重置 API Key（自部署实例即本地址），再更新 GRAPE_API_TOKEN 环境变量或 ~/.grape/config.json 的 token。`
      + '凭据优先级：GRAPE_API_TOKEN_ONCE > GRAPE_API_TOKEN > GRAPE_AUTH_FILE > ~/.grape/config.json；'
      + '更新后需重启宿主会话（已运行的进程读不到新 env，Windows setx 同理）。'
  }
  if (status === 403) {
    if (/\/git-credential\b/.test(String(ctx.path || ''))) {
      return 'git-credential 只接受会话级凭据（tk_ / tko_）：用户级 grape_ / JWT 调用必 403，属预期边界。'
        + '请在接管会话（tko_）或 worker 会话（tk_）内用 grape_git_credential 换一次性本仓凭据，不要更换 token 绕行。'
    }
    if (/\/finish\b|request-finish/.test(String(ctx.path || ''))) {
      return 'finish 是用户的授权点：需用户级凭据（grape_），接管凭据 tko_ 仅 repo_session、不推进流水线，调用必被 403 拒绝——这是角色分工，不是权限缺失，不要重试。'
        + '标准路径：request-finish（agent）→ 用户在对话中授权 → 由持有用户级 token 的会话执行 finish。'
    }
    if (/\/skills\/by-id\/.+\/download\b/.test(String(ctx.path || ''))) {
      return '技能下载端点 scope=user_only：会话级凭据（tko_ / tk_）调用必 403，属预期边界——'
        + '在配置了用户级 grape_ 凭据（GRAPE_API_TOKEN / ~/.grape/config.json）的环境重试，或请服务端把该技能转 inline/zip_url 下发。'
    }
    return '可能是 session_only 端点（外部用户 token 不可用，属预期边界）或权限不足'
  }
  const isMismatch = String(ctx.code || '') === 'agent_mismatch' || /agent_mismatch/i.test(String(ctx.detail || ''))
  if (status === 409 && isMismatch) {
    return '接管只能对准当前活跃节点：目标节点已不是当前活跃阶段（409 agent_mismatch）。先 grape_get_pipeline_info / grape_takeover_status 确认当前活跃节点；目标尚未激活时按 60-120s 轮询后再试，不要连打开 start。'
  }
  if (status === 409 && String(ctx.code || '') === 'taken_by_other') return '另一个接管请求正在处理该任务：等 10-30s 重试，或用 grape_takeover_status 取回自己已开的会话。'
  if (/\/api\/feedback\b/.test(String(ctx.path || ''))) {
    if (status === 400 || status === 422) {
      return '反馈提交被拒（400/422）：voice 必须显式传非空 repo_key（grape-kit 默认 gitcode:grape-dev/grape-kit）以及 title/description/kind，平台不会按 app_id 猜仓库；按服务端提示修正后重新预览并请用户确认。'
    }
    if (status === 404) return '反馈不存在、已撤回或已转 issue（404）：先用 grape_voice_mine 核对编号；不要重复撤回，也不要自动重试。'
    if (status === 429) return '提交/撤回过于频繁（429）：请稍后再试；不要自动重试或重复提交，等用户确认后再重发。'
    if (status >= 500) return '平台暂时不可用（5xx）：保留预览内容，稍后征得用户确认后再重试；不要静默自动重试。'
  }
  return ''
}

/**
 * 调 grape HTTP API。
 * `opts.binary`（Issue #39）：技能下载端点等二进制通道——响应不是合法 JSON 时原样回 Buffer，
 * 交由调用方按字节处理（zip 解压）；JSON 响应（如 OBS 短签 `{url, expires_in}`）行为不变。
 * @param {string} method
 * @param {string} path 以 /api 开头
 * @param {{query?: object, body?: object, timeoutMs?: number, env?: object, binary?: boolean}} [opts]
 */
export async function apiRequest(method, path, opts = {}) {
  const env = opts.env || process.env
  // opts.auth 显式指定身份（Issue #53）；不传时保持既有优先级链（向后兼容）
  let cred
  if (opts.auth === AUTH_SESSION) cred = resolveSessionCredentials(env)
  else if (opts.auth === AUTH_USER) cred = resolveUserCredentials(env)
  else if (opts.auth === AUTH_ANY) {
    cred = resolveCredentials(env)
    if (!cred.token) cred = resolveSessionCredentials(env)
  } else cred = resolveCredentials(env)
  const { token, baseUrl } = cred
  if (!token) {
    if (opts.auth) throw missingAuthError(opts.auth, path)
    throw new GrapeApiError('Missing token: 请设置 GRAPE_API_TOKEN，或写入 ~/.grape/config.json {"token":"grape_xxx","base_url":"..."}', { status: 401 })
  }
  const url = new URL(normalizeBaseUrl(baseUrl) + path)
  for (const [k, v] of Object.entries(opts.query || {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v))
  }
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 30_000)
  const headers = stripOverriddenHeaders(appRequestHeaders({ env, contractVersion: opts.contractVersion }), opts.headers)
  let resp
  try {
    resp = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...headers,
        ...(opts.headers || {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: ctrl.signal,
    })
  } catch (e) {
    const msg = e.name === 'AbortError'
      ? `请求超时（>${Math.round((opts.timeoutMs ?? 30000) / 1000)}s）`
      : `无法连接 ${baseUrl}（${e.message}）`
    throw new GrapeApiError(msg, { status: 0, hint: '检查 GRAPE_BASE_URL 是否正确 / 网络可达' })
  } finally {
    clearTimeout(t)
  }
  // binary 通道只读一次 body：先取字节再从中解文本，避免 text()/arrayBuffer() 二次消费同一流
  const raw = opts.binary ? Buffer.from(await resp.arrayBuffer()) : null
  const text = raw ? raw.toString('utf8') : await resp.text()
  let json
  try { json = text ? JSON.parse(text) : null } catch { json = undefined }
  if (!resp.ok) {
    // 平台 takeover 错误体：{ok:false, code, message}（route 层 _err），code 才是可判别的排障键
    const code = json && typeof json.code === 'string' ? json.code : ''
    const rawDetail = json && (json.detail?.message || json.detail || json.message || json.code) ? String(json.detail?.message ?? json.detail ?? json.message ?? json.code) : text
    const detail = redactSecrets(rawDetail).slice(0, 300)
    if (opts.auth && resp.status === 403) {
      // 显式身份下的 403 = 身份/能力边界（不是可重试的临时故障），统一 required_auth 出口
      const extra = hintFor(403, { path, detail, baseUrl, code })
      throw new GrapeApiError(`required_auth: grape API 403: ${detail}`, {
        status: 403,
        code: 'required_auth',
        hint: [requiredAuthHint(opts.auth, path), extra].filter(Boolean).join(' '),
      })
    }
    if (opts.auth && resp.status === 401) {
      // 401 = 该身份凭据本身无效/过期：独立 token_expired，给续期/重置指引（不是身份错配）
      throw new GrapeApiError(`token_expired: grape API 401: ${detail}`, {
        status: 401,
        code: 'token_expired',
        hint: tokenExpiredHint(opts.auth, path, baseUrl),
      })
    }
    throw new GrapeApiError(`grape API ${resp.status}: ${detail}`, {
      status: resp.status,
      code,
      hint: hintFor(resp.status, { path, detail, baseUrl, code }),
    })
  }
  if (opts.binary && json === undefined && raw) return raw
  return json
}

/**
 * multipart 上传（技能 ZIP）。apiRequest 只发 JSON，这条通道单独走 FormData：
 * Content-Type 必须交给 fetch 自动生成 boundary（手写 application/json 会 422）。
 * 错误体解析与 apiRequest 同源（401/403 hint 一致），但 detail.errors 原样保留——
 * 技能校验失败时服务端一次返回多条 errors，截断第一条正是宿主反复试错的根因。
 */
export async function apiUpload(path, formData, opts = {}) {
  const env = opts.env || process.env
  const { token, baseUrl } = resolveCredentials(env)
  if (!token) {
    throw new GrapeApiError('Missing token: 请设置 GRAPE_API_TOKEN，或写入 ~/.grape/config.json {"token":"grape_xxx","base_url":"..."}', { status: 401 })
  }
  const headers = stripOverriddenHeaders(appRequestHeaders({ env, contractVersion: opts.contractVersion }), opts.headers)
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 120_000)
  let resp
  try {
    resp = await fetch(new URL(normalizeBaseUrl(baseUrl) + path), {
      method: 'POST',
      headers: {
        Authorization: 'Bea' + 'rer ' + token,
        ...headers,
        ...(opts.headers || {}),
      },
      body: formData,
      signal: ctrl.signal,
    })
  } catch (e) {
    const msg = e.name === 'AbortError'
      ? `上传超时（>${Math.round((opts.timeoutMs ?? 120000) / 1000)}s）`
      : `无法连接 ${baseUrl}（${e.message}）`
    throw new GrapeApiError(msg, { status: 0, hint: '检查 GRAPE_BASE_URL / 网络' })
  } finally {
    clearTimeout(t)
  }
  const text = await resp.text()
  let json
  try { json = text ? JSON.parse(text) : null } catch { json = undefined }
  if (!resp.ok) {
    const code = json && typeof json.code === 'string' ? json.code : ''
    const d = json && json.detail
    const rawMessage = (d && typeof d === 'object')
      ? String(d.message ?? JSON.stringify(d))
      : String(d ?? json?.message ?? text)
    const message = redactSecrets(rawMessage).slice(0, 400)
    const errors = (d && typeof d === 'object' && Array.isArray(d.errors)) ? d.errors.map((e) => redactSecrets(e)) : []
    const err = new GrapeApiError(`grape API ${resp.status}: ${message}`, {
      status: resp.status, code, hint: hintFor(resp.status, { path, detail: message, baseUrl, code }),
    })
    err.detailErrors = errors
    throw err
  }
  return json
}

/**
 * 客户端能力名常量：CLIENT_CAPABILITIES 与 capabilities 门禁共用同一份字面量，
 * 避免声明与实际判据两处漂移。
 */
export const CAP_SKILLS_MULTI = 'skills.multi'
export const CAP_REVIEW_DECIDE = 'review.decide'

/**
 * 客户端能力声明（Issue #32）：随握手请求上报，供新服务端在 session 建立时
 * 拦截未声明支持的旧客户端。当前 kit 已支持多技能渲染/判据（skills.multi）
 * 与审核决定语义（review.decide），两者一并声明。
 */
export const CLIENT_CAPABILITIES = { [CAP_SKILLS_MULTI]: true, [CAP_REVIEW_DECIDE]: true }

/** 握手上报头单源：CLIENT_CAPABILITIES → `k=v,k=v`，新增能力不会与手写字符串漂移。 */
function clientCapabilitiesHeader() {
  return Object.entries(CLIENT_CAPABILITIES).map(([k, v]) => `${k}=${v}`).join(',')
}

/**
 * `GET /api/health` 握手（Issue #32）：5s 超时；404（旧服务端尚未提供）与网络不可达
 * 返回 `{ reachable:false }` 而非抛错，交由 capabilities 层归一化为 unknown。
 * 401 等其余错误照常上抛，由 capabilities 层统一兜底为 unknown。
 */
export async function health(opts = {}) {
  try {
    return await apiRequest('GET', '/api/health', {
      timeoutMs: opts.timeoutMs ?? 5000,
      env: opts.env,
      headers: { 'X-Grape-Client-Capabilities': clientCapabilitiesHeader() },
    })
  } catch (e) {
    if (e instanceof GrapeApiError && (e.status === 404 || e.status === 0)) {
      return { reachable: false, status: e.status, error: e.message }
    }
    throw e
  }
}

/* ── 端点封装：与 tools.mjs 的工具面一一对应 ─────────────── */

/** A2A 节点枚举：与平台 pipelines.json 的 agent tag 对齐 */
export const AGENT_TYPES = ['vod', 'issue', 'coding', 'qa', 'sre']

/**
 * agent 归一 + 枚举校验：native 与 CLI 回退通道共用同一份，两通道报错逐字一致。
 * 缺省/空值回落 vod（不传即从流水线首节点起步）；非法值在发请求前就拒掉，
 * 否则 CLI 通道会把非法 agent 静默交给服务端，等到平台侧才失败。
 */
export function normalizeTriggerAgent(agent) {
  const a = agent === undefined || agent === null || agent === '' ? 'vod' : String(agent)
  if (!AGENT_TYPES.includes(a)) {
    throw new GrapeApiError(`非法 agent：${a}（可用值：${AGENT_TYPES.join(' / ')}）`, {
      status: 400,
      hint: '不传 agent 时缺省从 vod 起步；仅当上游节点已完成、需要断点续跑时才显式指定后续节点。',
    })
  }
  return a
}

export const CREATE_ISSUE_READBACK_RETRIES = 3
export const CREATE_ISSUE_READBACK_DELAY_MS = 300

/** issue detail 正文取值（兼容 body/description 与嵌套 issue 形态；去首尾空白） */
export function issueBodyOf(detail) {
  if (!detail || typeof detail !== 'object') return ''
  const raw = detail.body ?? detail.description ?? detail.issue?.body ?? detail.issue?.description ?? ''
  return String(raw ?? '').trim()
}

/**
 * Issue #78：建单写后回读校验（native 与 CLI 回退通道共用同一判据）。
 * - 响应无可用编号（number ?? issue_number）→ status:'unverified' + 提示，不猜测编号；
 * - 回读正文为空 → 有界重试（默认最多 3 次、间隔 300ms），仍空判失败（status:'failed'）；
 * - 回读正文非空但不等于入参（均去首尾空白比较）→ verified:'mismatch' + 告警（附长度，不回显全文）；
 * - 一致 → verified:true。
 * 读回失败（issueDetail 抛错且重试后仍空）→ status:'unverified' + 告警，保留建单结果。
 */
export async function verifyCreatedIssue({
  apiMod, owner, repo, created, description,
  retries = CREATE_ISSUE_READBACK_RETRIES,
  delayMs = CREATE_ISSUE_READBACK_DELAY_MS,
  sleepFn = sleep,
} = {}) {
  const A = apiMod || api
  const base = created && typeof created === 'object' ? created : {}
  const rawNum = base.number ?? base.issue_number
  const num = rawNum === undefined || rawNum === null || String(rawNum).trim() === '' ? NaN : Number(rawNum)
  if (!Number.isFinite(num) || num <= 0) {
    return {
      ...base,
      verified: false,
      status: 'unverified',
      verify_status: 'unverified',
      verify: { status: 'unverified', reason: 'missing_number' },
      warning: '建单响应缺编号，无法回读正文，请用 grape_get_issue 或 WebUI 确认',
    }
  }
  const wanted = String(description ?? '').trim()
  const maxAttempts = Math.max(1, Number(retries) + 1)
  let body = ''
  let readError = ''
  let attempts = 0
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attempts = attempt
    try {
      const detail = await A.issueDetail(owner, repo, num)
      body = issueBodyOf(detail)
      readError = ''
    } catch (e) {
      body = ''
      readError = e?.message ? String(e.message) : String(e)
    }
    if (body) break
    if (attempt < maxAttempts) await sleepFn(delayMs)
  }
  if (!body) {
    if (readError) {
      return {
        ...base,
        verified: false,
        status: 'unverified',
        verify_status: 'readback_failed',
        verify: { status: 'readback_failed', reason: readError, attempts },
        warning: `回读正文失败（重试后仍不可达）：${readError}`,
      }
    }
    return {
      ...base,
      verified: false,
      status: 'failed',
      verify_status: 'empty',
      verify: { status: 'empty', readback_chars: 0, requested_chars: wanted.length, attempts },
      warning: '回读正文为空（重试后仍为空）',
    }
  }
  if (body === wanted) {
    return {
      ...base,
      verified: true,
      verify_status: 'verified',
      verify: { status: 'verified', readback_chars: body.length, requested_chars: wanted.length, attempts },
    }
  }
  return {
    ...base,
    verified: 'mismatch',
    verify_status: 'mismatch',
    verify: { status: 'mismatch', readback_chars: body.length, requested_chars: wanted.length, attempts },
    warning: `回读正文与入参不一致（入参 ${wanted.length} 字 / 回读 ${body.length} 字），未回显全文`,
  }
}

/**
 * 凭据 scope 切换的请求体单源：api 直连与 tools 的 buildArgs（401 回退 CLI 通道）
 * 共用，避免两通道字段漂移（CLI 子命令只收 --cid + --json，字段全在体里）。
 * scope=repo 时带 repo_key（首值）+ 去重去空的 repo_keys；其它 scope 不带任何仓库键
 * （服务端对非 repo scope 带仓库键直接 400 repo_key_not_allowed）。
 */
export function credentialScopePayload({ scope, repoKeys = [], repoKey = '' } = {}) {
  const keys = [...new Set([...(repoKeys || []), ...(repoKey ? [repoKey] : [])]
    .map((s) => String(s ?? '').trim()).filter(Boolean))]
  const body = { scope }
  if (scope === 'repo') {
    body.repo_key = keys[0] || ''
    body.repo_keys = keys
  }
  return body
}

export const api = {
  // 握手 / 能力发现（Issue #32）
  health: (opts) => health(opts),

  // 流水线
  triggerPipeline: async (owner, repo, issueNumber, context = '', agent) => {
    const a = normalizeTriggerAgent(agent)
    return apiRequest('POST', '/api/a2a', { body: { agent: a, payload: { repository: `${owner}/${repo}`, account: owner, issue_number: Number(issueNumber), ...(context ? { context } : {}) } } })
  },
  /**
   * 按自定义场景链派发下一节点（#30）：场景节点 tag 可不在内置 AGENT_TYPES 内（如 review），
   * 此时不能走 normalizeTriggerAgent 的枚举校验。仅在目标已在场景链内时由 tools 调用。
   */
  dispatchPipeline: async (owner, repo, issueNumber, context = '', agent) => {
    const a = String(agent ?? '').trim()
    if (!a) throw new GrapeApiError('派发节点为空：无法确定 A2A 目标', { status: 400 })
    return apiRequest('POST', '/api/a2a', { body: { agent: a, payload: { repository: `${owner}/${repo}`, account: owner, issue_number: Number(issueNumber), ...(context ? { context } : {}) } } })
  },
  taskStatus: (seq) => apiRequest('GET', `/api/events/detail/${seq}`),
  issuePipeline: (owner, repo, number) => apiRequest('GET', `/api/issues/${owner}/${repo}/${number}/pipeline`),
  repoRoadmap: (owner, repo) => apiRequest('GET', `/api/pipeline/${owner}/${repo}`),

  // issues
  listIssues: (owner, repo, status) => apiRequest('GET', `/api/issues/${owner}/${repo}`, { query: status ? { status } : {} }),
  myIssues: (status) => apiRequest('GET', '/api/issues/mine', { query: status ? { status } : {} }),
  issueDetail: (owner, repo, number, opts = {}) =>
    apiRequest('GET', `/api/issues/${owner}/${repo}/${number}`, { auth: opts.auth, env: opts.env }),
  issueEvents: (owner, repo, number, opts = {}) =>
    apiRequest('GET', `/api/issues/${owner}/${repo}/${number}/events`, { auth: opts.auth, env: opts.env }),
  /**
   * 建单并强制回读正文（Issue #78）：POST 后按 number ?? issue_number 读 issueDetail，
   * 校验正文非空且与入参一致（判据见 verifyCreatedIssue）。description 始终下发，不再条件省略。
   */
  createIssue: async (owner, repo, title, description, opts = {}) => {
    const created = await apiRequest('POST', `/api/issues/${owner}/${repo}`, { body: { title, description } })
    return verifyCreatedIssue({ apiMod: api, owner, repo, created, description, ...opts })
  },
  cancelIssue: (issueId) => apiRequest('POST', `/api/issues/${issueId}/cancel`),
  resumeIssue: (issueId) => apiRequest('POST', `/api/issues/${issueId}/resume`),
  startIssue: (issueId) => apiRequest('POST', `/api/issues/${issueId}/start`),

  feedbackSubmit: (payload) => apiRequest('POST', '/api/feedback', { body: payload }),
  feedbackMine: (opts = {}) => {
    const rawPage = Number(opts.page)
    const rawSize = Number(opts.size)
    const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1
    const size = Number.isInteger(rawSize) && rawSize > 0
      ? Math.min(FEEDBACK_MINE_MAX_PAGE_SIZE, rawSize)
      : FEEDBACK_MINE_DEFAULT_PAGE_SIZE
    return apiRequest('GET', '/api/feedback/mine', {
      query: {
        app_id: String(opts.app_id ?? opts.appId ?? 'grape-kit'),
        origin: String(opts.origin ?? 'conversation'),
        page,
        size,
      },
      auth: AUTH_USER,
      env: opts.env,
    })
  },
  feedbackDelete: (id, opts = {}) => {
    const n = Number(id)
    if (!Number.isInteger(n) || n <= 0 || typeof id === 'boolean' || String(id ?? '').trim() === '') {
      return Promise.reject(new GrapeApiError('invalid feedback id: 需正整数', { status: 400, code: 'invalid_id' }))
    }
    return apiRequest('DELETE', `/api/feedback/${n}`, { auth: AUTH_USER, env: opts.env })
  },

  // 场景
  //
  // 三条通道语义不同，别再混用（grape-kit 测试报告 P3/P4/P5 实锤）：
  // - POST /api/scenes/market/{market_id}/apply?owner=&repo=  → 在仓库内“创建”场景副本
  //   （返回新 scene_id=custom-xxxx；同模板重复应用幂等复用）。这是“应用场景”。
  // - POST /api/scenes/apply/{owner}/{repo}                   → 只把场景节点的技能/引擎绑定
  //   刷进 devops_agent_session，**不改仓库场景归属**，响应里也没有 scene_id。
  // - PUT  /api/repos/{owner}/{repo}/default-scene             → 写 managed_repos.dev_scene，
  //   这才是“新建 issue 默认走哪个场景”。（平台此前没有这个通用端点，kit 只能靠猜）
  scenesMarket: (q) => apiRequest('GET', '/api/scenes/market', { query: { ...(q ? { q } : {}), limit: 200 } }),
  /** 仓库内场景列表（id 形如 custom-xxxxxxxx）——判断“应到/应用了”的唯一事实源 */
  repoScenes: (owner, repo) => apiRequest('GET', '/api/scenes', { query: { repo: `${owner}/${repo}` } }),
  /** 应用市场场景到仓库：创建场景副本，返回 {scene_id, reused} */
  marketApply: (owner, repo, marketId, displayName) =>
    apiRequest('POST', `/api/scenes/market/${marketId}/apply`, {
      query: { owner, repo },
      body: displayName ? { display_name: displayName } : {},
    }),
  /** 设为仓库默认场景（写 dev_scene；空串=清空回智能推荐）。写后由服务端回读验证 */
  setDefaultScene: (owner, repo, sceneId) =>
    apiRequest('PUT', `/api/repos/${owner}/${repo}/default-scene`, { body: { scene_id: sceneId || '' } }),
  sceneRecommendConfig: (owner, repo) => apiRequest('GET', `/api/repos/${owner}/${repo}/scene-recommend-config`),
  setSceneRecommendFallback: (owner, repo, fallbackScene, rules = []) =>
    apiRequest('PUT', `/api/repos/${owner}/${repo}/scene-recommend-config`,
      { body: { fallback_scene: fallbackScene, rules } }),
  /** 场景详情：节点链的权威来源（每节点带 next），客户端兜底派发据此推导下一节点 */
  scenesDetail: (sceneId) => apiRequest('GET', `/api/scenes/${encodeURIComponent(String(sceneId ?? '').trim())}`),

  // 仓库 / 搜索 / 仪表盘
  managedRepos: () => apiRequest('GET', '/api/repos/managed'),
  memberRepos: () => apiRequest('GET', '/api/repos/member'),
  projectInfo: (owner, repo) => apiRequest('GET', `/api/repos/${owner}/${repo}/project-info`),
  hostRepo: (fullName, provider) => apiRequest('POST', '/api/repos/host', { body: { full_name: fullName }, query: provider ? { provider } : {} }),
  syncRepos: (query = {}) => apiRequest('POST', '/api/repos/sync', { query }),
  globalSearch: (q, type) => apiRequest('GET', '/api/search', { query: { q, ...(type ? { type } : {}) } }),
  repoDashboard: (owner, repo) => apiRequest('GET', `/api/dashboard/${owner}/${repo}`),

  // skills / knowledge / templates
  skillsList: () => apiRequest('GET', '/api/skills'),
  skillsSearch: (q) => apiRequest('GET', '/api/skills/search', { query: { q } }),
  skillDetail: (skillId) => apiRequest('GET', `/api/skills/by-id/${skillId}`),
  /**
   * 技能包下载（Issue #39 引用形态解析的唯一契约端点）。该端点 scope=user_only：会话级凭据
   * （tko_/tk_）调用必 403——需用户级 grape_ 凭据环境，或由服务端把技能转 inline/zip_url 下发。
   * 响应两类：OBS 形态回 `{url, expires_in}` 短签 URL（拉 zip 的第二步不带凭据，直接 GET 该 URL）；
   * 其余形态直出 zip 二进制——apiRequest 的 binary 通道把非 JSON 响应原样回传 Buffer，
   * 由 `zipSourceOf` 的二进制分支承接。`timeoutMs` 与 zip 拉取共用同一旋钮（缺省 15s，
   * 引用解析全程有上界，不再吃 apiRequest 的 30s 默认）。
   * `repo` 只对 repo scope 技能有意义（官方 / 个人技能留空）。
   */
  skillDownload: (skillId, repo, env, timeoutMs) =>
    apiRequest('GET', `/api/skills/by-id/${encodeURIComponent(String(skillId ?? '').trim())}/download`, {
      query: repo ? { repo: String(repo) } : {},
      env,
      timeoutMs,
      binary: true,
    }),
  /**
   * 上传技能 ZIP。scope=user 个人技能；scope=repo 需 repo + agent_type（必填）。
   * 服务端校验失败返回 detail.errors 列表（apiUpload 会保留全部错误）。
   */
  skillUpload: (zipBuffer, filename, fields = {}) => {
    const fd = new FormData()
    fd.append('file', new Blob([zipBuffer], { type: 'application/zip' }), filename || 'skill.zip')
    fd.append('scope', fields.scope || 'user')
    if (fields.repo) fd.append('repo', fields.repo)
    fd.append('agent_type', fields.agent_type || '')
    if (fields.tags) fd.append('tags', fields.tags)
    if (fields.summary) fd.append('summary', fields.summary)
    if (fields.change_note) fd.append('change_note', fields.change_note)
    return apiUpload('/api/skills/upload', fd)
  },
  /** 按 skill_id 覆盖既有技能包（= 技能升级，保留 id/场景引用/点赞） */
  skillUpdate: (zipBuffer, skillId, fields = {}) => {
    const fd = new FormData()
    fd.append('file', new Blob([zipBuffer], { type: 'application/zip' }), fields.filename || 'skill.zip')
    if (fields.agent_type) fd.append('agent_type', fields.agent_type)
    if (fields.tags) fd.append('tags', fields.tags)
    if (fields.summary) fd.append('summary', fields.summary)
    if (fields.change_note) fd.append('change_note', fields.change_note)
    return apiUpload(`/api/skills/by-id/${skillId}/update`, fd)
  },
  /** 跨 scope 复制技能（user ↔ repo；原记录保留，不是移动） */
  skillConvert: (skillName, repoKey, sourceScope = 'user') =>
    apiRequest('POST', '/api/skills/convert', { body: { skill_name: skillName, repo: repoKey, source_scope: sourceScope } }),
  knowledgeList: (repo, q) => apiRequest('GET', '/api/knowledge', { query: { repo, ...(q ? { q } : {}) } }),
  knowledgeDetail: (id) => apiRequest('GET', `/api/knowledge/${id}`),
  templatesList: () => apiRequest('GET', '/api/project-templates'),
  createProject: (templateId, repoName, provider) =>
    apiRequest('POST', '/api/project-templates/create', { body: { template_id: templateId, repo_name: repoName, ...(provider ? { provider } : {}) } }),

  // 端云协同
  takeoverContext: (owner, repo, number) =>
    apiRequest('GET', '/api/runtime/issues/takeover-context', { query: { repo_key: `gitcode:${owner}/${repo}`, issue_number: Number(number) } }),
  workerCredentialCreate: (name, scope = 'user', repoKey = '') =>
    apiRequest('POST', '/api/settings/runtime-credentials', { body: { name, scope, ...(repoKey ? { repo_key: repoKey } : {}) } }),

  /**
   * 事件级重派（重试失败节点）。端点 `POST /api/events/{seq}/redispatch`，x-token-scope=user_only。
   *
   * 与 `issues resume` 语义不同：resume 把**整条 issue** 从终态（failed/cancelled）拉回
   * processing 并重派最后一个完成节点的下一跳；redispatch 只重跑**一个** failed/stuck 的
   * 事件任务，流水线其余部分不动。节点重试一律走这里，不要用 resume。
   *
   * - local_only：强制原 runtime 同机重跑，跳过引擎重选（原机不可用 → 4xx，不切换）；
   * - refresh_binding：按场景当前 skill/engine 绑定重建 payload（默认沿用原载荷）；
   * - clear_self_loop：先清自循环标记再重派（需 reason，服务端做 owner/维护者权限强校验）。
   * 服务端对同一 seq 有 30s 幂等回放（重复调用回放上一次回执）。
   */
  redispatchEvent: (seq, { localOnly = false, refreshBinding = false, clearSelfLoop = false, reason = '' } = {}) =>
    apiRequest('POST', `/api/events/${encodeURIComponent(String(seq ?? '').trim())}/redispatch`, {
      query: {
        ...(localOnly ? { local_only: true } : {}),
        ...(refreshBinding ? { refresh_binding: true } : {}),
      },
      body: clearSelfLoop ? { clear_self_loop: true, ...(reason ? { reason } : {}) } : undefined,
      // 端点 x-token-scope=user_only：显式用户级凭据。tk_/tko_ 会话身份在此**必 403**，
      // 显式选身份才能让客户端按 required_auth 报错（而不是把身份错配当权限缺失）。
      auth: AUTH_USER,
    }),

  /** 事件详情（含 status/agent_type/失败原因）——重派前后回读事实用。 */
  eventDetail: (seq) => apiRequest('GET', `/api/events/detail/${encodeURIComponent(String(seq ?? '').trim())}`),

  // 设备 / 凭据 scope（Workers 设备页「个人 ↔ 仓库」切换的 CLI 等价能力）
  /** 凭据列表（id/name/scope/owner/status）——切 scope 前解析 cid 的唯一事实源。 */
  runtimeCredentials: () => apiRequest('GET', '/api/settings/runtime-credentials', { auth: AUTH_USER }),
  /**
   * 切换凭据 scope（个人 ↔ 仓库）。端点 `PUT /api/settings/runtime-credentials/{cid}/scope`。
   *
   * 服务端语义（`settings.py::change_credential_scope`）：仅 owner、仅 active、不允许 global；
   * scope=repo 时 repo_keys 必填且必须在调用方可见仓库内（否则 403）；非 repo scope 传
   * repo_key/repo_keys 直接 400（`repo_key_not_allowed`）——所以这里按 scope 裁剪字段，
   * 不把用户给的仓库键带给个人 scope。
   * 返回 {scope, repo_key, repo_keys}（服务端回写的权威值）。
   */
  credentialScope: (cid, { scope, repoKeys = [], repoKey = '' } = {}) =>
    // 端点 x-token-scope=dual，但语义是 owner 级设置面：显式用户级凭据，
    // 让会话身份错配走 required_auth 而不是裸 403。
    apiRequest('PUT', `/api/settings/runtime-credentials/${encodeURIComponent(String(cid ?? '').trim())}/scope`,
      { body: credentialScopePayload({ scope, repoKeys, repoKey }), auth: AUTH_USER }),

  // git 写回（Issue #31）：一次性本仓凭据 + PR 薄代理（tk_/tko_ 会话级通道；用户级 grape_ 403 属预期）
  gitCredential: (owner, repo, opts = {}) =>
    apiRequest('GET', `/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git-credential`, { auth: AUTH_SESSION, env: opts.env }),
  createPull: (owner, repo, payload) =>
    apiRequest('POST', `/api/git-repo/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`, { body: payload }),

  // 只读 PR / diff 查询（Issue #53）：平台 pulls 读取端点 scope=session（tk_/tko_），用户级 grape_ 403 属预期
  listPulls: (owner, repo, { state = '', page = '', per_page = '', env } = {}) =>
    apiRequest('GET', `/api/git-repo/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`, {
      query: { ...(state ? { state } : {}), ...(page ? { page } : {}), ...(per_page ? { per_page } : {}) },
      auth: AUTH_SESSION,
      env,
    }),
  getPull: (owner, repo, number, { env } = {}) =>
    apiRequest('GET', `/api/git-repo/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${encodeURIComponent(String(number ?? '').trim())}`, { auth: AUTH_SESSION, env }),
  // 该端点一次性返回全部改动文件、不提供分页参数，故不透传 page/per_page。
  pullFiles: (owner, repo, number, { env } = {}) =>
    apiRequest('GET', `/api/git-repo/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${encodeURIComponent(String(number ?? '').trim())}/files`, { auth: AUTH_SESSION, env }),

  // 端云协同 · takeover 会话（weekly-11+，PR #1268 一等接管资源）
  takeoverStart: (owner, repo, issueNumber, agentType) =>
    apiRequest('POST', '/api/takeover/sessions', { body: { owner, repo, issue_number: String(issueNumber), ...(agentType ? { agent_type: agentType } : {}), platform: 'grape-kit', ...hostInfo() } }),
  takeoverList: (owner, repo, issueNumber, activeOnly = true, opts = {}) =>
    apiRequest('GET', '/api/takeover/sessions', { query: { repo_key: `gitcode:${owner}/${repo}`, ...(issueNumber ? { issue_number: String(issueNumber) } : {}), ...(activeOnly ? {} : { all: 1 }) }, auth: opts.auth ?? AUTH_USER, env: opts.env }),
  takeoverGet: (sessionId, renew = false, opts = {}) =>
    apiRequest('GET', `/api/takeover/sessions/${sessionId}`, { query: renew ? { renew: 1 } : {}, auth: opts.auth ?? AUTH_USER, env: opts.env }),
  takeoverAttach: (sessionId, clientSession, opts = {}) =>
    apiRequest('POST', `/api/takeover/sessions/${sessionId}/attach`, { body: { client_session: clientSession || '' }, auth: AUTH_SESSION, env: opts.env }),
  takeoverProgress: (sessionId, messages, summary = '', opts = {}) =>
    apiRequest('POST', `/api/takeover/sessions/${sessionId}/progress`, { body: { messages: messages || [], ...(summary ? { summary } : {}) }, auth: AUTH_SESSION, env: opts.env }),
  takeoverRequestFinish: (sessionId, payload, opts = {}) =>
    apiRequest('POST', `/api/takeover/sessions/${sessionId}/request-finish`, { body: payload || {}, auth: AUTH_SESSION, env: opts.env }),
  takeoverFinish: (sessionId, payload, opts = {}) =>
    apiRequest('POST', `/api/takeover/sessions/${sessionId}/finish`, { body: payload || {}, auth: AUTH_USER, env: opts.env }),
  takeoverAbort: (sessionId, redispatch = true, reason = '', opts = {}) =>
    apiRequest('POST', `/api/takeover/sessions/${sessionId}/abort`, { body: { redispatch, ...(reason ? { reason } : {}) }, auth: AUTH_USER, env: opts.env }),

  // Grape 会话（Issue #103）：6 端点全部显式用户级凭据（tk_/tko_ 返回 required_auth，不换身份重试）
  listChatConversations: (opts = {}) =>
    apiRequest('GET', '/api/chat/conversations', {
      query: { ...(opts.repoKey ? { repo_key: opts.repoKey } : {}) },
      auth: AUTH_USER,
      env: opts.env,
    }),
  ensureIssueChat: (owner, repo, number, opts = {}) =>
    apiRequest('POST', '/api/chat/conversations/ensure-issue', {
      body: { repo_key: `gitcode:${owner}/${repo}`, issue_number: Number(number) },
      auth: AUTH_USER,
      env: opts.env,
    }),
  getChatMessages: (conversationId, before = '', opts = {}) =>
    apiRequest('GET', `/api/chat/messages/${encodeURIComponent(String(conversationId ?? '').trim())}`, {
      query: { ...(before ? { before: String(before) } : {}) },
      auth: AUTH_USER,
      env: opts.env,
    }),
  submitChatMessage: (payload, opts = {}) =>
    apiRequest('POST', '/api/chat/submit', { body: payload, auth: AUTH_USER, env: opts.env }),
  chatTaskStatus: (taskId, opts = {}) =>
    apiRequest('GET', `/api/chat/task/${encodeURIComponent(String(taskId ?? '').trim())}/status`, {
      auth: AUTH_USER,
      env: opts.env,
    }),
  recallChatMessage: (messageId, opts = {}) =>
    apiRequest('POST', `/api/chat/messages/${encodeURIComponent(String(messageId ?? '').trim())}/recall`, {
      auth: AUTH_USER,
      env: opts.env,
    }),
}

/** 终态集合（与 cli.mjs 一致） */
export const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'canceled', 'error'])

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 原生 waitTask：进程内轮询，无 CLI 冷启动（原 ~200ms/次 → ~30ms/次） */
export async function waitTaskNative(seq, { timeoutSec = 300, intervalSec = 3, onPoll } = {}) {
  const start = Date.now()
  const deadline = start + timeoutSec * 1000
  let last = null
  let polls = 0
  while (Date.now() < deadline) {
    polls += 1
    last = await api.taskStatus(seq)
    const status = String(last?.status ?? '').toLowerCase()
    if (onPoll) onPoll({ polls, status, elapsedMs: Date.now() - start })
    if (TERMINAL.has(status)) return { json: last, polls, elapsedMs: Date.now() - start }
    await sleep(intervalSec * 1000)
  }
  return { json: last, polls, elapsedMs: Date.now() - start, timedOut: true }
}
