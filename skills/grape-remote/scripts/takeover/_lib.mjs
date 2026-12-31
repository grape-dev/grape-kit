/**
 * 接管脚本共用件：零依赖（Node >= 20 原生 fetch）。
 * 地址优先级与 src/api.mjs 的 getBaseUrl() 保持一致（单一事实源）：
 * GRAPE_BASE_URL > ~/.grape/config.json 的 base_url/baseUrl > 默认生产实例。
 * 凭据与运行时/预检同口径（Issue #84 / #106）：
 *   - 会话级（report / request-finish / attach）：GRAPE_SESSION_TOKEN，其次 `GRAPE_AUTH_FILE`
 *     （缺省 `<GRAPE_HOME>/config.json`）里 `token` 字段，且必须是 tko_/tk_ 会话级身份；
 *   - 用户级（finish）：GRAPE_API_TOKEN，其次同一文件的 `token` 字段，且必须**不是**会话级。
 * `GRAPE_AUTH_FILE` 只作为文件路径（GRAPE_HOME 覆盖默认目录），token 取 JSON 的 token 字段或
 * 单行纯 token 文本，绝不把整段 JSON 当 Bearer；多行非 JSON / 坏文件按未配置处理（fail-closed）。
 * 不按脚本目录相对路径硬读 token 文件。
 */
import { readFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const isSessionToken = (token) => /^(?:tko_|tk_)/.test(String(token ?? '').trim())

export function readAuthFile() {
  // GRAPE_HOME 覆盖凭据目录（默认 ~/.grape），与 src/api.mjs 的 readFileConfig 同语义：
  // 本文件是无依赖 skill 副本（随 skills/grape-remote 单独分发），无法 import src/api.mjs，
  // 表达式必须与其保持逐字一致；README 宣称 API client / doctor / takeover scripts 共用该覆盖点。
  // Issue #106 双形态：去 BOM、trim 后 `{` 开头按 JSON {token, base_url} 解析；否则单行
  // 纯 token（dsh / grape-cli 形态）整行即 token；多行非 JSON / 空文件 fail-closed。
  const home = String(process.env.GRAPE_HOME || '').trim() || join(homedir(), '.grape')
  const authFile = process.env.GRAPE_AUTH_FILE || join(home, 'config.json')
  if (!existsSync(authFile)) return { authFile, cfg: null }
  try {
    const raw = readFileSync(authFile, 'utf-8').replace(/^\uFEFF/, '').trim()
    if (!raw) return { authFile, cfg: null }
    if (raw.startsWith('{')) return { authFile, cfg: JSON.parse(raw) }
    if (/[\r\n]/.test(raw)) return { authFile, cfg: null }
    return { authFile, cfg: { token: raw } }
  } catch {
    return { authFile, cfg: null }
  }
}

function fileBaseUrl() {
  const { cfg } = readAuthFile()
  return cfg ? (cfg.base_url || cfg.baseUrl || '') : ''
}

/**
 * 平台地址归一化本地副本（与 src/api.mjs 的 normalizeBaseUrl 逐字同语义）：
 * trim、去多余尾斜杠、去结尾 /app；本文件是无依赖 skill 副本，无法 import src/api.mjs。
 */
function normalizeBaseUrlLocal(url) {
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

const DEFAULT_BASE_URL = 'https://www.grapedev.cn/'

/**
 * 会话级凭据（report / request-finish）：env 优先，其次文件通道；用户级 token 一律不当会话凭据
 * （否则会话端点会 required_auth：tko_ 与 grape_ 是两套身份）。
 * @returns {{base: string, token: string, source: string, authFile: string}}
 */
export function resolveCreds() {
  const envBase = normalizeBaseUrlLocal(process.env.GRAPE_BASE_URL)
  const fileBase = normalizeBaseUrlLocal(fileBaseUrl())
  const base = envBase || fileBase || DEFAULT_BASE_URL
  const { authFile, cfg } = readAuthFile()
  const direct = String(process.env.GRAPE_SESSION_TOKEN || '').trim()
  if (direct && isSessionToken(direct)) return { base, token: direct, source: 'env:GRAPE_SESSION_TOKEN', authFile }
  const fileToken = String(cfg?.token || '').trim()
  if (fileToken && isSessionToken(fileToken)) return { base, token: fileToken, source: `file:${authFile}`, authFile }
  return { base, token: '', source: '', authFile }
}

/**
 * 用户级凭据（finish）：`GRAPE_API_TOKEN` 优先，其次文件通道；会话级 token 不能推进流水线。
 * @returns {{token: string, source: string}}
 */
export function resolveUserToken() {
  const { authFile, cfg } = readAuthFile()
  const api = String(process.env.GRAPE_API_TOKEN || '').trim()
  if (api && !isSessionToken(api)) return { token: api, source: 'env:GRAPE_API_TOKEN' }
  const fileToken = String(cfg?.token || '').trim()
  if (fileToken && !isSessionToken(fileToken)) return { token: fileToken, source: `file:${authFile}` }
  return { token: '', source: '' }
}

export function parseArgv(argv) {
  const opts = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--help' || a === '-h') { opts.help = true; continue }
    if (a.startsWith('--')) {
      const k = a.slice(2)
      const v = argv[i + 1]
      if (v === undefined) throw new Error(`参数 ${a} 缺值`)
      i++
      opts[k] = opts[k] === undefined ? v : [].concat(opts[k], v)
    } else {
      opts._.push(a)
    }
  }
  return opts
}

export const one = (v) => (Array.isArray(v) ? v[v.length - 1] : v)
export const list = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v])

export function requireSession(opts, usage) {
  const session = one(opts.session)
  if (!session) {
    console.error(usage)
    throw new Error('缺少 --session（接管会话 id，形如 tkos_xxx）')
  }
  return session
}

// Issue #105：随包脚本独立分发、不 import src；展示出口按同一口径脱敏为固定 *******。
// 与 src/render.mjs 同规则（QA 打回 Spec-2）：精确敏感键名 + 非敏感后缀豁免；`grape_*` 工具名按形态保留。
const MASKED_TOKEN = '*******'
const SECRET_KEY_EXACT = new Set([
  'token',
  'api_key',
  'apikey',
  'api_secret',
  'secret',
  'client_secret',
  'password',
  'passwd',
  'pwd',
  'authorization',
  'proxy_authorization',
  'cookie',
  'set_cookie',
  'grape_api_token',
  'grape_session_token',
  'grape_api_token_once',
])
const SECRET_KEY_SUFFIX_RE = /(?:_token|_password|_passwd|_secret|_api_key|_apikey|_authorization|_cookie)$/
const NON_SECRET_KEY_RE = /(?:_expires_at|_expires|_expiry|_ttl|_path|_url|_status|_count|_type|_name|_source|_materialization|materialization)$/
const TOOL_NAME_SHAPE_RE = /^grape_[a-z]+(?:_[a-z]+)*$/
const BEARER_VALUE_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi
const PREFIXED_TOKEN_RE = /(?:grape_|tko_|tk_)[A-Za-z0-9._~+/=-]+/g

function isSecretKey(key) {
  const n = String(key ?? '').trim().toLowerCase().replace(/-/g, '_')
  if (!n) return false
  if (NON_SECRET_KEY_RE.test(n)) return false
  if (SECRET_KEY_EXACT.has(n)) return true
  return SECRET_KEY_SUFFIX_RE.test(n)
}

function isNonSecretPrefixed(match) {
  const m = String(match ?? '')
  return m.startsWith('grape_') && TOOL_NAME_SHAPE_RE.test(m)
}

function redactText(value, exactToken = '') {
  let out = String(value ?? '')
  if (exactToken) out = out.split(exactToken).join(MASKED_TOKEN)
  return out
    .replace(BEARER_VALUE_RE, MASKED_TOKEN)
    .replace(PREFIXED_TOKEN_RE, (m) => (isNonSecretPrefixed(m) ? m : MASKED_TOKEN))
}

function redactValue(value, exactToken, ancestors = new WeakSet(), depth = 0) {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return redactText(value, exactToken)
  if (typeof value !== 'object') return value
  if (depth > 64) return '[MaxDepth]'
  if (ancestors.has(value)) return '[Circular]'
  ancestors.add(value)
  try {
    if (Array.isArray(value)) return value.map((item) => redactValue(item, exactToken, ancestors, depth + 1))
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      if (isSecretKey(k)) out[k] = v === null || v === undefined || v === '' ? v : MASKED_TOKEN
      else out[k] = redactValue(v, exactToken, ancestors, depth + 1)
    }
    return out
  } finally {
    ancestors.delete(value)
  }
}

function redactResponseText(text, token) {
  if (!text) return ''
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object') return JSON.stringify(redactValue(parsed, token))
  } catch { /* 非 JSON：按纯文本脱敏 */ }
  return redactText(text, token)
}

export async function post(path, body, { token, base }, label) {
  const r = await fetch(`${normalizeBaseUrlLocal(base) || normalizeBaseUrlLocal(DEFAULT_BASE_URL)}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await r.text()
  const safe = redactResponseText(text, token)
  console.log(`${label} ${r.status}${safe ? ` ${safe.slice(0, 2000)}` : ''}`)
  return r
}

export function fail(message) {
  console.error(redactText(message))
  process.exit(1)
}
