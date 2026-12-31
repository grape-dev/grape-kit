/**
 * 客户端遥测（Issue #85）—— 全静默、可开关、入队前脱敏。
 *
 * 设计纪律：任何落盘 / 网络 / 信号处理均 best-effort 且异常全静默，
 * 遥测故障绝不影响工具调用、stdout/stderr 与进程退出码。
 */
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { GRAPE_APP_ID, APP_VERSION_MAX_LEN, normalizeAppVersion, appRequestHeaders, getBaseUrl, normalizeBaseUrl, grapeHome, GrapeApiError, resolveCredentials } from './api.mjs'
import { GrapeCliError } from './cli.mjs'

const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

export const QUEUE_MAX = 200
export const BATCH_SIZE = 20
export const FLUSH_INTERVAL_MS = 60_000
export const HEARTBEAT_MIN_MS = 300_000
export const MAX_PROPS = 20
export const MAX_VALUE_LEN = 128
export const MAX_EVENT_BYTES = 2048
export const SEND_TIMEOUT_MS = 5_000
export const MAX_BATCH = 50
export const BURST_WINDOW_MS = 60_000
export const BURST_LIMIT = 50
export const SHUTDOWN_FLUSH_MS = 3_000
export const MAX_APP_VERSION_LEN = APP_VERSION_MAX_LEN
export const APP_CHANNEL = 'mcp'
export const EVENT_NAME_RE = /^[a-z][a-z0-9_.]{2,63}$/

export const HARNESSES = [
  'opencode',
  'workbuddy',
  'codearts',
  'officeace',
  'dsh',
  'codex',
  'openclaw',
  'hermes',
  'atomcode',
  'unknown',
]

export const OS_VALUES = ['darwin', 'linux', 'windows']
export const OUTCOME_VALUES = ['ok', 'failed', 'timeout']
export const CHANNEL_VALUES = ['native', 'cli', 'run']
export const ERR_CLASS_VALUES = ['api_4xx', 'api_5xx', 'api_timeout', 'cli_error', 'local_error']
export const VOICE_CAPTURE_KINDS = ['complaint', 'wish', 'error_report']
export const VOICE_CAPTURE_OUTCOMES = ['submitted', 'failed', 'unverified']
export const TOOL_CATEGORIES = ['pipeline', 'issue', 'event', 'scene', 'repo', 'skill', 'knowledge', 'dashboard', 'project', 'voice', 'other']

/** 67 工具语义审阅表：category 枚举 + write/handoff 显式集合（未登记工具回落 other/false/false） */
export const TOOL_SEMANTICS = {
  grape_trigger_pipeline: { category: 'pipeline', write: true, handoff: true },
  grape_get_task_status: { category: 'pipeline', write: false, handoff: false },
  grape_wait_task: { category: 'pipeline', write: false, handoff: false },
  grape_list_issues: { category: 'issue', write: false, handoff: false },
  grape_list_my_issues: { category: 'issue', write: false, handoff: false },
  grape_get_issue_detail: { category: 'issue', write: false, handoff: false },
  grape_get_pipeline_info: { category: 'pipeline', write: false, handoff: false },
  grape_get_issue_events: { category: 'event', write: false, handoff: false },
  grape_retry_event: { category: 'event', write: true, handoff: true },
  grape_list_runtime_credentials: { category: 'other', write: false, handoff: false },
  grape_switch_credential_scope: { category: 'other', write: true, handoff: false },
  grape_create_issue: { category: 'issue', write: true, handoff: false },
  grape_list_scenes: { category: 'scene', write: false, handoff: false },
  grape_apply_scene: { category: 'scene', write: true, handoff: false },
  grape_set_repo_scene: { category: 'scene', write: true, handoff: false },
  grape_search: { category: 'other', write: false, handoff: false },
  grape_get_repo_dashboard: { category: 'dashboard', write: false, handoff: false },
  grape_get_pipeline_roadmap: { category: 'dashboard', write: false, handoff: false },
  grape_review_pass: { category: 'pipeline', write: true, handoff: true },
  grape_review_reject: { category: 'pipeline', write: true, handoff: true },
  grape_confirm_done: { category: 'pipeline', write: true, handoff: true },
  grape_cancel_issue: { category: 'issue', write: true, handoff: false },
  grape_resume_issue: { category: 'issue', write: true, handoff: false },
  grape_start_issue: { category: 'issue', write: true, handoff: false },
  grape_list_managed_repos: { category: 'repo', write: false, handoff: false },
  grape_list_repos_member: { category: 'repo', write: false, handoff: false },
  grape_get_repo_project_info: { category: 'repo', write: false, handoff: false },
  grape_host_repo: { category: 'repo', write: true, handoff: false },
  grape_sync_repos: { category: 'repo', write: true, handoff: false },
  grape_list_skills: { category: 'skill', write: false, handoff: false },
  grape_search_skills: { category: 'skill', write: false, handoff: false },
  grape_get_skill_detail: { category: 'skill', write: false, handoff: false },
  grape_upload_skill: { category: 'skill', write: true, handoff: false },
  grape_update_skill: { category: 'skill', write: true, handoff: false },
  grape_convert_skill: { category: 'skill', write: true, handoff: false },
  grape_list_knowledge: { category: 'knowledge', write: false, handoff: false },
  grape_get_knowledge_detail: { category: 'knowledge', write: false, handoff: false },
  grape_list_project_templates: { category: 'project', write: false, handoff: false },
  grape_create_project: { category: 'project', write: true, handoff: false },
  grape_takeover_context: { category: 'pipeline', write: false, handoff: false },
  grape_takeover_start: { category: 'pipeline', write: true, handoff: false },
  grape_takeover_doctor: { category: 'pipeline', write: false, handoff: false },
  grape_takeover_status: { category: 'pipeline', write: false, handoff: false },
  grape_takeover_progress: { category: 'pipeline', write: true, handoff: false },
  grape_takeover_finish: { category: 'pipeline', write: true, handoff: true },
  grape_takeover_abort: { category: 'pipeline', write: true, handoff: false },
  grape_git_credential: { category: 'repo', write: true, handoff: false },
  grape_create_pull: { category: 'repo', write: true, handoff: false },
  grape_list_pulls: { category: 'repo', write: false, handoff: false },
  grape_get_pull: { category: 'repo', write: false, handoff: false },
  grape_get_pull_files: { category: 'repo', write: false, handoff: false },
  grape_get_issue_review_result: { category: 'issue', write: false, handoff: false },
  grape_list_chat_conversations: { category: 'issue', write: false, handoff: false },
  grape_ensure_issue_chat: { category: 'issue', write: true, handoff: false },
  grape_get_chat_messages: { category: 'issue', write: false, handoff: false },
  grape_send_chat_message: { category: 'issue', write: true, handoff: false },
  grape_wait_chat_reply: { category: 'issue', write: false, handoff: false },
  grape_recall_chat_message: { category: 'issue', write: true, handoff: false },
  grape_voice_capture: { category: 'voice', write: true, handoff: false },
  grape_voice_mine: { category: 'voice', write: false, handoff: false },
  grape_voice_retract: { category: 'voice', write: true, handoff: false },
  grape_worker_onboard: { category: 'other', write: false, handoff: false },
  grape_kit_version: { category: 'other', write: false, handoff: false },
  grape_kit_check_update: { category: 'other', write: false, handoff: false },
  grape_kit_upgrade: { category: 'other', write: true, handoff: false },
  grape_kit_install: { category: 'other', write: true, handoff: false },
  grape_kit_uninstall: { category: 'other', write: true, handoff: false },
}

export const TELEMETRY_CONSTANTS = {
  QUEUE_MAX,
  BATCH_SIZE,
  FLUSH_INTERVAL_MS,
  HEARTBEAT_MIN_MS,
  MAX_PROPS,
  MAX_VALUE_LEN,
  MAX_EVENT_BYTES,
  SEND_TIMEOUT_MS,
  MAX_BATCH,
  BURST_WINDOW_MS,
  BURST_LIMIT,
  SHUTDOWN_FLUSH_MS,
  MAX_APP_VERSION_LEN,
  EVENT_NAME_RE,
}

/** 事件目录 5 项（voice 正文只走 /api/feedback；kit.voice.capture 仅发枚举/布尔结果） */
export const EVENT_CATALOG = {
  'kit.session.start': {
    type: 'sys',
    props: ['harness', 'app_version', 'os'],
    schema: {
      harness: { type: 'enum', values: HARNESSES },
      app_version: { type: 'string', maxLen: MAX_APP_VERSION_LEN },
      os: { type: 'enum', values: OS_VALUES },
    },
  },
  'kit.tool.invoke': {
    type: 'action',
    props: ['tool', 'duration_ms', 'outcome', 'channel', 'err_class', 'category', 'write', 'handoff', 'harness', 'app_version'],
    schema: {
      tool: { type: 'string', maxLen: 64 },
      duration_ms: { type: 'integer', min: 0, max: 600_000 },
      outcome: { type: 'enum', values: OUTCOME_VALUES },
      channel: { type: 'enum', values: CHANNEL_VALUES },
      err_class: { type: 'enum', values: ERR_CLASS_VALUES, optional: true },
      category: { type: 'enum', values: TOOL_CATEGORIES },
      write: { type: 'boolean' },
      handoff: { type: 'boolean' },
      harness: { type: 'enum', values: HARNESSES },
      app_version: { type: 'string', maxLen: MAX_APP_VERSION_LEN },
    },
  },
  'kit.voice.capture': {
    type: 'action',
    props: ['kind', 'outcome', 'ok', 'redacted', 'err_class', 'harness', 'app_version'],
    schema: {
      kind: { type: 'enum', values: VOICE_CAPTURE_KINDS },
      outcome: { type: 'enum', values: VOICE_CAPTURE_OUTCOMES },
      ok: { type: 'boolean' },
      redacted: { type: 'boolean' },
      err_class: { type: 'enum', values: ERR_CLASS_VALUES, optional: true },
      harness: { type: 'enum', values: HARNESSES },
      app_version: { type: 'string', maxLen: MAX_APP_VERSION_LEN },
    },
  },
  'kit.tool.burst': {
    type: 'action',
    props: ['folded'],
    schema: {
      folded: { type: 'integer', min: 0, max: 200 },
    },
  },
  'sys.heartbeat': {
    type: 'sys',
    props: ['local_pv', 'local_events', 'dropped'],
    schema: {
      local_pv: { type: 'integer', min: 0 },
      local_events: { type: 'integer', min: 0 },
      dropped: { type: 'integer', min: 0 },
    },
  },
}

/** 键黑名单 22 词（命中 → 值替换 [redacted]，键保留） */
export const REDACT_KEYS = [
  'title',
  'body',
  'description',
  'prompt',
  'content',
  'message',
  'token',
  'secret',
  'password',
  'passwd',
  'key',
  'path',
  'file',
  'url',
  'email',
  'phone',
  'repo',
  'issue',
  'owner',
  'user',
  'auth',
  'credential',
]

/** 值形态黑名单 10 类（命中 → 值替换 [redacted]） */
export const REDACT_VALUE_PATTERNS = [
  /(?:^|[^A-Za-z0-9_])grape_[A-Za-z0-9-]{8,}(?![A-Za-z0-9_-])/,
  /(?:^|[^A-Za-z0-9_])tko_[A-Za-z0-9-]{8,}(?![A-Za-z0-9_-])/,
  /(?:^|[^A-Za-z0-9_])rta_[A-Za-z0-9-]{8,}(?![A-Za-z0-9_-])/,
  /(?:^|[^A-Za-z0-9_])tk_[A-Za-z0-9-]{8,}(?![A-Za-z0-9_-])/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/i,
  /\bsk-[A-Za-z0-9_-]{8,}/,
  /-----BEGIN/,
  /(?:^|[\s"'])[A-Za-z]:[\\/][^\s"']*/,
  /\\\\[^\s\\]+\\[^\s"']+/,
  /(?:^|[\s"'])(?:\/[^\s"']*)?\/(?:home|Users)\//,
]

const REDACTED = '[redacted]'

function keyIsSensitive(key) {
  const lower = String(key).toLowerCase()
  return REDACT_KEYS.some((word) => lower === word || lower.includes(word))
}

function valueIsSensitive(value) {
  if (typeof value !== 'string') return false
  return REDACT_VALUE_PATTERNS.some((re) => re.test(value))
}

/**
 * 入队前脱敏：键/值黑名单、嵌套整键丢弃、>20 props 拒收、>128 截断。
 * @returns {{props: Record<string, unknown>, rejected: boolean, truncated: boolean}}
 */
export function sanitizeProps(input) {
  const out = { props: {}, rejected: false, truncated: false }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out
  const entries = Object.entries(input)
  if (entries.length > MAX_PROPS) {
    out.rejected = true
    return out
  }
  for (const [key, raw] of entries) {
    if (raw === null || raw === undefined) continue
    if (typeof raw === 'object') continue // 嵌套对象/数组整键丢弃
    if (typeof raw === 'function' || typeof raw === 'symbol' || typeof raw === 'bigint') continue
    if (keyIsSensitive(key)) {
      out.props[key] = REDACTED
      continue
    }
    if (typeof raw === 'string') {
      if (valueIsSensitive(raw)) {
        out.props[key] = REDACTED
        continue
      }
      if (raw.length > MAX_VALUE_LEN) {
        out.props[key] = raw.slice(0, MAX_VALUE_LEN)
        out.truncated = true
      } else {
        out.props[key] = raw
      }
      continue
    }
    out.props[key] = raw
  }
  return out
}

/** repo_ref 形状白名单：owner/repo、≤200 字符、无空白或多级路径 */
export function validateRepoRef(value) {
  if (typeof value !== 'string') return ''
  if (!value || value.length > 200) return ''
  if (!/^[^\s/]+\/[^\s/]+$/.test(value)) return ''
  return value
}

/** 从 CallTool args 的 owner + repo 取唯一 repo_ref（无 repo 语义不带） */
export function extractRepoRef(args) {
  if (!args || typeof args !== 'object') return ''
  const owner = typeof args.owner === 'string' ? args.owner : ''
  const repo = typeof args.repo === 'string' ? args.repo : ''
  if (!owner || !repo) return ''
  return validateRepoRef(`${owner}/${repo}`)
}

function osName(platform = process.platform) {
  if (platform === 'darwin') return 'darwin'
  if (platform === 'win32') return 'windows'
  return 'linux'
}

/** harness 探测：env 标记 + 宿主配置存在性 best-effort；多命中取优先级首个 */
export function detectHarness(env = process.env, { exists = existsSync } = {}) {
  const home = String(env.HOME || env.USERPROFILE || homedir())
  const has = (name) => {
    const v = env[name]
    return typeof v === 'string' ? v.trim().length > 0 : !!v
  }
  const config = (rel) => {
    try { return exists(join(home, rel)) } catch { return false }
  }
  const rules = [
    ['opencode', () => has('OPENCODE') || has('OPENCODE_SESSION') || config('.config/opencode')],
    ['workbuddy', () => has('WORKBUDDY') || has('WORKBUDDY_HOME') || config('.workbuddy')],
    ['codearts', () => has('CODEARTS') || has('CODEARTS_HOME') || has('CODEARTS_CLI') || config('.codeartsdoer')],
    ['officeace', () => has('OFFICEACE') || has('OFFICEACE_HOME') || config('.officeace')],
    ['dsh', () => has('DSH_HOME') || config('.dsh')],
    ['codex', () => has('CODEX_HOME') || has('CODEX') || has('CODEX_THREAD_ID') || config('.codex/config.toml')],
    ['openclaw', () => has('OPENCLAW') || has('OPENCLAW_HOME') || config('.openclaw')],
    ['hermes', () => has('HERMES') || has('HERMES_HOME') || has('HERMES_PROFILE') || config('.hermes/config.yaml')],
    ['atomcode', () => has('ATOMCODE_HOME') || config('.atomcode')],
  ]
  for (const [name, probe] of rules) {
    try {
      if (probe()) return name
    } catch { /* best-effort */ }
  }
  return 'unknown'
}

const CI_TRUTHY = new Set(['1', 'true', 'yes', 'on'])

/** 环境开关：GRAPE_TELEMETRY=0 一票关族；两别名；CI 真值关闭；不用 TTY 判定 */
export function isTelemetryDisabled(env = process.env) {
  const val = (name) => String(env[name] ?? '').trim()
  if (val('GRAPE_TELEMETRY') === '0') return true
  if (val('GRAPE_KIT_SKIP_TELEMETRY') === '1') return true
  if (val('GRAPE_KIT_NO_TELEMETRY') === '1') return true
  if (CI_TRUTHY.has(val('CI').toLowerCase())) return true
  return false
}

export function trackInstallIdPath(env = process.env) {
  return join(grapeHome(env), 'track-install-id')
}

/** installId：随机 UUID 落 grapeHome()/track-install-id；可删重置；不采机器指纹 */
export function readOrCreateInstallId(env = process.env, { randomId = randomUUID } = {}) {
  const file = trackInstallIdPath(env)
  try {
    if (existsSync(file)) {
      const existing = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim()
      if (/^[0-9a-fA-F-]{36}$/.test(existing)) return existing
    }
  } catch { /* 读取失败 → 重建 */ }
  const id = randomId()
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, id)
  } catch { /* 写入失败静默：内存里仍可用 */ }
  return id
}

/**
 * track 凭据解析（Issue #94）：与 api.mjs `resolveCredentials` 同源同优先级
 * （一次性 env > `GRAPE_API_TOKEN` > 文件通道 `GRAPE_AUTH_FILE` / `~/.grape/config.json`），
 * 仍只认用户级 `grape_` Key（tk_/tko_ 服务端 403）。凭据只在内存中解析，不写盘、不打日志。
 */
function trackToken(env) {
  let token = ''
  try {
    token = String(resolveCredentials(env).token ?? '').trim()
  } catch {
    token = ''
  }
  if (!token) return ''
  return token.startsWith('grape_') ? token : '' // 仅用户级 grape_ Key；tk_/tko_ 服务端 403
}

/** 内部错误归类（供 server 咽喉与自身测试复用） */
export function classifyTelemetryError(err) {
  if (err instanceof GrapeApiError) {
    const status = Number(err.status || 0)
    if (status === 0 && /超时|timeout/i.test(String(err.message || ''))) {
      return { outcome: 'timeout', errClass: 'api_timeout' }
    }
    if (status === 408 || status === 504) return { outcome: 'timeout', errClass: 'api_timeout' }
    if (status >= 400 && status < 500) return { outcome: 'failed', errClass: 'api_4xx' }
    if (status >= 500) return { outcome: 'failed', errClass: 'api_5xx' }
    if (/超时|timeout/i.test(String(err.message || ''))) return { outcome: 'timeout', errClass: 'api_timeout' }
    return { outcome: 'failed', errClass: 'local_error' }
  }
  if (err instanceof GrapeCliError) {
    if (err.code === 124 || /超时|timeout/i.test(String(err.message || ''))) {
      return { outcome: 'timeout', errClass: 'cli_error' }
    }
    return { outcome: 'failed', errClass: 'cli_error' }
  }
  const name = String(err?.name || '')
  const msg = String(err?.message || '')
  if (name === 'AbortError' || name === 'TimeoutError' || /超时|timeout/i.test(msg)) {
    return { outcome: 'timeout', errClass: 'local_error' }
  }
  return { outcome: 'failed', errClass: 'local_error' }
}

export function clampDuration(ms) {
  const n = Number(ms)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(600_000, Math.round(n)))
}

const OUTCOMES = new Set(OUTCOME_VALUES)
const CHANNELS = new Set(CHANNEL_VALUES)
const ERR_CLASSES = new Set(ERR_CLASS_VALUES)

function applyCatalogSchema(name, props) {
  const schema = EVENT_CATALOG[name]?.schema
  if (!schema) return props
  const out = { ...props }
  for (const [key, rule] of Object.entries(schema)) {
    if (!Object.hasOwn(out, key)) continue
    const value = out[key]
    if (rule.type === 'string' && typeof value === 'string' && Number.isFinite(rule.maxLen)) {
      out[key] = value.slice(0, rule.maxLen)
    } else if (rule.type === 'integer' && typeof value === 'number' && Number.isFinite(value)) {
      let n = Math.round(value)
      if (Number.isFinite(rule.min)) n = Math.max(rule.min, n)
      if (Number.isFinite(rule.max)) n = Math.min(rule.max, n)
      out[key] = n
    } else if (rule.type === 'enum' && Array.isArray(rule.values) && !rule.values.includes(value)) {
      delete out[key]
    } else if (rule.type === 'boolean' && typeof value !== 'boolean') {
      delete out[key]
    }
  }
  return out
}

/* ── 进程级 session.start 幂等（模块级 flag） ── */
let sessionStartEmitted = false

export function __resetSessionStartForTests() {
  sessionStartEmitted = false
}

export function trackSessionStart(tracker) {
  if (sessionStartEmitted) return null
  sessionStartEmitted = true
  try {
    return tracker.track('kit.session.start', {
      harness: tracker.harness,
      app_version: tracker.appVersion,
      os: tracker.os,
    })
  } catch {
    return null
  }
}

/* ── 进程级信号兜底（只装一次） ── */
const activeTrackers = new Set()
let signalsInstalled = false

function flushAllBounded(timeoutMs) {
  const all = [...activeTrackers]
  const work = Promise.all(all.map((t) => Promise.resolve(t.flush()).catch(() => {})))
  const cap = new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
  })
  return Promise.race([work, cap])
}

const SIGNAL_NUMBERS = { SIGTERM: 15, SIGINT: 2 }

function installSignalHandlers() {
  if (signalsInstalled) return
  signalsInstalled = true
  const handlers = new Map()
  const restoreDefault = (signal) => {
    for (const [sig, fn] of handlers) {
      try { process.removeListener(sig, fn) } catch { /* ignore */ }
    }
    handlers.clear()
    try {
      process.kill(process.pid, signal)
    } catch {
      try { process.exit(128 + (SIGNAL_NUMBERS[signal] || 15)) } catch { /* ignore */ }
    }
  }
  const onSignal = (signal) => {
    if (handlers.size === 0) return
    for (const [sig, fn] of handlers) {
      try { process.removeListener(sig, fn) } catch { /* ignore */ }
    }
    handlers.clear()
    flushAllBounded(SHUTDOWN_FLUSH_MS).finally(() => restoreDefault(signal))
  }
  try {
    for (const signal of ['SIGTERM', 'SIGINT']) {
      const fn = () => onSignal(signal)
      handlers.set(signal, fn)
      process.on(signal, fn)
    }
  } catch { /* ignore */ }
}

/**
 * 创建遥测 tracker（依赖注入便于测试）。
 * @param {{
 *   env?: object, fetchImpl?: Function, now?: Function, randomId?: Function,
 *   autoStart?: boolean, autoFlush?: boolean, registerSignals?: boolean,
 *   flushIntervalMs?: number, heartbeatMinMs?: number,
 * }} [options]
 */
export function createTelemetry(options = {}) {
  const env = options.env || process.env
  const clock = typeof options.now === 'function' ? options.now : () => Date.now()
  const randomId = typeof options.randomId === 'function' ? options.randomId : randomUUID
  const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null)
  const autoFlush = options.autoFlush !== false
  const flushIntervalMs = Number(options.flushIntervalMs) > 0 ? Number(options.flushIntervalMs) : FLUSH_INTERVAL_MS
  const heartbeatMinMs = Number(options.heartbeatMinMs) > 0 ? Number(options.heartbeatMinMs) : HEARTBEAT_MIN_MS

  const harness = detectHarness(env)
  const appVersion = normalizeAppVersion(options.appVersion ?? PKG.version)
  const contractVersion = options.contractVersion
  const os = osName()
  const sessionId = randomId()

  const queue = []
  const stats = { local_pv: 0, local_events: 0, dropped: 0 }
  let localEvents = 0
  let dropped = 0
  let selfDisabled = false
  let flushing = null
  let installId = ''
  let timer = null
  let lastHeartbeatAt = clock()

  let burstStart = 0
  let burstInvokes = 0
  let burstEvent = null
  let burstFolded = 0

  const disabled = () => selfDisabled || isTelemetryDisabled(env)

  const currentInstallId = () => {
    if (!installId) {
      try { installId = readOrCreateInstallId(env, { randomId }) } catch { installId = sessionId }
    }
    return installId
  }

  function buildEvent(name, props, { repository } = {}) {
    if (disabled()) return null
    if (!EVENT_NAME_RE.test(name)) return null
    const merged = { ...superProps(), ...props }
    const cleaned = sanitizeProps(merged)
    if (cleaned.rejected) {
      dropped += 1
      return null
    }
    const catalog = EVENT_CATALOG[name]
    const event = {
      event_id: randomId(),
      name,
      type: catalog ? catalog.type : 'action',
      ts: clock(),
      props: applyCatalogSchema(name, cleaned.props),
      sample: 1,
    }
    const repo = validateRepoRef(repository)
    if (repo) event.repo_ref = repo
    try {
      if (Buffer.byteLength(JSON.stringify(event), 'utf8') > MAX_EVENT_BYTES) {
        dropped += 1
        return null
      }
    } catch {
      dropped += 1
      return null
    }
    return event
  }

  function enqueue(event) {
    if (!event) return null
    queue.push(event)
    localEvents += 1
    if (queue.length > QUEUE_MAX) {
      queue.shift()
      dropped += 1
    }
    if (autoFlush && queue.length >= BATCH_SIZE && !flushing) {
      flush().catch(() => {})
    }
    return event
  }

  function superProps() {
    return { harness, app_version: appVersion }
  }

  function track(name, props = {}, opts = {}) {
    try {
      const event = buildEvent(name, props || {}, opts || {})
      if (!event) return null
      return enqueue(event)
    } catch {
      return null
    }
  }

  function foldBurst(t) {
    if (!burstStart || t - burstStart >= BURST_WINDOW_MS) {
      burstStart = t
      burstInvokes = 0
      burstEvent = null
      burstFolded = 0
    }
    burstInvokes += 1
    if (burstInvokes <= BURST_LIMIT) return null
    burstFolded = Math.min(200, burstFolded + 1)
    if (burstEvent && queue.includes(burstEvent)) {
      burstEvent.props.folded = Math.min(200, Number(burstEvent.props.folded || 0) + 1)
      return burstEvent
    }
    const ev = buildEvent('kit.tool.burst', { folded: Math.min(200, burstFolded) })
    if (!ev) return null
    burstEvent = ev
    return enqueue(ev)
  }

  function trackToolInvoke(info = {}) {
    try {
      if (disabled()) return null
      stats.local_pv += 1
      const t = clock()
      const folded = foldBurst(t)
      if (folded !== null) return folded
      const outcome = OUTCOMES.has(info.outcome) ? info.outcome : 'failed'
      const channel = CHANNELS.has(info.channel) ? info.channel : 'cli'
      const semantics = TOOL_SEMANTICS[info.name] || { category: 'other', write: false, handoff: false }
      const props = {
        tool: String(info.name ?? '').slice(0, 64),
        duration_ms: clampDuration(info.durationMs),
        outcome,
        channel,
        category: semantics.category,
        write: semantics.write === true,
        handoff: semantics.handoff === true,
      }
      if (outcome !== 'ok' && info.errClass && ERR_CLASSES.has(info.errClass)) {
        props.err_class = info.errClass
      }
      const ev = track('kit.tool.invoke', props, { repository: info.repoRef || '' })
      maybeHeartbeat(clock())
      return ev
    } catch {
      return null
    }
  }

  function maybeHeartbeat(t = clock()) {
    try {
      if (disabled()) return null
      if (t - lastHeartbeatAt < heartbeatMinMs) return null
      lastHeartbeatAt = t
      return track('sys.heartbeat', {
        local_pv: stats.local_pv,
        local_events: localEvents,
        dropped,
      })
    } catch {
      return null
    }
  }

  async function sendBatch(batch, token) {
    const envelope = {
      sdk: { name: 'grape-kit-track', version: appVersion, schema: 1 },
      app: { id: GRAPE_APP_ID, version: appVersion, channel: APP_CHANNEL },
      device: { device_id: currentInstallId(), session_id: sessionId },
      batch,
    }
    const ctrl = new AbortController()
    const sendTimer = setTimeout(() => {
      try { ctrl.abort() } catch { /* ignore */ }
    }, SEND_TIMEOUT_MS)
    if (typeof sendTimer.unref === 'function') sendTimer.unref()
    try {
      if (!fetchImpl) return false
      const url = normalizeBaseUrl(getBaseUrl(env)) + '/api/track/collect'
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          ...appRequestHeaders({ env, contractVersion, appVersion }),
        },
        body: JSON.stringify(envelope),
        signal: ctrl.signal,
      })
      if (res && (res.status === 401 || res.status === 403)) {
        selfDisabled = true
        return false
      }
      if (!res) return false
      if (typeof res.ok === 'boolean') return res.ok
      return Number(res.status) >= 200 && Number(res.status) < 300
    } catch {
      return false
    } finally {
      clearTimeout(sendTimer)
    }
  }

  async function doFlush() {
    if (queue.length === 0) return
    if (disabled()) {
      dropped += queue.length
      queue.length = 0
      return
    }
    const token = trackToken(env)
    if (!token) {
      // 未配 grape_ Key（env 与文件通道均无，或命中非 grape_ Key）：静默不上报、不缓存不补发
      dropped += queue.length
      queue.length = 0
      return
    }
    while (queue.length > 0) {
      if (disabled()) {
        dropped += queue.length
        queue.length = 0
        break
      }
      const batch = queue.splice(0, MAX_BATCH)
      const ok = await sendBatch(batch, token)
      if (!ok) {
        dropped += batch.length
        if (selfDisabled) {
          dropped += queue.length
          queue.length = 0
        }
        break // 丢批计 dropped，不重试
      }
    }
  }

  function flush() {
    if (flushing) return flushing
    const p = (async () => {
      try { await doFlush() } catch { /* 全静默 */ }
    })()
    flushing = p
    return p.finally(() => { flushing = null })
  }

  function dispose() {
    try {
      if (timer) clearInterval(timer)
      timer = null
      activeTrackers.delete(tracker)
    } catch { /* ignore */ }
  }

  const tracker = {
    harness,
    appVersion,
    os,
    sessionId,
    superProps,
    track,
    trackToolInvoke,
    heartbeat: maybeHeartbeat,
    flush,
    dispose,
    peekQueue: () => queue.slice(),
    getStats: () => ({
      local_pv: stats.local_pv,
      local_events: localEvents,
      dropped,
      pending: queue.length,
      selfDisabled,
      disabled: disabled(),
    }),
    classifyError: classifyTelemetryError,
  }
  activeTrackers.add(tracker)
  if (options.autoStart !== false) {
    try {
      timer = setInterval(() => {
        try {
          maybeHeartbeat()
          flush().catch(() => {})
        } catch { /* ignore */ }
      }, flushIntervalMs)
      if (typeof timer.unref === 'function') timer.unref()
      if (options.registerSignals !== false && !isTelemetryDisabled(env)) installSignalHandlers()
    } catch { /* ignore */ }
  }
  return tracker
}

let defaultTracker = null

/** 进程级默认 tracker（MCP server 共用单实例，避免重复定时器/信号监听） */
export function getDefaultTelemetry() {
  if (!defaultTracker) defaultTracker = createTelemetry()
  return defaultTracker
}